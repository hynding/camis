<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Http\Events\RequestHandled;
use Illuminate\Support\Env;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * What bootstrap/app.php sets up before any provider registers (CamisBootstrap, which camis
 * scaffold's patchBootstrapEarly hands the app): debug only in a development environment, whatever
 * APP_DEBUG says, so a provider that fails to register never answers with Laravel's debug page; and
 * the listener that puts the security headers on every answer. CI copies this into the scaffolded
 * app's tests/Feature (the strapi-api fixture).
 */
class BootstrapSafetyTest extends TestCase
{
    /** @var list<string> */
    private array $env = [];

    protected function tearDown(): void
    {
        parent::tearDown();
        foreach ($this->env as $name) {
            putenv($name);
            unset($_ENV[$name], $_SERVER[$name]);
        }
        Env::enablePutenv();
    }

    /**
     * The app made with these variables set. The .env loader replaces a variable it loaded itself
     * (APP_DEBUG, which the skeleton's .env sets) on every app it makes; a fresh loader takes the
     * value already set, as it does in a request.
     *
     * @param array<string, string> $env
     */
    private function bootWith(array $env): void
    {
        foreach ($env as $name => $value) {
            putenv("{$name}={$value}");
            $_ENV[$name] = $_SERVER[$name] = $value;
            $this->env[] = $name;
        }
        Env::enablePutenv();
        $this->refreshApplication();
    }

    public function test_debug_is_off_outside_a_development_environment_whatever_app_debug_says(): void
    {
        foreach (['production', 'staging', 'Production', 'prod'] as $environment) {
            $this->bootWith(['APP_ENV' => $environment, 'APP_DEBUG' => 'true']);
            self::assertFalse(config('app.debug'), $environment);
        }
    }

    public function test_a_failure_in_production_shows_no_trace_even_with_app_debug_on(): void
    {
        $this->bootWith(['APP_ENV' => 'production', 'APP_DEBUG' => 'true']);
        Route::get('/fails-here', static fn () => throw new \RuntimeException('a secret detail'));

        $answer = $this->getJson('/fails-here')->assertStatus(500);
        self::assertStringNotContainsString('a secret detail', (string) $answer->getContent());
        self::assertStringNotContainsString('trace', (string) $answer->getContent());
    }

    public function test_debug_follows_app_debug_in_a_development_environment(): void
    {
        foreach (['local', 'development', 'testing'] as $environment) {
            $this->bootWith(['APP_ENV' => $environment, 'APP_DEBUG' => 'true']);
            self::assertTrue(config('app.debug'), $environment);
        }
        $this->bootWith(['APP_ENV' => 'local', 'APP_DEBUG' => 'false']);
        self::assertFalse(config('app.debug'));
    }

    // Before any provider registers, a failure while one registers or boots still gets the headers.
    public function test_the_headers_are_listened_for_before_any_provider_registers(): void
    {
        /** @var Application $app */
        $app = require $this->app->basePath('bootstrap/app.php');

        self::assertFalse($app->hasBeenBootstrapped());
        self::assertTrue($app['events']->hasListeners(RequestHandled::class));
    }
}
