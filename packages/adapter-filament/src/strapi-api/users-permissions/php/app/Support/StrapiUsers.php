<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\Concerns\HasDocumentId;
use App\Models\User;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Mail\Message;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

final class StrapiUsers
{
    public const FIELDS = [
        'id' => ['column' => 'id', 'type' => 'integer'],
        'documentId' => ['column' => 'document_id', 'type' => 'string'],
        'username' => ['column' => 'username', 'type' => 'string'],
        'email' => ['column' => 'email', 'type' => 'email'],
        'provider' => ['column' => 'provider', 'type' => 'string'],
        'confirmed' => ['column' => 'confirmed', 'type' => 'boolean'],
        'blocked' => ['column' => 'blocked', 'type' => 'boolean'],
        'createdAt' => ['column' => 'created_at', 'type' => 'dateTime'],
        'updatedAt' => ['column' => 'updated_at', 'type' => 'dateTime'],
        // A user is published when it is made; Laravel's users table keeps no separate column.
        'publishedAt' => ['column' => 'created_at', 'type' => 'dateTime'],
    ];

    /** @var list<\Closure> Work waiting for the answer to go (later()). */
    private static array $later = [];

    /** @var \WeakMap<object, true>|null The applications whose terminate drains it. */
    private static ?\WeakMap $drains = null;

    public static function wire(User $user): array
    {
        if (($user->document_id ?? '') === '') {
            $user->forceFill(['document_id' => self::newDocumentId()])->saveQuietly();
        }

        return [
            'id' => $user->id,
            'documentId' => $user->document_id,
            'username' => $user->username,
            'email' => $user->email,
            'provider' => $user->provider ?? 'local',
            'confirmed' => (bool) $user->confirmed,
            'blocked' => (bool) $user->blocked,
            'createdAt' => $user->created_at?->toIso8601ZuluString('millisecond'),
            'updatedAt' => $user->updated_at?->toIso8601ZuluString('millisecond'),
            'publishedAt' => $user->created_at?->toIso8601ZuluString('millisecond'),
        ];
    }

    /**
     * A new account (local unless a provider made it), as users-permissions' user service adds one.
     * `$more` holds the keys register.allowedFields let the body carry: each stored on the
     * account where users has the column (the app's own `name` replaces the username there).
     */
    public static function add(array $values, array $more = []): User
    {
        $columns = array_flip(Schema::getColumnListing((new User())->getTable()));
        $user = new User();
        $user->forceFill([
            ...array_intersect_key($more, $columns),
            'name' => $more['name'] ?? $values['username'],
            'username' => $values['username'],
            'email' => mb_strtolower((string) $values['email']),
            'password' => $values['password'],
            'provider' => $values['provider'] ?? 'local',
            'confirmed' => (bool) ($values['confirmed'] ?? false),
            'blocked' => (bool) ($values['blocked'] ?? false),
            'document_id' => self::newDocumentId(),
        ])->save();

        return $user;
    }

    public static function advanced(): array
    {
        return StrapiSettings::get('users-permissions.advanced', (array) config('camis.users_permissions.advanced', []));
    }

    /**
     * The providers whose sign-in may sign in the password account of its address
     * (CAMIS_LINK_BY_EMAIL): a deliberate difference from Strapi, off unless listed.
     *
     * @return list<string>
     */
    public static function linkByEmail(): array
    {
        return array_values(array_filter((array) config('camis.users_permissions.link_by_email', []), 'is_string'));
    }

    public static function emails(): array
    {
        return StrapiSettings::get('users-permissions.email', (array) config('camis.users_permissions.email', []));
    }

    /**
     * Whether the auth routes keep from a caller whether an account exists
     * (CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE): a deliberate difference from Strapi, whose answers say.
     */
    public static function hidesAccounts(): bool
    {
        return (bool) config('camis.users_permissions.hide_account_existence', true);
    }

