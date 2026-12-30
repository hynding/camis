import { PHP_MARKER } from "../../hooks/names";
import { phpSingleQuoted } from "../../php-literal";
import { runtimePhp } from "../../runtime-php";

export const USERNAME_MIGRATION_PATH =
  "database/migrations/0001_01_02_000000_add_username_to_users_table.php";

export const emitUsernameMigration = (): string =>
  runtimePhp(
    new URL(
      "./php/database/migrations/0001_01_02_000000_add_username_to_users_table.php",
      import.meta.url,
    ),
  );

// Exported so the Strapi storage layout's own AuthController (strapi-api/storage/auth.ts) can
// reuse the identical wire shape and injection-safe quoting instead of redefining them.
export const strapiUser =
  "['id' => $user->id, 'username' => $user->username, 'email' => $user->email]";

/**
 * Strapi users-permissions' auth controller over Sanctum personal access tokens: local register
 * and login, the password routes and email confirmation, with Strapi's checks in Strapi's order.
 */
export const emitAuthController = (defaultRole: string | undefined): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api;

use App\\Http\\Controllers\\Controller;
use App\\Models\\User;
use App\\Support\\CamisAccountLimits;
use App\\Support\\CamisSignUp;
use App\\Support\\CamisSignUpStop;
use App\\Support\\StrapiAccountCredentials;
use App\\Support\\StrapiError;
use App\\Support\\StrapiProviders;
use App\\Support\\StrapiRateLimits;
use App\\Support\\StrapiSessions;
use App\\Support\\StrapiUsers;
use Illuminate\\Database\\UniqueConstraintViolationException;
use Illuminate\\Http\\JsonResponse;
use Illuminate\\Http\\RedirectResponse;
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Hash;${defaultRole !== undefined ? "\nuse Spatie\\Permission\\Models\\Role;" : ""}

class AuthController extends Controller
{
    private const ALWAYS_ALLOWED_KEYS = ['username', 'password', 'email'];

    /** The users table's username and email columns: no account has a longer name. */
    private const MAX_IDENTIFIER_LENGTH = 255;

