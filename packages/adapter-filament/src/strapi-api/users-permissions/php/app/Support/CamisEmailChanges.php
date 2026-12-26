<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Mail\Message;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

/**
 * An account's change of address (accounts.emailChange, issue #162), behind the three endpoints
 * CamisEndpoints routes here and GraphQL's three mutations.
 *
 * The account asks with its password and a new address, which is mailed a link holding a random
 * code; the change waits as an EmailChange with the code's SHA-256 alone. Opening the link and
 * posting its code changes the address, which ends every session as any change of credentials does
 * (StrapiAccountCredentials), and the old address is told. Whether another account has the new
 * address is in no answer: it is mailed a notice in place of the link.
 *
 * A waiting change goes with the credentials it was asked with: StrapiAccountCredentials deletes it
 * (forget()) in the transaction that changes either. What asks, resends or confirms holds the
 * account's row, as that change does.
 *
 * The rows are written here alone, past the EmailChange model: one that named another account its
 * owner would change that account's address, so the model writes none (refuseWrite()), whoever asks. The
 * account's own deletion takes them by their key.
 */
final class CamisEmailChanges
{
    private const TABLE = 'email_changes';

    /** 32 random bytes in base64url. */
    private const CODE = '/\A[A-Za-z0-9_-]{43}\z/';

    /** What a password may measure: bcrypt reads 72 bytes, and none is hashed for more than this. */
    private const MAX_PASSWORD_BYTES = 4096;

    private const NOT_AN_ADDRESS = 'email must be a valid email in ASCII, an international domain in its xn-- form';

    /** The hosts a plain http link may name: this machine, where no one reads it on its way. */
    private const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

    /** The rows a sweep reads at once, and the most one ask clears away. */
    private const SWEPT = 100;

    /** Each day, at a minute few other tasks begin at. */
    private const DAILY = '41 3 * * *';

    /** How often work the database undid for another's is begun, and for how long, in seconds. */
    private const ATTEMPTS = 8;

    private const PATIENCE = 10;

    /** The longest wait before the second attempt, in microseconds; each later one's is as much longer. */
    private const PAUSE = 20_000;

    /** Refuses a write by the model: an API token's, an administrator's, a hook's. */
    public static function refuseWrite(): never
    {
        throw new StrapiError(403, 'ForbiddenError', 'A change of address is written by the server alone');
    }

    /** Deletes the account's waiting change, in the caller's transaction. */
    public static function forget(int|string $account): void
    {
        self::changes()->where('owner_id', $account)->delete();
    }

    /**
     * Gives Laravel's scheduler the daily sweep: from a provider rather than routes/schedule.php,
     * which a project may have written itself.
     */
    public static function schedule(Application $app): void
    {
        $daily = static function (Schedule $schedule): void {
            $schedule->call(static fn () => self::sweepAll())->cron(self::DAILY)->name('camis: expired changes of address');
        };
        $app->afterResolving(Schedule::class, $daily);
        if ($app->resolved(Schedule::class)) {
            $daily($app->make(Schedule::class));
        }
    }

    /** Answers the endpoint the request was routed to, never for a cache to keep. */
    public function handle(Request $request): JsonResponse
    {
        try {
            $data = match ((string) $request->route('camis.endpoint')) {
                'RequestEmailChange' => self::request($request),
                'ResendEmailChange' => self::resend($request),
                default => self::confirm($request),
            };

            return self::answer(['data' => $data], 200);
        } catch (StrapiError $error) {
            return self::refusal($error);
        } catch (AuthenticationException|HttpExceptionInterface|HttpResponseException|ValidationException $error) {
            // An ended session's 401, or what a project's hook answers.
            throw $error;
        } catch (\Throwable $error) {
            // The reason alone: an error's own message may hold the address.
            return self::refusal(self::unavailable('it failed ('.self::nameOf($error).')'));
        }
    }

    /** @return array{email: string, expiresAt: string} */
    private static function request(Request $request): array
    {
        $user = self::caller($request);
        ['email' => $email, 'password' => $password] = self::body($request) + ['email' => null, 'password' => null];
        $address = CamisAccountAddresses::stored($email);
        if ($address === null) {
            throw self::onEmail(self::NOT_AN_ADDRESS);
        }
        // Counted from here: whatever checks the password, or mails.
        self::takeTurn($user);
        if (! is_string($password) || $password === '' || strlen($password) > self::MAX_PASSWORD_BYTES || ! StrapiUsers::passwordMatches($user, $password)) {
            throw StrapiError::validation('The provided current password is invalid');
        }
        if ($address === strtolower((string) $user->email)) {
            throw self::onEmail("email is the account's address already");
        }

        return self::issue($request, $user, $address);
    }