    /**
     * Work for after the answer has gone (an account's mail), so how long the answer takes does not
     * show whether there was any. It runs as the request terminates, with no queue worker: PHP-FPM
     * and LiteSpeed have sent the answer by then. A failure is reported, never answered.
     */
    public static function later(\Closure $work): void
    {
        self::$later[] = $work;
        // Once per application: its terminating callbacks run at every terminate a long-lived
        // process makes, so each drains the work waiting then, and none runs twice.
        self::$drains ??= new \WeakMap();
        if (! isset(self::$drains[app()])) {
            self::$drains[app()] = true;
            app()->terminating(function (): void {
                while (($work = array_shift(self::$later)) !== null) {
                    try {
                        $work();
                    } catch (\Throwable $error) {
                        report($error);
                    }
                }
            });
        }
    }


    /** Whether $password is the account's, by one hash check whatever the name found (StrapiHashes::matches). */
    public static function passwordMatches(?User $user, string $password): bool
    {
        return StrapiHashes::matches($password, $user, 'user');
    }

    public static function sendResetPassword(User $user, string $token): void
    {
        self::send($user->email, self::emails()['reset_password'] ?? [], [
            'URL' => self::advanced()['email_reset_password'] ?? null,
            'SERVER_URL' => url('/'),
            'USER' => self::wire($user),
            'TOKEN' => $token,
        ]);
    }

    /**
     * Stores a code to mail to the address $user was read with, unless the account has changed its
     * address or password since: a code is good only for the account it was asked for.
     */
    public static function keepCode(User $user, string $column, string $code): bool
    {
        return StrapiAccountCredentials::whileHeld($user, fn (): bool => $user->forceFill([$column => $code])->save());
    }

    /**
     * Confirms the account $code was mailed to, and answers what $then makes of it. Both hold the
     * account's row as the code was read with it, so a session made here is ended by any change
     * that comes after, and none is made for one that came before.
     */
    public static function confirm(string $code, \Closure $then): mixed
    {
        $user = User::query()->where('confirmation_token', $code)->first();
        $confirmed = $user === null ? false : StrapiAccountCredentials::whileHeld($user, static function () use ($user, $code, $then): mixed {
            // Another request may have used the code since, which changes no credential.
            if (! User::query()->whereKey($user->getKey())->where('confirmation_token', $code)->lockForUpdate()->exists()) {
                return false;
            }
            $user->forceFill(['confirmed' => true, 'confirmation_token' => null])->save();

            return $then($user);
        });

        return $confirmed === false ? throw StrapiError::validation('Invalid token') : $confirmed;
    }

    public static function sendConfirmation(User $user): void
    {
        $token = bin2hex(random_bytes(20));
        if (! self::keepCode($user, 'confirmation_token', $token)) {
            return;
        }
        self::send($user->email, self::emails()['email_confirmation'] ?? [], [
            'URL' => url('/api/auth/email-confirmation'),
            'SERVER_URL' => url('/'),
            'USER' => self::wire($user),
            'CODE' => $token,
        ]);
    }

    /**
     * Strapi's yup validation of a request body, with its messages: each rule is a field's list of
     * checks (required, email, address, nonEmpty, maxPassword, or same:<field>).
     *
     * @param array<string, list<string>> $rules
     */
    public static function validate(array $body, array $rules): void
    {
        $errors = [];
        foreach ($rules as $field => $checks) {
            $message = self::check($body, $field, $checks);
            if ($message === null) {
                continue;
            }
            $error = ['path' => [$field], 'message' => $message, 'name' => 'ValidationError'];
            if (array_key_exists($field, $body)) {
                $error['value'] = $body[$field];
            }
            $errors[] = $error;
        }
        if ($errors !== []) {
            $message = count($errors) > 1 ? count($errors).' errors occurred' : $errors[0]['message'];

            throw StrapiError::validation($message, ['errors' => $errors]);
        }
    }

    public static function application(string $message): StrapiError
    {
        return new StrapiError(400, 'ApplicationError', $message);
    }

