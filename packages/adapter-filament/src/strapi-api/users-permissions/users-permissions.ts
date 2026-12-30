import type { GeneratedFile } from "@camis/adapter-kernel";
import { PHP_MARKER } from "../../hooks/names";
import { sessionsConfigKeys } from "./sessions";
import { runtimePhp } from "../../runtime-php";

/**
 * Strapi's users-permissions plugin on the Laravel users table: the user wire shape, the advanced
 * and email settings, the account emails, the /users routes and the check that a blocked or
 * unconfirmed session is refused. The auth routes themselves are AuthController's (auth.ts).
 */

export const USERS_PERMISSIONS_MIGRATION_PATH =
  "database/migrations/0001_01_02_000001_add_users_permissions_to_users_table.php";
export const ROLE_DOCUMENT_ID_MIGRATION_PATH =
  "database/migrations/9999_12_31_000000_add_document_id_to_roles_table.php";
export const MILLISECOND_TIMESTAMPS_MIGRATION_PATH =
  "database/migrations/9999_12_31_000001_millisecond_timestamps_on_users_and_roles.php";
export const SETTINGS_MIGRATION_PATH =
  "database/migrations/0001_01_02_000002_create_strapi_settings_table.php";

/** The columns Strapi's up_users has and Laravel's users lacks. */
export const emitUsersPermissionsMigration = (): string =>
  runtimePhp(
    new URL(
      "./php/database/migrations/0001_01_02_000001_add_users_permissions_to_users_table.php",
      import.meta.url,
    ),
  );

/** Strapi's documentId on Spatie's roles table, so a role keeps the one a Strapi archive gave it. */
export const emitRoleDocumentIdMigration = (): string =>
  runtimePhp(
    new URL(
      "./php/database/migrations/9999_12_31_000000_add_document_id_to_roles_table.php",
      import.meta.url,
    ),
  );

/** Strapi's millisecond timestamps on Laravel's users table and Spatie's roles table. */
export const emitMillisecondTimestampsMigration = (): string =>
  runtimePhp(new URL(`./php/${MILLISECOND_TIMESTAMPS_MIGRATION_PATH}`, import.meta.url));

/** Spatie's role model, with Strapi's millisecond timestamps, and the config that makes it Spatie's. */
export const millisecondRoleFiles = (): GeneratedFile[] =>
  ["app/Models/StrapiRole.php", "config/permission.php"].map((path) => ({
    path,
    content: runtimePhp(new URL(`./php/${path}`, import.meta.url)),
  }));

export const emitSettingsMigration = (): string =>
  runtimePhp(
    new URL(
      "./php/database/migrations/0001_01_02_000002_create_strapi_settings_table.php",
      import.meta.url,
    ),
  );

/** Strapi's plugin store: settings an administrator edits at runtime, over config's defaults. */
export const emitStrapiSettings = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiSettings.php", import.meta.url));

