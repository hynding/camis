<?php

declare(strict_types=1);

namespace App\Providers;

use App\Auth\CamisAdminUserProvider;
use Illuminate\Auth\AuthManager;
use Illuminate\Support\ServiceProvider;

/**
 * Puts the admin guard's accounts behind CamisAdminUserProvider. config/auth.php keeps Laravel's
 * eloquent driver, so an app that does not register this provider (one scaffolded before it, until
 * bootstrap/providers.php lists it) still signs its admins in as before. It also ends an account's
 * sessions with any save that changes its credentials (StrapiAccountCredentials::watch), and runs
 * the project's hooks on its accounts.
 */
final class CamisAuthServiceProvider extends ServiceProvider
{
    /** Defined as the auth manager resolves, not at boot: an earlier provider may resolve the guard while it boots. */
    public function register(): void
    {
        // CamisBootstrap does so earlier, in an app that has it.
        if (! class_exists(\App\Support\CamisBootstrap::class)) {
            \App\Support\CamisFailedQueries::register($this->app);
        }
        config(['auth.providers.admin_users.driver' => 'camis-admin']);
        $this->callAfterResolving('auth', function (AuthManager $auth): void {
            $auth->provider('camis-admin', fn ($app, array $config): CamisAdminUserProvider => new CamisAdminUserProvider($app['hash'], $config['model']));
        });
    }

    /**
     * Reads the POST bodies PHP leaves unread under public/.user.ini (CamisRequestBody), first on
     * every request; registered here rather than in bootstrap/app.php so an app scaffolded before
     * it gets it too. An app generated without it boots as before.
     */
    public function boot(): void
    {
        // A project whose auth is not Strapi's has no such accounts.
        if (class_exists(\App\Support\StrapiAccountCredentials::class)) {
            \App\Support\StrapiAccountCredentials::watch();
        }
        // The project's hooks on its accounts, if any: the User model is the app's own.
        $observer = 'App\\Observers\\CamisUserObserver';
        if (class_exists($observer)) {
            \App\Models\User::observe($observer);
        }
        if (! class_exists(\App\Http\Middleware\CamisRequestBody::class)) {
            return;
        }
        /** @var \Illuminate\Foundation\Http\Kernel $kernel */
        $kernel = $this->app->make(\Illuminate\Contracts\Http\Kernel::class);
        $kernel->prependMiddleware(\App\Http\Middleware\CamisRequestBody::class);
    }
}
