import { FLEET_HEALTH_ROUTE } from "./fleet-health";
import type { StorageLayout } from "@camis/adapter-kernel";
import {
  isPublicApiAction,
  servesApiAction,
  type ContentType,
  type Endpoint,
  type RouteAction,
  type SignUp,
} from "@camis/ir-schema";
import { ENDPOINTS_CONTROLLER, endpointRoute } from "../../hooks/endpoints";
import {
  ENDPOINT_CORS,
  ENDPOINT_GUARD,
  endpointGuardsCall,
  endpointMiddlewares,
  preflightRoutes,
} from "./endpoint-guards";
import { filamentNames } from "../../names";
import { routePath } from "./names";
import { adminAuthConfigKeys } from "../admin/admin-api";
import { apiTokensConfigKeys } from "../admin/api-tokens";
import { transferTokensConfigKeys } from "../admin/transfer-tokens";
import { webhooksConfigKeys } from "./webhooks";
import { usersPermissionsConfigKeys } from "../users-permissions/users-permissions";
import { emailConfigKeys } from "../email/email";
import { captchaConfigKeys } from "./sign-up-captcha";
import { signUpConfigKeys } from "../users-permissions/sign-up";
import { mcpConfigKeys } from "./mcp";

/** Default requests per minute allowed on the unauthenticated credential endpoints. */
const AUTH_THROTTLE_PER_MINUTE = 10;

/**
 * Laravel's unnamed `throttle:N,1` keys on the client IP alone, so one hard-coded rate is
 * wrong for every deployment at once — too loose behind a per-user address, low enough to
 * lock out a shared NAT or an acceptance suite that registers an account per test. The rate
 * is an operational knob, so it lives in config (env-overridable, and read through `config()`
 * so `config:cache` keeps working). It is floored at 1: `(int)` turns an empty or non-numeric
 * env value into 0, and `throttle:0,1` means "reject everything", not "no limit".
 *
 * On the Strapi storage layout, two more keys are appended: `jwt_secret`, the HS256 secret
 * shared with the Strapi instance so a session minted by either app is accepted by both (read
 * by `App\Http\Middleware\StrapiJwtGuard` and the Strapi-storage `AuthController::session()`),
 * and `email_confirmation`, mirroring Strapi's own users-permissions advanced setting.
 */