/** The users-permissions defaults a new Strapi project starts with, as config/camis.php keys. */
export const usersPermissionsConfigKeys = (): string => `

    // Strapi's users-permissions settings as a new project starts with them; the admin's
    // Users & Permissions settings page overrides them at runtime (strapi_settings).
    'users_permissions' => [${sessionsConfigKeys()}
        // Whether DELETE /users/me asks for the account's current password, so that a copied token
        // alone cannot delete an account: on unless the variable is false or 0.
        'account_deletion' => [
            'require_password' => ! in_array(env('CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD'), [false, '0'], true),
        ],
        // A sign-in or recovery mail counts per client address and the name it gives, at
        // auth_throttle_per_minute; this caps one address's turns across every name it gives
        // (never below that rate), high enough that the address's other users are not locked out.
        'auth_address_throttle_per_minute' => max(1, (int) env('CAMIS_AUTH_ADDRESS_THROTTLE_PER_MINUTE', 50)),
        // A deliberate difference from Strapi, whose answers tell a caller whether an account
        // exists: registration (with email confirmation on) and the confirmation resend answer
        // every address alike, telling the address by mail instead, and account mail is sent once
        // the answer has gone. false restores Strapi's answers.
        'hide_account_existence' => (bool) env('CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE', true),
        // How many mails of one kind (registration notice, confirmation resend, recovery) one
        // address gets in an hour, since each goes to an address the caller names. A small burst,
        // so another caller cannot spend a requester's only mail; floored at 1.
        'account_mail_per_hour' => max(1, (int) env('CAMIS_ACCOUNT_MAIL_PER_HOUR', 3)),
        // The mail a registration of a taken address or username sends the address it named, with
        // the account confirmation's sender: one text for both, so it says neither was taken.
        'account_emails' => [
            'registration_attempted' => [
                'object' => 'Account registration',
                'message' => "<p>Someone tried to register an account with this email address.</p>\\n\\n<p>If you already have an account, sign in, or reset your password if you have forgotten it. If you were registering a new account, try again with a different username. Otherwise you can ignore this email.</p>",
            ],
        ],
        // users-permissions' register.allowedFields: body keys register takes beside username,
        // email and password (comma separated). A key the user has no column for is accepted and
        // dropped, as Strapi drops it.
        'register' => [
            'allowed_fields' => array_values(array_filter(array_map('trim', explode(',', (string) env('CAMIS_REGISTER_ALLOWED_FIELDS', ''))))),
        ],
        // Providers whose sign-in also signs in the password ("local") account of the address
        // they vouch for (comma separated; none by default, as in Strapi). Name only providers
        // that verify addresses: the profile checks refuse an unverified one for Google and GitHub.
        'link_by_email' => array_values(array_filter(array_map('trim', explode(',', (string) env('CAMIS_LINK_BY_EMAIL', ''))))),
        'advanced' => [
            'unique_email' => true,
            'allow_register' => (bool) env('CAMIS_ALLOW_REGISTER', true),
            'email_confirmation' => (bool) env('CAMIS_EMAIL_CONFIRMATION', false),
            'email_reset_password' => env('CAMIS_EMAIL_RESET_PASSWORD_URL'),
            'email_confirmation_redirection' => env('CAMIS_EMAIL_CONFIRMATION_REDIRECTION'),
        ],
        // A sender left empty is Laravel's mail.from.
        'email' => [
            'reset_password' => [
                'from' => ['name' => null, 'email' => null],
                'response_email' => '',
                'object' => 'Reset password',
                'message' => "<p>We heard that you lost your password. Sorry about that!</p>\\n\\n<p>But don’t worry! You can use the following link to reset your password:</p>\\n<p><%= URL %>?code=<%= TOKEN %></p>\\n\\n<p>Thanks.</p>",
            ],
            'email_confirmation' => [
                'from' => ['name' => null, 'email' => null],
                'response_email' => '',
                'object' => 'Account confirmation',
                'message' => "<p>Thank you for registering!</p>\\n\\n<p>You have to confirm your email address. Please click on the link below.</p>\\n\\n<p><%= URL %>?confirmation=<%= CODE %></p>\\n\\n<p>Thanks.</p>",
            ],
        ],
    ],`;

/**
 * The user as Strapi's users-permissions sanitizes it, the settings, the account emails and
 * Strapi's yup validation messages for the auth and user bodies.
 */
export const emitStrapiUsers = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiUsers.php", import.meta.url));

/**
 * How a route takes credentials beyond Laravel's own guard. `optional`: a request may come without
 * a session (it then acts as the public role), but a token that does not verify is refused, as
 * Strapi refuses it on every route. `guest`: a route Strapi grants to its public role alone
 * (logging in, registering, recovering a password), which a session is forbidden. `required`
 * (with API tokens, in place of `auth:sanctum`): a session or an API token, which StrapiApiToken
 * has already checked against the route and which acts for no account.
 */
/**
 * The user as a relation target: populate, filters and sort reach it through these maps, and it
 * renders as users-permissions' user. Its role is a relation as on Strapi, which only an API token
 * holding the role's find reaches (no content grant does), so for anyone else populate leaves it
 * out and a filter on it is an invalid key; a project without roles keeps none. Spatie keeps a
 * user's roles as a morph-to-many, but Strapi's user holds one role, so it renders as one.
 */