    /**
     * The top-level start and limit the /users routes take, through Strapi's query-params
     * transform: page and pageSize are checked but never applied, and a limit of -1 or 0 is none.
     */
    public static function paginate(Builder $query, array $params): void
    {
        $page = $params['page'] ?? null;
        $pageSize = $params['pageSize'] ?? null;
        $start = $params['start'] ?? null;
        $limit = $params['limit'] ?? null;
        if (($page !== null || $pageSize !== null) && ($start !== null || $limit !== null)) {
            throw new StrapiError(400, 'PaginationError', 'Invalid pagination attributes. The page parameters are incorrect and must be in the pagination object');
        }
        foreach (['page' => $page, 'pageSize' => $pageSize] as $name => $value) {
            $number = self::number($value);
            if ($value !== null && (! self::isInteger($number) || $number <= 0)) {
                throw new StrapiError(400, 'PaginationError', "Invalid '{$name}' parameter. Expected an integer > 0, received: ".(is_scalar($value) ? (string) $value : json_encode($value)));
            }
        }
        $offset = $start === null ? 0 : self::number($start);
        if (! self::isInteger($offset) || $offset < 0) {
            throw StrapiError::validation('convertStartQueryParams expected a positive integer got '.self::printed($offset));
        }
        $count = $limit === null ? -1 : self::number($limit);
        if (! self::isInteger($count) || $count < -1) {
            throw StrapiError::validation('convertLimitQueryParams expected a positive integer got '.self::printed($count));
        }
        if ($count > 0) {
            $query->limit((int) $count);
        } elseif ($offset > 0) {
            $query->limit(PHP_INT_MAX); // MySQL accepts no OFFSET without a LIMIT
        }
        if ($offset > 0) {
            $query->offset((int) $offset);
        }
    }

    private static function check(array $body, string $field, array $checks): ?string
    {
        $value = $body[$field] ?? null;
        $present = $value !== null && $value !== '';
        foreach ($checks as $check) {
            $failed = match (true) {
                // Strapi validates strictly: a number, boolean or null is no string either.
                $check === 'string' => array_key_exists($field, $body) && ! is_string($value),
                // yup's strapiID(): a string or a non-negative integer, never a list of them.
                $check === 'id' => array_key_exists($field, $body) && ! is_string($value) && ! (is_int($value) && $value >= 0),
                // users-permissions' update test: a missing, null or empty password passes here.
                $check === 'updatePassword' => $present && ! is_string($value),
                str_starts_with($check, 'max:') => is_string($value) && mb_strlen($value) > (int) substr($check, 4),
                $check === 'required' => ! $present,
                $check === 'email' => $present && filter_var($value, FILTER_VALIDATE_EMAIL) === false,
                // One to give an account: stricter than 'email', which an account's own may be.
                $check === 'address' => $present && CamisAccountAddresses::stored($value) === null,
                $check === 'nonEmpty' => array_key_exists($field, $body) && (! is_scalar($value) || (string) $value === ''),
                $check === 'maxPassword' => is_string($value) && strlen($value) > 72,
                str_starts_with($check, 'same:') => $present && $value !== ($body[substr($check, 5)] ?? null),
                default => false,
            };
            if ($failed) {
                return match (true) {
                    $check === 'string' => "{$field} must be a `string` type, but the final value was: `".self::yupPrinted($value).'`.',
                    $check === 'id' => "{$field} must be a `strapiID` type, but the final value was: `".self::yupPrinted($value).'`.',
                    $check === 'updatePassword' => 'Password must be at least 1 character',
                    str_starts_with($check, 'max:') => "{$field} must be at most ".substr($check, 4).' characters',
                    $check === 'required' => "{$field} is a required field",
                    $check === 'email', $check === 'address' => "{$field} must be a valid email",
                    $check === 'nonEmpty' => "{$field} must be at least 1 characters",
                    $check === 'maxPassword' => 'Password must be less than 73 bytes',
                    default => 'Passwords do not match',
                };
            }
        }

        return null;
    }