export const emitApiConfig = (
  layout: StorageLayout = "laravel",
  alwaysPopulateComponents = false,
  locales = false,
  upload = false,
  usersPermissions = false,
  apiTokens = false,
  webhooks = false,
  graphql = false,
  signUp?: SignUp,
): string => {
  // Strapi's graphql plugin config: a list's page size when a query names none, and the largest
  // one allowed (-1 = no cap), as a new Strapi project ships them.
  const graphqlKeys = graphql
    ? `

    'graphql' => [
        'default_limit' => (int) env('CAMIS_GRAPHQL_DEFAULT_LIMIT', 10),
        'max_limit' => (int) env('CAMIS_GRAPHQL_MAX_LIMIT', -1),
    ],`
    : "";
  // Where the media library keeps its files: unset, public/uploads, served at /uploads as Strapi's
  // local provider serves it; else a Laravel disk name (s3, …). The limit is Strapi's default.
  // `disks` defines the disks a Strapi provider maps onto that Laravel does not ship, each used
  // only while config/filesystems.php has no disk of the same name.
  const uploadKeys = upload
    ? `

    'upload' => [
        'disk' => env('CAMIS_UPLOAD_DISK'),
        'provider' => env('CAMIS_UPLOAD_PROVIDER'),
        'size_limit' => (int) env('CAMIS_UPLOAD_SIZE_LIMIT', 209715200),
        // Strapi's upload.security: comma-separated MIME types or patterns (image/*). Unset lets
        // every type through; an empty allow list refuses every upload, as Strapi's does.
        'allowed_types' => ($allowed = env('CAMIS_UPLOAD_ALLOWED_TYPES')) === null ? null : array_values(array_filter(array_map('trim', explode(',', (string) $allowed)), 'strlen')),
        'denied_types' => ($denied = env('CAMIS_UPLOAD_DENIED_TYPES')) === null ? null : array_values(array_filter(array_map('trim', explode(',', (string) $denied)), 'strlen')),
        'disks' => [
            // cloudinary-labs/cloudinary-laravel's driver, for Strapi's cloudinary provider.
            'cloudinary' => [
                'driver' => 'cloudinary',
                'key' => env('CLOUDINARY_KEY'),
                'secret' => env('CLOUDINARY_SECRET'),
                'cloud' => env('CLOUDINARY_CLOUD_NAME'),
                'url' => env('CLOUDINARY_URL'),
                'secure' => (bool) env('CLOUDINARY_SECURE', true),
                'prefix' => env('CLOUDINARY_PREFIX'),
            ],
        ],
    ],`
    : "";
  // The locale the locales table starts with, which reads and writes use when a request names none.
  const i18nKeys = locales
    ? `

    'i18n' => [
        'default_locale' => env('CAMIS_DEFAULT_LOCALE', 'en'),
        'default_locale_name' => env('CAMIS_DEFAULT_LOCALE_NAME', 'English (en)'),
    ],`
    : "";
  const strapiKeys =
    layout === "strapi"
      ? `

    // Shared with Strapi: the HS256 secret both apps sign and verify JWTs with.
    'jwt_secret' => (string) env('JWT_SECRET', ''),

    // Mirrors Strapi's own users-permissions "Enable email confirmation" advanced setting.
    'email_confirmation' => (bool) env('CAMIS_EMAIL_CONFIRMATION', false),`
      : `

    // Strapi's api.rest config, as a new Strapi project ships it: the page size when a request
    // names none, the largest one allowed (0 = no cap), and whether lists count their total.
    'rest' => [
        'default_limit' => env('CAMIS_REST_DEFAULT_LIMIT', 25),
        'max_limit' => env('CAMIS_REST_MAX_LIMIT', 100),
        'with_count' => (bool) env('CAMIS_REST_WITH_COUNT', true),
        // Strapi 5 sends components only when populate names them; true keeps sending them
        // always, as camis did before, for clients written against that.
        'always_populate_components' => (bool) env('CAMIS_REST_ALWAYS_POPULATE_COMPONENTS', ${alwaysPopulateComponents}),
        // Requests per minute each client address may make to the content API (StrapiRestThrottle);
        // 0, the default, counts none, as Strapi does.
        'throttle_per_minute' => max(0, (int) env('CAMIS_REST_THROTTLE_PER_MINUTE', 0)),
        // The same per API token, whose requests the address's bucket does not count; 0, the
        // default, leaves a token's requests uncounted.
        'token_throttle_per_minute' => max(0, (int) env('CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE', 0)),
    ],

    // Strapi's api.documents.strictRelations, on as a new Strapi project ships it: a write must
    // keep a required relation or file. false skips that check, as Strapi did before.
    'documents' => [
        'strict_relations' => (bool) env('CAMIS_STRICT_RELATIONS', true),
    ],`;

  return `<?php

// @camis:generated — do not edit.

declare(strict_types=1);

return [
    // Requests per minute allowed on each group of credential routes (sign-in, registration,
    // password recovery, ...), each group in a bucket of its own per client address, or per
    // account for a password change.
    'auth_throttle_per_minute' => max(1, (int) env('CAMIS_AUTH_THROTTLE_PER_MINUTE', ${AUTH_THROTTLE_PER_MINUTE})),

    // Sign-ins an hour to one name, from whatever address, and requests an hour that check one
    // account's password (a change of it, the account's deletion); 0, the default, counts none.
    'sign_in_per_account_per_hour' => max(0, (int) env('CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR', 0)),
    'password_per_account_per_hour' => max(0, (int) env('CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR', 0)),${captchaConfigKeys()}${signUpConfigKeys(signUp)}${strapiKeys}${i18nKeys}${uploadKeys}${usersPermissions ? usersPermissionsConfigKeys() + emailConfigKeys() : ""}${apiTokens ? apiTokensConfigKeys() + transferTokensConfigKeys() + adminAuthConfigKeys() + mcpConfigKeys() : ""}${webhooks ? webhooksConfigKeys() : ""}${graphqlKeys}
];
`;
};