export const emitUserSerializer = (secured: boolean): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Serializers;

use App\\Models\\User;
use App\\Support\\StrapiUsers;

final class UserSerializer
{
    /** Wire path → column, for StrapiQuery's filters, sort and fields. */
    public const FIELDS = StrapiUsers::FIELDS + [${
      secured
        ? `
        'role' => ['relation' => 'roles', 'kind' => 'morphToOne', 'model' => \\Spatie\\Permission\\Models\\Role::class, 'serializer' => \\App\\Http\\Serializers\\RoleSerializer::class, 'foreignKey' => null, 'uid' => 'plugin::users-permissions.role', 'holder' => 'self', 'draftPublish' => false, 'localized' => false],
    `
        : ""
    }];

    public const COMPONENTS = [];

    public const ZONES = [];

    public const DRAFT_PUBLISH = false;

    public const LOCALIZED = false;

    public static function toWire(User $m): array
    {
        return StrapiUsers::wire($m);
    }
}
`;

/**
 * users-permissions' role as a relation target (the user's role, populated for an API token that
 * may read roles). Spatie's roles keep only the type: Strapi's name and description come from it
 * and the IR, so a filter or sort on either reads the type.
 */
export const emitRoleSerializer = (): string =>
  runtimePhp(new URL("./php/app/Http/Serializers/RoleSerializer.php", import.meta.url));

export const emitStrapiCredentials = (tokens = false): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Middleware;
${tokens ? "\nuse App\\Support\\StrapiApiTokens;" : ""}
use App\\Support\\StrapiError;
use Closure;${tokens ? "\nuse Illuminate\\Auth\\AuthenticationException;" : ""}
use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Auth;
use Symfony\\Component\\HttpFoundation\\Response;

final class StrapiCredentials
{
    public function handle(Request $request, Closure $next, string $mode): Response
    {
${
  tokens
    ? `        if (StrapiApiTokens::active() || ($request->bearerToken() === null && $mode !== 'required')) {
            return $next($request);
        }
        if ($request->bearerToken() === null) {
            throw new AuthenticationException();
        }`
    : `        if ($request->bearerToken() === null) {
            return $next($request);
        }`
}
        if (Auth::guard('sanctum')->user() === null) {
            throw new StrapiError(401, 'UnauthorizedError', 'Missing or invalid credentials');
        }
        if ($mode === 'guest') {
            throw new StrapiError(403, 'ForbiddenError', 'Forbidden');
        }
        Auth::shouldUse('sanctum');

        return $next($request);
    }
}
`;

/** What ends an account's sessions with its password or address, and what a sign-in must still find. */
export const emitStrapiAccountCredentials = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiAccountCredentials.php", import.meta.url));

/** users-permissions' strategy refuses a session whose user was blocked or is unconfirmed. */
export const emitStrapiActiveUser = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/StrapiActiveUser.php", import.meta.url));

/** Cookie encryption on the provider routes, which leaves the refresh cookie as issued. */
export const emitStrapiEncryptCookies = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/StrapiEncryptCookies.php", import.meta.url));

/** The credential throttle: a bucket per group of routes, by address, name given or caller account. */
export const emitStrapiRateLimits = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiRateLimits.php", import.meta.url));

/** A credential route's turn of its group's bucket, taken where the route lists it. */
export const emitStrapiThrottle = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/StrapiThrottle.php", import.meta.url));

/**
 * users-permissions' /users routes: the list, count and read are the builtin user's read grant,
 * and its writes its create, update and delete grants. /users/me is every session's.
 */