    /**
     * yup's printValue with quoted strings: a scalar as JavaScript prints it, an array or object as
     * JSON indented by two spaces, each scalar in it replaced by its own printed form first.
     */
    private static function yupPrinted(mixed $value): string
    {
        if (! is_array($value)) {
            return self::yupPrintedScalar($value);
        }
        $json = (string) json_encode(self::yupPrintedLeaves($value), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        return (string) preg_replace_callback('/^((?:    )+)/m', fn (array $m): string => str_repeat('  ', intdiv(strlen($m[1]), 4)), $json);
    }

    private static function yupPrintedLeaves(array $value): array
    {
        return array_map(fn (mixed $item): mixed => is_array($item) ? self::yupPrintedLeaves($item) : self::yupPrintedScalar($item), $value);
    }

    private static function yupPrintedScalar(mixed $value): string
    {
        return match (true) {
            $value === null => 'null',
            is_bool($value) => $value ? 'true' : 'false',
            is_string($value) => '"'.$value.'"',
            is_float($value) && is_finite($value) && floor($value) === $value && abs($value) < 1e21 => sprintf('%.0f', $value),
            default => (string) json_encode($value),
        };
    }

    /** JavaScript's Number() of a query value: '' is 0, and what does not parse is NaN. */
    private static function number(mixed $value): int|float
    {
        if (is_int($value) || is_float($value)) {
            return $value;
        }
        if (! is_string($value)) {
            return NAN;
        }
        $value = trim($value);

        return $value === '' ? 0 : (is_numeric($value) ? $value + 0 : NAN);
    }

    private static function isInteger(int|float $number): bool
    {
        return is_int($number) || (is_finite($number) && floor($number) === $number);
    }

    private static function printed(int|float $number): string
    {
        return is_nan($number) ? 'NaN' : (self::isInteger($number) ? (string) (int) $number : (string) $number);
    }

    /**
     * A registration that named an address or username already taken, with confirmation on: the
     * address is told by mail rather than in the answer. The mail names neither the account nor
     * what was sent, so a stranger's registration puts nothing of theirs into it.
     */
    public static function sendRegistrationNotice(string $email): void
    {
        $mail = (array) config('camis.users_permissions.account_emails.registration_attempted', []);
        $sender = self::emails()['email_confirmation'] ?? [];
        self::send($email, ['from' => $sender['from'] ?? [], 'response_email' => $sender['response_email'] ?? ''] + $mail, ['USER' => []]);
    }

    private static function send(string $to, array $template, array $variables): void
    {
        $html = self::template((string) ($template['message'] ?? ''), $variables);
        $subject = self::template((string) ($template['object'] ?? ''), ['USER' => $variables['USER']]);
        $from = (array) ($template['from'] ?? []);
        Mail::html($html, function (Message $message) use ($to, $subject, $from, $template): void {
            $message->to($to)->subject($subject);
            if (($from['email'] ?? '') !== '') {
                $message->from($from['email'], ($from['name'] ?? '') !== '' ? $from['name'] : null);
            }
            if (($template['response_email'] ?? '') !== '') {
                $message->replyTo($template['response_email']);
            }
        });
    }

    /** Strapi's lodash template interpolation: <%= NAME %> and <%= USER.username %>. */
    private static function template(string $layout, array $variables): string
    {
        return (string) preg_replace_callback('/<%=\s*([A-Za-z_][\w.]*)\s*%>/', function (array $match) use ($variables): string {
            $value = $variables;
            foreach (explode('.', $match[1]) as $key) {
                $value = is_array($value) ? ($value[$key] ?? '') : '';
            }

            return is_scalar($value) ? (string) $value : '';
        }, $layout);
    }

    public static function newDocumentId(): string
    {
        return (new class () {
            use HasDocumentId;
        })::newDocumentId();
    }
}