    /** @return array{email: string, expiresAt: string} */
    private static function resend(Request $request): array
    {
        $user = self::caller($request);
        self::takeTurn($user);

        return self::issue($request, $user, null);
    }

    /** @return array{email: string} */
    private static function confirm(Request $request): array
    {
        $token = self::body($request)['token'] ?? null;
        $changed = is_string($token) && preg_match(self::CODE, $token) === 1 ? self::change(hash('sha256', $token)) : null;
        if ($changed === null) {
            throw StrapiError::validation('This link is not valid, or has expired');
        }
        [$old, $email] = $changed;
        self::tell($old, 'changed', static fn (): array => ['site' => self::link()[1], 'newEmail' => $email]);

        return ['email' => $email];
    }

    /**
     * Keeps a change of the account's address in place of the one before, and mails its code: to
     * $wanted, or once more to the address of the change that waits.
     *
     * @return array{email: string, expiresAt: string}
     */
    private static function issue(Request $request, User $user, ?string $wanted): array
    {
        [$page, $site] = self::link();
        $account = $user->getKey();
        $email = $wanted ?? (self::waiting($account)->new_email ?? null);
        if ($email === null) {
            throw self::nothingWaits();
        }
        // Before the account's row is held, as it reads every account. One that takes the address
        // after this is met as the code is confirmed.
        $taken = self::inUse($email, $account);
        // Before the transaction, whose end by an error would give the turn back.
        $mailed = StrapiRateLimits::mailable('email-change', $email);
        $code = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $minutes = (int) config('camis-email-change.minutes');
        // Refused where the session that let the request in, and with it the password checked, is over.
        $kept = self::again(static fn (): array => StrapiAccountCredentials::writing($request, $user, static function () use ($account, $wanted, $email, $mailed, $code, $minutes): array {
            $before = self::waiting($account);
            // Cancelled, confirmed or replaced since it was looked up.
            if ($wanted === null && $before?->new_email !== $email) {
                throw self::nothingWaits();
            }
            $account = User::query()->findOrFail($account);
            $found = ['old' => (string) $account->email];
            // No mail will hold another code, so the one mailed stays good.
            if (! $mailed && $before?->new_email === $email) {
                return [...$found, 'id' => null, 'expires' => Carbon::parse($before->expires_at)];
            }
            // By their ids: a delete that finds none by the owner locks other accounts' rows on MySQL.
            self::changes()->whereIn('id', self::changes()->where('owner_id', $account->getKey())->pluck('id'))->delete();
            // Whole seconds, as the column keeps it.
            $expires = Carbon::now()->addMinutes($minutes)->startOfSecond();
            $now = $account->freshTimestampString();
            $id = self::changes()->insertGetId([
                'document_id' => StrapiUsers::newDocumentId(),
                'owner_id' => $account->getKey(),
                'new_email' => $email,
                'token_hash' => hash('sha256', $code),
                'expires_at' => $expires,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            return [...$found, 'id' => $id, 'expires' => $expires];
        }));
        $values = ['site' => $site, 'url' => $page.'?code='.$code, 'minutes' => (string) $minutes];
        try {
            // The code leaves this request in the link alone, and only to an address no account has.
            if ($mailed) {
                $taken ? self::send($email, 'taken', ['site' => $site]) : self::send($email, 'link', $values);
            }
        } catch (\Throwable $error) {
            if ($kept['id'] !== null) {
                self::changes()->where('id', $kept['id'])->delete();
            }
            throw self::unavailable('the mail could not be sent ('.self::nameOf($error).')');
        }
        if ($wanted !== null) {
            self::tell($kept['old'], 'asked', static fn (): array => ['site' => $site, 'minutes' => $values['minutes'], 'newEmail' => $email]);
        }
        self::sweep();

        return ['email' => $email, 'expiresAt' => $kept['expires']->toIso8601ZuluString('millisecond')];
    }

    /**
     * Changes the address the code of $hash was mailed to, or returns null for one that changes none.
     *
     * @return array{string, string}|null the old address and the new one
     */
    private static function change(string $hash): ?array
    {
        $mailed = self::changes()->where('token_hash', $hash)->first(['id', 'owner_id', 'new_email', 'expires_at']);
        if ($mailed === null) {
            return null;
        }
        $email = (string) $mailed->new_email;
        $delete = static fn (): int => self::changes()->where('id', $mailed->id)->where('token_hash', $hash)->delete();
        try {
            return self::again(static fn (): ?array => CamisAccountRow::transaction(static function () use ($mailed, $email, $delete): ?array {
                StrapiAccountCredentials::lock($mailed->owner_id);
                // It works once, and a code refused here never will: only who deletes it goes on.
                if ($delete() !== 1 || ! Carbon::parse($mailed->expires_at)->isFuture()) {
                    return null;
                }
                $user = User::query()->lockForUpdate()->find($mailed->owner_id);
                if ($user === null || (bool) $user->blocked || self::inUse($email, $user->getKey())) {
                    return null;
                }
                $old = (string) $user->email;
                // A username that is the old address would go on signing in as it.
                $named = strtolower((string) $user->username) === strtolower($old) ? ['username' => $email] : [];
                StrapiAccountCredentials::save($user, ['email' => $email, 'confirmed' => true, ...$named]);

                return [$old, $email];
            }));
        } catch (UniqueConstraintViolationException $error) {
            // Another account took the address as this one was writing it: the users' index has the last word.
            $table = preg_quote((new User())->getTable(), '/');
            if (preg_match("/\\Aupdate [\"`]?{$table}[\"`]? /i", $error->getSql()) !== 1) {
                throw $error;
            }
            $delete();

            return null;
        }
    }

    /**
     * Runs $work, a transaction, and begins it again where the database undid it for another's: a
     * deadlock leaves nothing written, so the link is as good as it was. 503 where it stays so.
     *
     * @template T
     *
     * @param \Closure(): T $work
     * @return T
     */
    private static function again(\Closure $work): mixed
    {
        $begun = microtime(true);
        for ($attempt = 1; ; $attempt++) {
            try {
                return $work();
            } catch (StrapiError $error) {
                if (! CamisAccountRow::undone($error)) {
                    throw $error;
                }
                // A wait for a lock may be a minute, each time.
                if ($attempt === self::ATTEMPTS || microtime(true) - $begun > self::PATIENCE) {
                    throw self::unavailable("the database undid it for another's work, {$attempt} times");
                }
            }
            // Not all at the same moment again.
            usleep(random_int(0, self::PAUSE * $attempt));
        }
    }

    /** The account's change that has not expired. */
    private static function waiting(int|string $account): ?object
    {
        return self::changes()->where('owner_id', $account)->where('expires_at', '>', Carbon::now())->first(['new_email', 'expires_at']);
    }

    private static function changes(): Builder
    {
        return DB::table(self::TABLE);
    }

    /**
     * Whether another account signs in by the address, as its own or as its username. Counted, so
     * that every account is read whatever is found: no index serves the comparison, and a query that
     * ends at the first match would tell an address in use by its time.
     */
    private static function inUse(string $address, int|string $account): bool
    {
        return DB::table((new User())->getTable())
            ->whereRaw('(lower(email) = ? or lower(username) = ?)', [$address, $address])
            ->where('id', '!=', $account)
            ->count() > 0;
    }

    /** The account asking: never an API token, which is no account's. */
    private static function caller(Request $request): User
    {
        $user = $request->user();

        return $user instanceof User && ! StrapiApiTokens::active() ? $user : throw new StrapiError(403, 'ForbiddenError', 'Forbidden');
    }

    /**
     * The body as sent: Laravel's middleware trims the strings of the one it parsed, and an address
     * with a space around it is none.
     *
     * @return array<string, mixed>
     */
    private static function body(Request $request): array
    {
        $body = json_decode($request->getContent(), true);

        return is_array($body) ? $body : [];
    }

    /** The asks and resends of one account an hour, a wrong password among them, from any address. */
    private static function takeTurn(User $user): void
    {
        $key = 'camis-account|email-change|'.CamisAccountLimits::keyed((string) $user->getKey());
        // The count hit() returns decides, so parallel requests cannot all pass one check.
        if (RateLimiter::hit($key, 3600) > (int) config('camis-email-change.per_hour')) {
            throw new HttpResponseException(self::refusal(
                new StrapiError(429, 'RateLimitError', 'Too many requests, please try again later.'),
                ['Retry-After' => max(1, RateLimiter::availableIn($key))],
            ));
        }
    }

    /**
     * The page a link opens and its host: https, or http on this machine, with nothing after its path.
     *
     * @return array{string, string}
     */
    private static function link(): array
    {
        $url = (string) config('camis-email-change.url');
        if (preg_match('~\A(https?)://([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d{1,5})?(?:/[!-"$->@-\[\]-\~]*)?\z~i', $url, $parts) === 1
            && (strtolower($parts[1]) === 'https' || in_array(strtolower($parts[2]), self::LOOPBACK, true))) {
            return [$url, strtolower($parts[2]).($parts[3] ?? '')];
        }

        throw self::unavailable('CAMIS_EMAIL_CHANGE_URL is not an https address (or http on this machine) without a query or fragment');
    }

    /** @param array<string, string> $values */
    private static function send(string $to, string $kind, array $values): void
    {
        $mail = (array) config('camis-email-change.mails.'.$kind);
        // In one pass: a value holding braces is left as it is.
        $filled = static fn (string $text): string => (string) preg_replace_callback('/\{\{(\w+)\}\}/', static fn (array $m): string => $values[$m[1]] ?? $m[0], $text);
        Mail::raw($filled((string) $mail['text']), static function (Message $message) use ($to, $mail, $filled): void {
            $message->to($to)->subject($filled((string) $mail['subject']));
        });
    }

    /**
     * Tells the account's old address, where it can be told: a mailbox that refuses the notice is
     * one its owner reads no longer, and keeps no account to itself. Were the change refused, the
     * account would stay with whoever is given that mailbox next. The notice proves nothing: the
     * password, the session and the code do.
     *
     * @param \Closure(): array<string, string> $values
     */
    private static function tell(string $old, string $kind, \Closure $values): void
    {
        try {
            self::send($old, $kind, $values());
        } catch (StrapiError) {
            // No link's address, which is logged.
        } catch (\Throwable $error) {
            Log::error('camis: the notice of a change of address could not be sent ('.self::nameOf($error).')');
        }
    }

    /** Deletes every change that has expired: a task, whose failure is logged and stops no other. */
    private static function sweepAll(): void
    {
        $last = 0;
        do {
            $last = self::sweep($last);
        } while ($last !== null);
    }

    /**
     * Deletes changes that have expired, of those after the id $after, and returns the last it saw,
     * or null once there are no more. One at a time, so that it waits for no two rows at once; one
     * that fails is the next sweep's.
     */
    private static function sweep(int $after = 0): ?int
    {
        $failed = null;
        $last = null;
        try {
            $over = self::changes()->where('expires_at', '<', Carbon::now());
            foreach ((clone $over)->where('id', '>', $after)->orderBy('id')->limit(self::SWEPT)->pluck('id') as $id) {
                $last = (int) $id;
                try {
                    (clone $over)->where('id', $id)->delete();
                } catch (\Throwable $error) {
                    $failed = $error;
                }
            }
        } catch (\Throwable $error) {
            $failed = $error;
        }
        if ($failed !== null) {
            Log::warning('camis: changes of address that are over were not deleted ('.self::nameOf($failed).')');
        }

        return $last;
    }

    private static function onEmail(string $message): StrapiError
    {
        return StrapiError::validation($message, ['errors' => [['path' => ['email'], 'message' => $message, 'name' => 'ValidationError']]]);
    }

    private static function nothingWaits(): StrapiError
    {
        return new StrapiError(404, 'NotFoundError', 'No change of address is waiting');
    }

    /** Something of the server's that failed: $why is logged, so it holds no value. */
    private static function unavailable(string $why): StrapiError
    {
        Log::error('camis: a change of address was answered 503: '.$why);

        return new StrapiError(503, 'ServiceUnavailableError', 'Service Unavailable');
    }

    private static function nameOf(\Throwable $error): string
    {
        return (new \ReflectionClass($error))->isAnonymous() ? 'an anonymous class' : class_basename($error);
    }

    /** @param array<string, int|string> $headers */
    private static function refusal(StrapiError $error, array $headers = []): JsonResponse
    {
        return self::answer(['data' => null, 'error' => [
            'status' => $error->status,
            'name' => $error->name,
            'message' => $error->getMessage(),
            'details' => $error->details === [] ? new \stdClass() : $error->details,
        ]], $error->status, $headers);
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, int|string> $headers
     */
    private static function answer(array $body, int $status, array $headers = []): JsonResponse
    {
        return new JsonResponse($body, $status, ['Cache-Control' => 'no-store', ...$headers]);
    }
}