/**
 * The guard on the authenticated route group. `auth:sanctum` is the Laravel-layout default; the
 * Strapi storage layout authenticates the JWT Strapi itself issued, so it swaps in the generated
 * `StrapiJwtGuard` middleware instead of a Laravel guard name.
 */
export type RouteGuard = "auth:sanctum" | "strapi-jwt";

export const emitStrapiRoutes = (
  cts: ContentType[],
  secured: boolean,
  guard: RouteGuard = "auth:sanctum",
  locales = false,
  upload = false,
  usersPermissions = false,
  guests = false,
  /** Content types whose routes run the IR's route policies and middlewares. */
  hooked: ReadonlySet<string> = new Set(),
  /** Types' public actions are routed apart, outside every credential check (`publicActionsPlan`). */
  open = false,
  /** The IR endpoints the app routes, each ahead of its type's own routes. */
  endpoints: Endpoint[] = [],
): string => {
  const jwt = secured && guard === "strapi-jwt";
  const tokens = usersPermissions && secured;
  const sorted = [...cts].sort((a, b) => routePath(a).localeCompare(routePath(b)));
  const isOpen = (ct: ContentType, action: RouteAction): boolean =>
    secured && open && isPublicApiAction(ct, action);
  // Each type's routes that `keep` keeps, a block per type.
  const routesOf = (keep: (ct: ContentType, action: RouteAction) => boolean): string =>
    sorted
      .map((ct) => {
        const p = routePath(ct);
        const c = `${filamentNames(ct).model}ApiController::class`;
        const h = hooked.has(ct.name) ? "->middleware(CamisRouteHooks::class)" : "";
        const routes: [RouteAction, string][] =
          ct.kind === "single"
            ? [
                ["read", `Route::get('/${p}', [${c}, 'single'])`],
                ["update", `Route::put('/${p}', [${c}, 'putSingle'])`],
                ["delete", `Route::delete('/${p}', [${c}, 'destroySingle'])`],
              ]
            : [
                ["list", `Route::get('/${p}', [${c}, 'index'])`],
                ["create", `Route::post('/${p}', [${c}, 'store'])`],
                ["read", `Route::get('/${p}/{key}', [${c}, 'show'])`],
                ["update", `Route::put('/${p}/{key}', [${c}, 'update'])`],
                ["delete", `Route::delete('/${p}/{key}', [${c}, 'destroy'])`],
              ];
        return routes
          .filter(([action]) => servesApiAction(ct, action) && keep(ct, action))
          .map(([, route]) => `        ${route}${h};`)
          .join("\n");
      })
      .filter((block) => block !== "")
      .join("\n\n");
  // A public endpoint is open as a public action is; ahead of the type's routes, so a fixed path
  // is not taken for an entry's key.
  // An endpoint that answers browsers itself routes its preflight too, as StrapiEndpointCors answers it.
  const endpointRoutes = (keep: (e: Endpoint) => boolean): string => {
    const kept = endpoints.filter(keep);
    const preflights = preflightRoutes(kept);
    return kept
      .flatMap((e) => [
        `        ${endpointRoute(e)}${endpointGuardsCall(e)};`,
        ...(preflights.has(e) ? [`        ${preflights.get(e)!};`] : []),
      ])
      .join("\n");
  };
  const guardMiddlewares = new Set(endpoints.flatMap(endpointMiddlewares));
  const joined = (...blocks: string[]): string => blocks.filter((b) => b !== "").join("\n\n");
  const isOpenEndpoint = (e: Endpoint): boolean => secured && open && e.public === true;
  const resources = joined(
    endpointRoutes((e) => !isOpenEndpoint(e)),
    routesOf((ct, action) => !isOpen(ct, action)),
  );
  const opened = joined(endpointRoutes(isOpenEndpoint), routesOf(isOpen));
  const uses = [
    "App\\Http\\Controllers\\Api\\AuthController",
    ...(locales ? ["App\\Http\\Controllers\\Api\\LocaleController"] : []),
    ...(upload ? ["App\\Http\\Controllers\\Api\\UploadController"] : []),
    ...(usersPermissions
      ? [
          "App\\Http\\Controllers\\Api\\ConnectController",
          "App\\Http\\Controllers\\Api\\RoleController",
          "App\\Http\\Controllers\\Api\\SessionController",
          "App\\Http\\Controllers\\Api\\UserController",
          "App\\Http\\Middleware\\StrapiActiveUser",
          "App\\Http\\Middleware\\StrapiCredentials",
          "App\\Http\\Middleware\\StrapiEncryptCookies",
          "App\\Http\\Middleware\\StrapiRestThrottle",
          "App\\Http\\Middleware\\StrapiThrottle",
        ]
      : []),
    ...(tokens
      ? ["App\\Http\\Controllers\\Api\\EmailController", "App\\Http\\Middleware\\StrapiApiToken"]
      : []),
    ...sorted.map((ct) => `App\\Http\\Controllers\\Api\\${filamentNames(ct).model}ApiController`),
    ...(endpoints.length > 0 ? [`App\\Http\\Controllers\\Api\\${ENDPOINTS_CONTROLLER}`] : []),
    ...[ENDPOINT_CORS, ENDPOINT_GUARD]
      .filter((m) => guardMiddlewares.has(m))
      .map((m) => `App\\Http\\Middleware\\${m}`),
    "App\\Http\\Middleware\\CamisSignUpCaptcha",
    "App\\Http\\Middleware\\StrapiErrors",
    "App\\Http\\Middleware\\StrapiJsonBody",
    ...(hooked.size > 0 ? ["App\\Http\\Middleware\\CamisRouteHooks"] : []),
    ...(usersPermissions
      ? [
          "Illuminate\\Cookie\\Middleware\\AddQueuedCookiesToResponse",
          "Illuminate\\Session\\Middleware\\StartSession",
        ]
      : []),
    ...(jwt ? ["App\\Http\\Middleware\\StrapiJwtGuard"] : []),
    ...(opened !== "" ? ["App\\Http\\Middleware\\StrapiPublicRoute"] : []),
    "Illuminate\\Support\\Facades\\Route",
  ]
    .sort()
    .map((u) => `use ${u};`)
    .join("\n");
  const uploads = upload
    ? `

        Route::post('/upload', [UploadController::class, 'upload']);
        Route::get('/upload/files', [UploadController::class, 'find']);
        Route::get('/upload/files/{id}', [UploadController::class, 'findOne']);
        Route::delete('/upload/files/{id}', [UploadController::class, 'destroy']);`
    : "";
  // The content API's throttle (StrapiRestThrottle), ahead of the credentials so refusals count;
  // the credential routes are left to their own.
  const restThrottle = usersPermissions ? ["StrapiRestThrottle::class"] : [];
  const rest = restThrottle.map((m) => `${m}, `).join("");
  const sanctum = tokens
    ? `Route::middleware([${rest}StrapiCredentials::class.':required', StrapiActiveUser::class])`
    : usersPermissions
      ? "Route::middleware(['auth:sanctum', StrapiActiveUser::class])"
      : "Route::middleware('auth:sanctum')";
  const group = !secured
    ? `Route::middleware([${restThrottle.join("")}])`
    : jwt
      ? "Route::middleware(StrapiJwtGuard::class)"
      : sanctum;
  // A session's own routes need one even where nothing else is guarded.
  const own = secured ? "" : "->middleware(['auth:sanctum', StrapiActiveUser::class])";
  // A write's body is taken only as JSON (StrapiJsonBody), so a page of another site cannot post
  // one without the preflight CORS answers.
  const ownWrite = secured
    ? "->middleware([StrapiJsonBody::class])"
    : "->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class])";
  // A password change checks the current password, so it is throttled as Strapi does, after the
  // session that names the account it is counted by.
  const ownThrottled = secured
    ? "->middleware([StrapiJsonBody::class, StrapiThrottle::class.':password-change'])"
    : "->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class, StrapiThrottle::class.':password-change'])";
  // Deleting the session's own account checks its current password too, so it has a bucket of its
  // own, counted per account like a password change.
  const ownDeletion = secured
    ? "->middleware([StrapiJsonBody::class, StrapiThrottle::class.':account-deletion'])"
    : "->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class, StrapiThrottle::class.':account-deletion'])";
  // Strapi grants these to its public role alone, so a session is refused on them.
  const guestOnly = usersPermissions ? ", StrapiCredentials::class.':guest'" : "";
  // Each group of credential routes has a bucket of its own, so one cannot use up another.
  const throttled = (group: string, last = ""): string =>
    usersPermissions
      ? `[StrapiJsonBody::class, StrapiThrottle::class.':${group}'${guestOnly}${last}]`
      : `[StrapiJsonBody::class, $authThrottle.',${group}'${last}]`;
  // A sign-in or recovery mail counts per address and the name it gives, so its controller takes
  // the turn with the name it then looks up (StrapiRateLimits::refuseNamed); the route only
  // refuses a session.
  const named = (group: string): string =>
    usersPermissions
      ? "[StrapiJsonBody::class, StrapiCredentials::class.':guest']"
      : throttled(group);
  const accountRoutes = usersPermissions
    ? `
    Route::post('/auth/forgot-password', [AuthController::class, 'forgotPassword'])->middleware(${named("recovery")});
    Route::post('/auth/reset-password', [AuthController::class, 'resetPassword'])->middleware(${throttled("password-reset")});
    Route::get('/auth/email-confirmation', [AuthController::class, 'emailConfirmation'])->middleware(StrapiCredentials::class.':guest');
    Route::post('/auth/send-email-confirmation', [AuthController::class, 'sendEmailConfirmation'])->middleware(${named("confirmation")});
    // Throttled in the controller, which counts the refreshes that fail alone.
    Route::post('/auth/refresh', [SessionController::class, 'refresh'])->middleware([StrapiJsonBody::class, StrapiCredentials::class.':guest']);

    // A provider's round trip is the browser's: its state and tokens are kept in a session.
    Route::middleware([StrapiEncryptCookies::class, AddQueuedCookiesToResponse::class, StartSession::class, StrapiCredentials::class.':guest'])->group(function (): void {
        Route::get('/connect/{provider}', [ConnectController::class, 'connect'])->middleware(StrapiThrottle::class.':provider');
        Route::get('/connect/{provider}/callback', [ConnectController::class, 'callback'])->middleware(StrapiThrottle::class.':provider');
        // Provider local is the password login, as in Strapi, which takes its own turn of sign-in;
        // another provider's takes one of the provider routes' bucket.
        Route::get('/auth/{provider}/callback', [ConnectController::class, 'signIn']);
        // A provider's first sign-in that the sign-up screen waits on (accounts.signUp); 404 without one.
        Route::post('/auth/{provider}/sign-up', [ConnectController::class, 'signUp'])->middleware(StrapiJsonBody::class);
    });

    // Roles live in the IR, so no grant opens these: an API token that holds the action reads them.
    Route::middleware([${rest}StrapiCredentials::class.':optional', StrapiActiveUser::class])->group(function (): void {
        Route::get('/users-permissions/roles', [RoleController::class, 'find']);
        Route::post('/users-permissions/roles', [RoleController::class, 'createRole']);
        Route::get('/users-permissions/roles/{role}', [RoleController::class, 'findOne']);
        Route::put('/users-permissions/roles/{role}', [RoleController::class, 'updateRole']);
        Route::delete('/users-permissions/roles/{role}', [RoleController::class, 'deleteRole']);
        Route::get('/users-permissions/permissions', [RoleController::class, 'getPermissions']);
    });`
    : "";
  // Plugin services (StrapiServices): a token holding the action, or a role holding the service.
  const services = [
    ...(locales ? ["Route::get('i18n/locales', [LocaleController::class, 'index']);"] : []),
    ...(tokens ? ["Route::post('/email', [EmailController::class, 'send']);"] : []),
  ];
  const serviceRoutes =
    services.length === 0
      ? ""
      : usersPermissions
        ? `

    // Strapi's plugin services, checked against the caller's role: its session is read when sent.
    Route::middleware([${rest}StrapiCredentials::class.':optional', StrapiActiveUser::class])->group(function (): void {
${services.map((r) => `        ${r}`).join("\n")}
    });`
        : `

${services.map((r) => `    ${r}`).join("\n")}`;
  // Without roles nothing would guard who lists or makes accounts, so the routes are left out.
  const userRoutes = `
        Route::get('/users/count', [UserController::class, 'count']);
        Route::get('/users', [UserController::class, 'find']);
        Route::post('/users', [UserController::class, 'create']);
        Route::get('/users/{id}', [UserController::class, 'findOne']);
        Route::put('/users/{id}', [UserController::class, 'update']);
        Route::delete('/users/{id}', [UserController::class, 'destroy']);`;
  const ownRoutes = `Route::get('/users/me', [UserController::class, 'me'])${own};
        Route::delete('/users/me', [UserController::class, 'destroyMe'])${ownDeletion};
        Route::post('/auth/change-password', [AuthController::class, 'changePassword'])${ownThrottled};
        Route::post('/auth/logout', [SessionController::class, 'logout'])${ownWrite};
        Route::get('/auth/sessions', [SessionController::class, 'sessions'])${own};
        Route::delete('/auth/sessions/{sessionId}', [SessionController::class, 'revoke'])${own};`;
  const sessionRoutes = usersPermissions
    ? `${ownRoutes}${secured && !guests ? userRoutes : ""}`
    : "Route::get('/users/me', [AuthController::class, 'me']);";
  // With a public role, content is served without a session; a session's own routes still need one.
  const sessionGroup = "->group(function (): void {";
  const groups = guests
    ? `${sanctum}${sessionGroup}
        ${ownRoutes}
    });

    Route::middleware([${rest}StrapiCredentials::class.':optional', StrapiActiveUser::class])->group(function (): void {${userRoutes.slice(1)}

${resources}${uploads}
    });`
    : `${group}${sessionGroup}
        ${sessionRoutes}

${resources}${uploads}
    });`;
  return `<?php

// @camis:generated — do not edit. Custom routes belong in routes/api-custom.php.

declare(strict_types=1);

${uses}

// Laravel's middleware priority sort moves Authenticate and ThrottleRequests ahead of any
// unprioritised route middleware, so applying StrapiErrors to the group below would leave it
// running last — an unauthenticated or throttled request would never reach it, and would return
// Laravel's default error body. Prepending it to the 'api' group makes it the first pipe for
// every route in the group; the resolved list is deduplicated, so it still runs exactly once.
Route::prependMiddlewareToGroup('api', StrapiErrors::class);

${FLEET_HEALTH_ROUTE}

${
  usersPermissions
    ? `// Every route that checks a password or a refresh token is throttled so it is not a guessing
// oracle (StrapiRateLimits): a bucket per group of routes, per account for a password change, per
// client address and the name given for a sign-in or recovery mail, per address otherwise. The
// rates are deployment-specific and read per request — see config/camis.php.

`
    : `// The credential routes are throttled so they are not a guessing oracle, each in a bucket of
// its own per client address. The rate is deployment-specific — see config/camis.php.
$authThrottle = 'throttle:'.(int) config('camis.auth_throttle_per_minute', ${AUTH_THROTTLE_PER_MINUTE}).',1';

`
}${
    tokens
      ? `// Strapi tries an API token before a session, on every content API route: StrapiApiToken checks
// the token against the route's action, ahead of each route's own credentials.
`
      : ""
  }Route::middleware([StrapiErrors::class${tokens ? ", StrapiApiToken::class" : ""}])->group(function ()${usersPermissions ? "" : " use ($authThrottle)"}: void {
    Route::get('/_health', fn () => response()->noContent());
    Route::post('/auth/local', [AuthController::class, 'login'])->middleware(${named("sign-in")});
    Route::post('/auth/local/register', [AuthController::class, 'register'])->middleware(${throttled("register", ", CamisSignUpCaptcha::class")});${accountRoutes}${serviceRoutes}${
      opened === ""
        ? ""
        : `

    // Strapi's route auth: false: no credential is read and no grant asked (StrapiPublicRoute).
    Route::middleware(${restThrottle.length === 0 ? "StrapiPublicRoute::class" : `[StrapiPublicRoute::class, ${restThrottle.join("")}]`})->group(function (): void {
${opened}
    });`
    }

    ${groups}

    // Inside the group so hand-written routes inherit the Strapi error envelope.
    require __DIR__.'/api-custom.php';

    // Strapi answers a path it has no route for with its error body, as it answers a missing row.
    // Laravel's fallback is GET only, which would make any other method a 405.
    Route::any('{fallbackPlaceholder}', fn () => abort(404))->where('fallbackPlaceholder', '.*')->fallback();
});
`;
};
