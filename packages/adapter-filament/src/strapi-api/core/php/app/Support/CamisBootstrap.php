<?php

declare(strict_types=1);

namespace App\Support;

use App\Http\Middleware\CamisSecurityHeaders;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Bootstrap\LoadConfiguration;
use Illuminate\Foundation\Http\Events\RequestHandled;
use Illuminate\Support\Facades\Route;

/**
 * What bootstrap/app.php sets up as it makes the app, before any provider registers (camis
 * scaffold's patchBootstrapEarly hands it the app), so that nothing a provider does, or fails to do,
 * comes first:
 *
 * - Debug is on only in a development environment (DEVELOPMENT_ENVIRONMENTS, named exactly),
 *   whatever APP_DEBUG says: a misspelt or missing APP_ENV runs without it, and a provider that
 *   fails to register never answers with Laravel's debug page, the environment and paths in it.
 * - Every answer gets the security headers (CamisSecurityHeaders::apply): the API's, the admin
 *   panel's pages and redirects, Laravel's own (a missing route, a wrong method, a CORS preflight)
 *   and a failure while the providers register or boot, through Laravel's RequestHandled, which the
 *   HTTP kernel announces for every answer just before it is sent.
 * - An answer PHP sends before Laravel's (a fatal error) has conservative headers sent with PHP's
 *   own header() and no X-Powered-By; Laravel's answer replaces them.
 * - Filament's export and import downloads answer 404: they look their row up in tables a camis app
 *   never makes (it has no export or import), which failed with a 500 for anyone. Their routes are
 *   replaced, under the same names, once the providers have booted and Filament's are in; a cached
 *   route list keeps the replacements.
 * - A failed query is reported without its values (CamisFailedQueries).
 */
final class CamisBootstrap
{
    /** The environments that may run with debug on. */
    public const DEVELOPMENT_ENVIRONMENTS = ['local', 'development', 'testing'];

    /** Filament's download routes, by name, that a camis app answers 404. */
    public const FILAMENT_DOWNLOADS = [
        'filament.exports.download' => '/exports/{export}/download',
        'filament.imports.failed-rows.download' => '/imports/{import}/failed-rows/download',
    ];

    /** What an answer sent before Laravel's carries: none of them can be configured yet. */
    public const BEFORE_THE_APP = [
        'X-Content-Type-Options' => 'nosniff',
        'Referrer-Policy' => 'no-referrer',
        'X-Frame-Options' => 'DENY',
        'Content-Security-Policy' => "default-src 'none'; frame-ancestors 'none'",
    ];

    public static function register(Application $app): void
    {
        self::sendBeforeTheApp();
        if (class_exists(CamisFailedQueries::class)) {
            CamisFailedQueries::register($app);
        }
        $app->afterBootstrapping(LoadConfiguration::class, static function (Application $app): void {
            if (! in_array($app['config']->get('app.env'), self::DEVELOPMENT_ENVIRONMENTS, true)) {
                $app['config']->set('app.debug', false);
            }
        });
        $app['events']->listen(RequestHandled::class, static function (RequestHandled $handled) use ($app): void {
            self::forgetBeforeTheApp();
            if ($app->bound('config')) {
                CamisSecurityHeaders::apply($handled->request, $handled->response);
            }
        });
        $app->booted(static function (Application $app): void {
            if ($app->routesAreCached()) {
                return;
            }
            $prefix = (string) $app['config']->get('filament.system_route_prefix', 'filament');
            foreach (self::FILAMENT_DOWNLOADS as $name => $path) {
                Route::get($prefix.$path, static fn () => abort(404))->name($name);
            }
        });
    }

    public static function sendBeforeTheApp(): void
    {
        if (headers_sent()) {
            return;
        }
        header_remove('X-Powered-By');
        foreach (self::BEFORE_THE_APP as $name => $value) {
            header("{$name}: {$value}");
        }
    }

    /** Laravel's answer sends its own headers, which PHP would send beside the ones sent before. */
    private static function forgetBeforeTheApp(): void
    {
        if (headers_sent()) {
            return;
        }
        foreach (['X-Powered-By', ...array_keys(self::BEFORE_THE_APP)] as $name) {
            header_remove($name);
        }
    }
}