    public function register(Request $request): JsonResponse
    {
        $settings = StrapiUsers::advanced();
        if (! (bool) ($settings['allow_register'] ?? false)) {
            throw StrapiUsers::application('Register action is currently disabled');
        }
        $body = $request->json()->all();
        // Not narrowed to the user's public attributes: a project may knowingly allow any of them.
        $allowed = [...self::ALWAYS_ALLOWED_KEYS, ...(array) config('camis.users_permissions.register.allowed_fields', [])];
        // The screen's fields are the hook's alone: taken from the body, never written to the account.
        $screened = CamisSignUp::fieldNames();
        $invalid = array_diff(array_map('strval', array_keys($body)), [...$allowed, ...$screened]);
        if ($invalid !== []) {
            throw StrapiError::validation('Invalid parameters: '.implode(', ', $invalid));
        }
        StrapiUsers::validate($body, ['email' => ['string', 'required', 'address'], 'username' => ['string', 'required', 'max:255'], 'password' => ['string', 'required', 'maxPassword']]);
        // Before any account is looked up or made, so a refused sign-up leaves nothing behind.
        try {
            $given = CamisSignUp::screen('local', mb_strtolower((string) $body['email']), (string) $body['username'], CamisSignUp::fields($body));
        } catch (CamisSignUpStop $stop) {
            throw $stop->error;
        }
${
  defaultRole !== undefined
    ? `        $role = Role::query()->where('name', ${phpSingleQuoted(defaultRole)})->first()
            ?? throw StrapiUsers::application('Impossible to find the default role');
`
    : ""
}        $email = mb_strtolower((string) $body['email']);
        $username = (string) $body['username'];
        // A username is looked up as an address too, as Strapi looks it up, so one naming another
        // address would tell its registrant whether that address has an account: refused first.
        // Read folded, since a collation may read a look-alike "@" (fullwidth, small) as "@".
        $folded = StrapiRateLimits::folded($username);
        if (StrapiUsers::hidesAccounts() && str_contains($folded, '@') && $folded !== StrapiRateLimits::folded($email)) {
            throw StrapiError::validation('username must not be an email address other than the one registering');
        }
        $taken = User::query()->where(fn ($q) => $q->where('email', $email)->orWhere('username', $email)
            ->orWhere('username', $username)->orWhere('email', $username))->exists();
        $confirm = (bool) ($settings['email_confirmation'] ?? false);
        // With confirmation on, a new account's answer carries nothing of it, so a taken address or
        // username can be answered alike, at the same hashing cost, and told by mail instead.
        // Without it a new account is answered with its session, which a taken one cannot fake.
        $hidden = $confirm && StrapiUsers::hidesAccounts();
        if ($taken && ! $hidden) {
            throw StrapiUsers::application('Email or Username are already taken');
        }
        $password = Hash::make((string) $body['password']);
        $user = null;
        if (! $taken) {
            try {
                // Its own savepoint, so a refused insert leaves an enclosing transaction usable.
                // A screened field is the screen's to read, never stored.
                $allowedValues = array_intersect_key($body, array_diff_key(array_flip($allowed), array_flip($screened)));
                $user = DB::transaction(fn (): User => StrapiUsers::add([
                    ...$allowedValues,
                    'provider' => 'local',
                    'username' => $username,
                    'email' => $email,
                    'password' => $password,
                    'confirmed' => ! $confirm,
                ], array_diff_key($allowedValues, array_flip(self::ALWAYS_ALLOWED_KEYS))));
            } catch (UniqueConstraintViolationException) {
                // A concurrent registration took the name after the check: it is a taken one.
                if (! $hidden) {
                    throw StrapiUsers::application('Email or Username are already taken');
                }
            }
        }
        if ($user === null) {
            StrapiUsers::later(function () use ($email): void {
                if (StrapiRateLimits::mailable('registration-notice', $email)) {
                    StrapiUsers::sendRegistrationNotice($email);
                }
            });

            return response()->json(['email' => $email, 'sent' => true]);
        }${defaultRole !== undefined ? "\n        $user->assignRole($given ?? $role);" : ""}
        // As any Laravel sign-up: the app's own listeners (a welcome, its verification mail) run.
        event(new \\Illuminate\\Auth\\Events\\Registered($user));
        if ($hidden) {
            StrapiUsers::later(fn () => StrapiUsers::sendConfirmation($user));

            return response()->json(['email' => $email, 'sent' => true]);
        }
        if ($confirm) {
            try {
                StrapiUsers::sendConfirmation($user);
            } catch (\\Throwable $error) {
                report($error);

                throw StrapiUsers::application('Error sending confirmation email');
            }

            return response()->json(['user' => StrapiUsers::wire($user)]);
        }

        return response()->json(StrapiSessions::registered($request, $user));
    }

    public function login(Request $request): JsonResponse
    {
        if (! StrapiProviders::enabled('email')) {
            throw StrapiUsers::application('This provider is disabled');
        }
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['identifier' => ['string', 'required'], 'password' => ['string', 'required']]);
        $identifier = (string) $body['identifier'];
        if (mb_strlen($identifier) > self::MAX_IDENTIFIER_LENGTH) {
            throw StrapiError::validation('Invalid identifier or password');
        }
        // The turn is the name about to be looked up, so no other field of the request can stand
        // in for it, and taken first, so nothing the lookup finds can bear on it.
        StrapiRateLimits::refuseNamed($request, 'sign-in', $identifier);
        $user = User::query()->where('provider', 'local')
            ->where(fn ($q) => $q->where('email', mb_strtolower($identifier))->orWhere('username', $identifier))
            ->first();
        $user = CamisAccountLimits::reached($user, $identifier);
        // One hash check whether or not the name found an account with a password, as Strapi's
        // order of errors already hides which of them failed.
        if (! StrapiUsers::passwordMatches($user, (string) $body['password'])) {
            throw StrapiError::validation('Invalid identifier or password');
        }
        if ((bool) (StrapiUsers::advanced()['email_confirmation'] ?? false) && ! (bool) $user->confirmed) {
            // A registration sets the password of a new account only, so saying the account waits
            // on its email would tell whoever registered the address that it was new.
            throw StrapiUsers::hidesAccounts()
                ? StrapiError::validation('Invalid identifier or password')
                : StrapiUsers::application('Your account email is not confirmed');
        }
        if ((bool) $user->blocked) {
            throw StrapiUsers::application('Your account has been blocked by an administrator');
        }