/** `guests`: the list is served without a session too, on the public role's user grants. */
export const emitUserController = (secured: boolean, guests = false): string => {
  const allow = (permission: string): string =>
    secured ? `\n        $this->allow($request, '${permission}');` : "";
  const roleRule = secured ? ", 'role' => ['required', 'id']" : "";
  const assignRole = secured
    ? `
        $role = Role::query()->find($body['role']);
        if ($role === null) {
            throw StrapiUsers::application('1 relation(s) of type plugin::users-permissions.role associated with this entity do not exist');
        }
`
    : "";
  // false: the body names no role, which the update leaves as it is.
  const updateRole = secured
    ? `        $role = array_key_exists('role', $body) ? (is_scalar($body['role']) ? Role::query()->find($body['role']) : null) : false;
        if ($role === null) {
            throw StrapiUsers::application('1 relation(s) of type plugin::users-permissions.role associated with this entity do not exist');
        }
`
    : "";
  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api;

use App\\Http\\Controllers\\Controller;
use App\\Http\\Serializers\\UserSerializer;
use App\\Models\\User;${guests ? "\nuse App\\Support\\PublicRole;" : ""}
use App\\Support\\CamisAccountAddresses;
use App\\Support\\StrapiAccountCredentials;
use App\\Support\\StrapiAccounts;${secured ? "\nuse App\\Support\\StrapiApiTokens;" : ""}
use App\\Support\\StrapiError;
use App\\Support\\StrapiPopulate;
use App\\Support\\StrapiQuery;
use App\\Support\\StrapiSessions;
use App\\Support\\StrapiUsers;
use Illuminate\\Database\\Eloquent\\Builder;
use Illuminate\\Http\\JsonResponse;
use Illuminate\\Http\\Request;
use Illuminate\\Http\\Response;
use Illuminate\\Support\\Facades\\Hash;${secured ? "\nuse Spatie\\Permission\\Models\\Role;" : ""}

/** Strapi users-permissions' user controller over the Laravel users table. */
final class UserController extends Controller
{
    public function find(Request $request): JsonResponse
    {${allow("user.read")}
        $params = $request->query();
        $query = $this->filtered($request);
        StrapiUsers::paginate($query, $params);

        return response()->json(StrapiPopulate::many($query->get(), $params, UserSerializer::class, $request->user()));
    }

    /**
     * Strapi answers a user it cannot find with an empty body, not a 404. Its fetch keeps the
     * query's start, so any start past 0 finds nothing.
     */
    public function findOne(Request $request, string $id): JsonResponse|Response
    {${allow("user.read")}
        $params = $request->query();
        $query = User::query()->whereKey($id);
        StrapiUsers::paginate($query, $params);
        $user = $query->first();

        return $user === null
            ? response()->noContent()
            : response()->json(StrapiPopulate::one($user, $params, UserSerializer::class, $request->user()));
    }

    /** Strapi checks start and limit on a count too, though it counts every match. */
    public function count(Request $request): JsonResponse
    {${allow("user.read")}
        $query = $this->filtered($request);
        StrapiUsers::paginate($query->clone(), $request->query());

        return response()->json($query->count());
    }

    /** An API token's request reaches here with no account of its own. */
    public function me(Request $request): JsonResponse
    {
        $user = $request->user() ?? throw new StrapiError(401, 'UnauthorizedError', 'Unauthorized');

        return response()->json(StrapiPopulate::one($user, $request->query(), UserSerializer::class, $user));
    }

    /**
     * The session's own account, with every row it owns, its sessions and tokens. No id is read, so
     * a session deletes no account but its own; the current password (unless the project turns it
     * off) keeps a copied token alone from deleting it. Answered as DELETE /users/:id answers.
     */
    public function destroyMe(Request $request): JsonResponse
    {
        $user = $request->user() ?? throw new StrapiError(401, 'UnauthorizedError', 'Unauthorized');
        if (StrapiAccounts::requiresPassword()) {
            $sent = $request->json('password');
            $password = is_string($sent) ? $sent : '';
            // One hash check whatever was sent, and one answer for a missing and a wrong password.
            if (! StrapiUsers::passwordMatches($user, $password) || ! is_string($sent)) {
                throw StrapiError::validation('The provided current password is invalid');
            }
        }
        $wire = StrapiUsers::wire($user);
        StrapiAccountCredentials::writing($request, $user, fn () => StrapiAccounts::delete($user));
        $response = response()->json($wire);

        return StrapiSessions::cookieMode($request) ? $response->withCookie(StrapiSessions::forget()) : $response;
    }

    public function create(Request $request): JsonResponse
    {${allow("user.create")}
        $body = $request->json()->all();
        StrapiUsers::validate($body, ['email' => ['string', 'required', 'address'], 'username' => ['string', 'required', 'max:255'], 'password' => ['string', 'required']${roleRule}]);
        if ((bool) (StrapiUsers::advanced()['unique_email'] ?? false) && User::query()->where('email', mb_strtolower((string) $body['email']))->exists()) {
            throw StrapiUsers::application('Email already taken');
        }
        // users-permissions' entity validator: the username attribute is unique.
        if (User::query()->where('username', $body['username'])->exists()) {
            throw StrapiUsers::application('This attribute must be unique');
        }
${assignRole}        $user = StrapiUsers::add([...$body, 'password' => Hash::make((string) $body['password'])]);${secured ? "\n        $user->assignRole($role);" : ""}

        return response()->json(StrapiUsers::wire($user), 201);
    }

    public function update(Request $request, string $id): JsonResponse
    {${allow("user.update")}
        $user = User::query()->find($id) ?? throw new StrapiError(404, 'NotFoundError', 'User not found');
        $body = $request->json()->all();
        $address = CamisAccountAddresses::accepts($body['email'] ?? null, $user->email) ? ['string', 'nonEmpty'] : ['string', 'address', 'nonEmpty'];
        StrapiUsers::validate($body, ['email' => $address, 'username' => ['string', 'nonEmpty', 'max:255'], 'password' => ['updatePassword']${secured ? ", 'role' => ['id']" : ""}]);
        if (($user->provider ?? 'local') === 'local' && array_key_exists('password', $body) && in_array($body['password'], [null, ''], true)) {
            throw StrapiError::validation('password.notNull');
        }
        if (array_key_exists('username', $body) && User::query()->where('username', $body['username'])->whereKeyNot($user->getKey())->exists()) {
            throw StrapiUsers::application('Username already taken');
        }
        if (array_key_exists('email', $body)) {
            $body['email'] = mb_strtolower((string) $body['email']);
            if ((bool) (StrapiUsers::advanced()['unique_email'] ?? false) && User::query()->where('email', $body['email'])->whereKeyNot($user->getKey())->exists()) {
                throw StrapiUsers::application('Email already taken');
            }
        }
${updateRole}        $changes = array_intersect_key($body, array_flip(['username', 'email', 'confirmed', 'blocked']));
        if (isset($body['password'])) {
            $changes['password'] = Hash::make((string) $body['password']);
        }
        StrapiAccountCredentials::writing($request, $user, function () use ($user, $changes${secured ? ", $role" : ""}): void {
            StrapiAccountCredentials::save($user, $changes);${secured ? "\n            if ($role !== false) {\n                $user->syncRoles([$role]);\n            }" : ""}
        });

        return response()->json(StrapiUsers::wire($user));
    }

    public function destroy(Request $request, string $id): JsonResponse|Response
    {${allow("user.delete")}
        $user = User::query()->find($id);
        if ($user === null) {
            return response()->noContent();
        }
        $wire = StrapiUsers::wire($user);
        StrapiAccountCredentials::writing($request, $user, fn () => StrapiAccounts::delete($user));

        return response()->json($wire);
    }

    private function filtered(Request $request): Builder
    {
        $params = $request->query();
        $query = User::query();
        StrapiQuery::filter($query, $params, UserSerializer::FIELDS, $request->user(), null);
        StrapiQuery::order($query, $params['sort'] ?? null, UserSerializer::FIELDS, $request->user());

        return $query;
    }${
      secured
        ? `

    private function allow(Request $request, string $permission): void
    {
        // An API token's request was already checked against its token, which stands in for a role.
        if (StrapiApiTokens::active()) {
            return;
        }
        if (! ${guests ? "PublicRole::allows($request->user(), $permission)" : "$request->user()->can($permission)"}) {
            throw new StrapiError(403, 'ForbiddenError', 'Forbidden');
        }
    }`
        : ""
    }
}
`;
};
