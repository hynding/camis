<?php

// @camis:generated — do not edit. Custom routes belong in routes/api-custom.php.

declare(strict_types=1);

use App\Http\Controllers\Api\ArticleApiController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\AuthorApiController;
use App\Http\Controllers\Api\ConnectController;
use App\Http\Controllers\Api\LocaleController;
use App\Http\Controllers\Api\RoleController;
use App\Http\Controllers\Api\SessionController;
use App\Http\Controllers\Api\TagApiController;
use App\Http\Controllers\Api\UploadController;
use App\Http\Controllers\Api\UserController;
use App\Http\Middleware\CamisSignUpCaptcha;
use App\Http\Middleware\StrapiActiveUser;
use App\Http\Middleware\StrapiCredentials;
use App\Http\Middleware\StrapiEncryptCookies;
use App\Http\Middleware\StrapiErrors;
use App\Http\Middleware\StrapiJsonBody;
use App\Http\Middleware\StrapiRestThrottle;
use App\Http\Middleware\StrapiThrottle;
use Illuminate\Cookie\Middleware\AddQueuedCookiesToResponse;
use Illuminate\Session\Middleware\StartSession;
use Illuminate\Support\Facades\Route;

// Laravel's middleware priority sort moves Authenticate and ThrottleRequests ahead of any
// unprioritised route middleware, so applying StrapiErrors to the group below would leave it
// running last — an unauthenticated or throttled request would never reach it, and would return
// Laravel's default error body. Prepending it to the 'api' group makes it the first pipe for
// every route in the group; the resolved list is deduplicated, so it still runs exactly once.
Route::prependMiddlewareToGroup('api', StrapiErrors::class);

// The fleet's health report (camis fleet), not found until FLEET_INSTANCE and FLEET_GROUP are set.
// It sits ahead of every credential check: its bearer is the fleet token, not an API token.
Route::get('/_fleet/health', \App\Http\Controllers\FleetHealth::class);

// Every route that checks a password or a refresh token is throttled so it is not a guessing
// oracle (StrapiRateLimits): a bucket per group of routes, per account for a password change, per
// client address and the name given for a sign-in or recovery mail, per address otherwise. The
// rates are deployment-specific and read per request — see config/camis.php.

Route::middleware([StrapiErrors::class])->group(function (): void {
    Route::get('/_health', fn () => response()->noContent());
    Route::post('/auth/local', [AuthController::class, 'login'])->middleware([StrapiJsonBody::class, StrapiCredentials::class.':guest']);
    Route::post('/auth/local/register', [AuthController::class, 'register'])->middleware([StrapiJsonBody::class, StrapiThrottle::class.':register', StrapiCredentials::class.':guest', CamisSignUpCaptcha::class]);
    Route::post('/auth/forgot-password', [AuthController::class, 'forgotPassword'])->middleware([StrapiJsonBody::class, StrapiCredentials::class.':guest']);
    Route::post('/auth/reset-password', [AuthController::class, 'resetPassword'])->middleware([StrapiJsonBody::class, StrapiThrottle::class.':password-reset', StrapiCredentials::class.':guest']);
    Route::get('/auth/email-confirmation', [AuthController::class, 'emailConfirmation'])->middleware(StrapiCredentials::class.':guest');
    Route::post('/auth/send-email-confirmation', [AuthController::class, 'sendEmailConfirmation'])->middleware([StrapiJsonBody::class, StrapiCredentials::class.':guest']);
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
    Route::middleware([StrapiRestThrottle::class, StrapiCredentials::class.':optional', StrapiActiveUser::class])->group(function (): void {
        Route::get('/users-permissions/roles', [RoleController::class, 'find']);
        Route::post('/users-permissions/roles', [RoleController::class, 'createRole']);
        Route::get('/users-permissions/roles/{role}', [RoleController::class, 'findOne']);
        Route::put('/users-permissions/roles/{role}', [RoleController::class, 'updateRole']);
        Route::delete('/users-permissions/roles/{role}', [RoleController::class, 'deleteRole']);
        Route::get('/users-permissions/permissions', [RoleController::class, 'getPermissions']);
    });

    // Strapi's plugin services, checked against the caller's role: its session is read when sent.
    Route::middleware([StrapiRestThrottle::class, StrapiCredentials::class.':optional', StrapiActiveUser::class])->group(function (): void {
        Route::get('i18n/locales', [LocaleController::class, 'index']);
    });

    Route::middleware([StrapiRestThrottle::class])->group(function (): void {
        Route::get('/users/me', [UserController::class, 'me'])->middleware(['auth:sanctum', StrapiActiveUser::class]);
        Route::delete('/users/me', [UserController::class, 'destroyMe'])->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class, StrapiThrottle::class.':account-deletion']);
        Route::post('/auth/change-password', [AuthController::class, 'changePassword'])->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class, StrapiThrottle::class.':password-change']);
        Route::post('/auth/logout', [SessionController::class, 'logout'])->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class]);
        Route::get('/auth/sessions', [SessionController::class, 'sessions'])->middleware(['auth:sanctum', StrapiActiveUser::class]);
        Route::delete('/auth/sessions/{sessionId}', [SessionController::class, 'revoke'])->middleware(['auth:sanctum', StrapiActiveUser::class]);

        Route::get('/articles', [ArticleApiController::class, 'index']);
        Route::post('/articles', [ArticleApiController::class, 'store']);
        Route::get('/articles/{key}', [ArticleApiController::class, 'show']);
        Route::put('/articles/{key}', [ArticleApiController::class, 'update']);
        Route::delete('/articles/{key}', [ArticleApiController::class, 'destroy']);

        Route::get('/authors', [AuthorApiController::class, 'index']);
        Route::post('/authors', [AuthorApiController::class, 'store']);
        Route::get('/authors/{key}', [AuthorApiController::class, 'show']);
        Route::put('/authors/{key}', [AuthorApiController::class, 'update']);
        Route::delete('/authors/{key}', [AuthorApiController::class, 'destroy']);

        Route::get('/tags', [TagApiController::class, 'index']);
        Route::post('/tags', [TagApiController::class, 'store']);
        Route::get('/tags/{key}', [TagApiController::class, 'show']);
        Route::put('/tags/{key}', [TagApiController::class, 'update']);
        Route::delete('/tags/{key}', [TagApiController::class, 'destroy']);

        Route::post('/upload', [UploadController::class, 'upload']);
        Route::get('/upload/files', [UploadController::class, 'find']);
        Route::get('/upload/files/{id}', [UploadController::class, 'findOne']);
        Route::delete('/upload/files/{id}', [UploadController::class, 'destroy']);
    });

    // Inside the group so hand-written routes inherit the Strapi error envelope.
    require __DIR__.'/api-custom.php';

    // Strapi answers a path it has no route for with its error body, as it answers a missing row.
    // Laravel's fallback is GET only, which would make any other method a 405.
    Route::any('{fallbackPlaceholder}', fn () => abort(404))->where('fallbackPlaceholder', '.*')->fallback();
});