        return StrapiSessions::login($request, $user);
    }

    public function changePassword(Request $request): JsonResponse
    {
        $user = $request->user() ?? throw StrapiUsers::application('You must be authenticated to reset your password');
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['password' => ['string', 'required', 'maxPassword'], 'passwordConfirmation' => ['string', 'required', 'same:password'], 'currentPassword' => ['string', 'required']]);
        if (! StrapiUsers::passwordMatches($user, (string) $body['currentPassword'])) {
            throw StrapiError::validation('The provided current password is invalid');
        }
        if ($body['currentPassword'] === $body['password']) {
            throw StrapiError::validation('Your new password must be different than your current password');
        }
        $password = Hash::make((string) $body['password']);
        // Refused if the password was changed while it was checked: this caller proved the old one.
        $session = StrapiAccountCredentials::whileHeld($user, function () use ($user, $password): array {
            StrapiAccountCredentials::save($user, ['password' => $password]);

            return StrapiSessions::reissue($user);
        });

        return $session === false
            ? throw StrapiError::validation('The provided current password is invalid')
            : response()->json($session);
    }

    public function forgotPassword(Request $request): JsonResponse
    {
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['email' => ['string', 'required', 'email']]);
        $email = mb_strtolower((string) $body['email']);
        StrapiRateLimits::refuseNamed($request, 'recovery', $email);
        $user = User::query()->where('email', $email)->first();
        if ($user === null || (bool) $user->blocked) {
            return response()->json(['ok' => true]);
        }
        $reset = function () use ($user): void {
            if (! StrapiRateLimits::mailable('reset-password', (string) $user->email)) {
                return;
            }
            $token = bin2hex(random_bytes(64));
            // Saved before sending, so an administrator can still hand out the link if the mail fails.
            if (StrapiUsers::keepCode($user, 'reset_password_token', $token)) {
                StrapiUsers::sendResetPassword($user, $token);
            }
        };
        StrapiUsers::hidesAccounts() ? StrapiUsers::later($reset) : $reset();

        return response()->json(['ok' => true]);
    }

    public function resetPassword(Request $request): JsonResponse
    {
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['password' => ['string', 'required', 'maxPassword'], 'passwordConfirmation' => ['string', 'required', 'same:password'], 'code' => ['string', 'required']]);
        $user = User::query()->where('reset_password_token', (string) $body['code'])->first()
            ?? throw StrapiError::validation('Incorrect code provided');
        $password = Hash::make((string) $body['password']);
        // The code is taken back with every change of the credentials, so it is good once.
        $session = StrapiAccountCredentials::whileHeld($user, function () use ($user, $password): array {
            StrapiAccountCredentials::save($user, ['reset_password_token' => null, 'password' => $password]);

            return StrapiSessions::reissue($user);
        });

        return $session === false
            ? throw StrapiError::validation('Incorrect code provided')
            : response()->json($session);
    }

    public function emailConfirmation(Request $request): RedirectResponse
    {
        $query = $request->query();
        StrapiUsers::validate($query, ['confirmation' => ['string', 'required']]);
        StrapiUsers::confirm((string) $query['confirmation'], fn (): bool => true);
        $redirection = StrapiUsers::advanced()['email_confirmation_redirection'] ?? null;

        return redirect()->away(is_string($redirection) && $redirection !== '' ? $redirection : '/');
    }

    public function sendEmailConfirmation(Request $request): JsonResponse
    {
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['email' => ['string', 'required', 'email']]);
        $email = mb_strtolower((string) $body['email']);
        StrapiRateLimits::refuseNamed($request, 'confirmation', $email);
        $user = User::query()->where('email', $email)->first();
        if (StrapiUsers::hidesAccounts()) {
            // Every address is answered alike; only an account still to be confirmed gets the mail.
            if ($user !== null && ! (bool) $user->confirmed && ! (bool) $user->blocked) {
                StrapiUsers::later(function () use ($user): void {
                    if (StrapiRateLimits::mailable('confirmation', (string) $user->email)) {
                        StrapiUsers::sendConfirmation($user);
                    }
                });
            }

            return response()->json(['email' => $email, 'sent' => true]);
        }
        if ($user === null) {
            return response()->json(['email' => $body['email'], 'sent' => true]);
        }
        if ((bool) $user->confirmed) {
            throw StrapiUsers::application('Already confirmed');
        }
        if ((bool) $user->blocked) {
            throw StrapiUsers::application('User blocked');
        }
        if (StrapiRateLimits::mailable('confirmation', (string) $user->email)) {
            StrapiUsers::sendConfirmation($user);
        }

        return response()->json(['email' => $user->email, 'sent' => true]);
    }
}
`;
