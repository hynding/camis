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
 * APP_DEBUG says, so a provider that fails to register never answers with Laravel's debug page;
 * the listener that puts the security headers on every answer; and Filament's export and import
 * downloads, whose tables a camis app has none of, answering 404. CI copies this into the scaffolded
 * app's tests/Feature (the strapi-api fixture).
 */
class BootstrapSafetyTest extends TestCase
{
    /** @var array<string, array{0: string|false, 1: mixed, 2: mixed}> each variable's value before the test */
    private array $env = [];

    // phpunit.xml's APP_ENV is put back, so that the tests after these run in it too.
    protected function tearDown(): void
    {
        parent::tearDown();
        foreach ($this->env as $name => [$process, $env, $server]) {
            putenv($process === false ? $name : "{$name}={$process}");
            foreach ([[&$_ENV, $env], [&$_SERVER, $server]] as [&$superglobal, $value]) {
                if ($value === null) {
                    unset($superglobal[$name]);
                } else {
                    $superglobal[$name] = $value;
                }
            }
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
            $this->env[$name] ??= [getenv($name), $_ENV[$name] ?? null, $_SERVER[$name] ?? null];
            putenv("{$name}={$value}");
            $_ENV[$name] = $_SERVER[$name] = $value;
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

    // Filament's export and import downloads look their row up in tables a camis app never makes,
    // which answered 500 to anyone; the app has no export or import, so each is not found.
    public function test_filament_s_export_and_import_downloads_are_not_found_rather_than_failing(): void
    {
        foreach (['/filament/exports/1/download?format=csv', '/filament/imports/1/failed-rows/download'] as $path) {
            $this->get($path)->assertNotFound()->assertHeader('X-Content-Type-Options', 'nosniff');
        }
        self::assertSame(url('/filament/exports/7/download'), route('filament.exports.download', ['export' => 7]));
        self::assertSame(url('/filament/imports/7/failed-rows/download'), route('filament.imports.failed-rows.download', ['import' => 7]));
    }

    // Before any provider registers, a failure while one registers or boots still gets the headers.
    public function test_the_headers_are_listened_for_before_any_provider_registers(): void
    {
        /** @var Application $app */
        $app = require $this->app->basePath('bootstrap/app.php');

        self::assertFalse($app->hasBeenBootstrapped());
        self::assertTrue($app['events']->hasListeners(RequestHandled::class));
    }

    // X-Powered-By names PHP's version: an answer never carries it, even one whose code set it.
    public function test_no_answer_carries_x_powered_by_even_one_that_set_it(): void
    {
        Route::get('/powered', static fn () => response('x')->header('X-Powered-By', 'PHP/8.3'));

        $this->get('/powered')->assertOk()->assertHeaderMissing('X-Powered-By');
    }

    /**
     * The app served as a host serves it, through PHP's own server, where the headers sent before
     * the app are real: each security header reaches the client once (the app's value, not the one
     * sent before it as well), and PHP's X-Powered-By not at all.
     */
    public function test_a_served_answer_carries_each_security_header_once_and_no_x_powered_by(): void
    {
        $port = (int) getenv('CAMIS_PHP_SERVE_PORT');
        if ($port === 0) {
            // A port no other process holds, unless CAMIS_PHP_SERVE_PORT names one.
            $socket = stream_socket_server('tcp://127.0.0.1:0');
            self::assertNotFalse($socket);
            $port = (int) substr((string) strrchr((string) stream_socket_get_name($socket, false), ':'), 1);
            fclose($socket);
        }
        $server = proc_open(
            [PHP_BINARY, '-d', 'expose_php=On', '-S', "127.0.0.1:{$port}", '-t', public_path(), public_path('index.php')],
            [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']],
            $pipes,
            base_path(),
        );
        self::assertIsResource($server);
        try {
            $headers = null;
            for ($attempt = 0; $attempt < 50 && $headers === null; $attempt++) {
                usleep(100000);
                $headers = self::headersOf("http://127.0.0.1:{$port}/admin/login");
            }
            self::assertNotNull($headers, 'the app was not served');
            self::assertSame(200, (int) explode(' ', $headers[0])[1]);
            foreach (['Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy'] as $name) {
                $sent = array_values(array_filter($headers, static fn (string $line): bool => stripos($line, "{$name}:") === 0));
                self::assertCount(1, $sent, "{$name}: ".implode(' | ', $sent));
            }
            $policy = array_values(array_filter($headers, static fn (string $line): bool => stripos($line, 'Content-Security-Policy:') === 0));
            self::assertStringContainsString("form-action 'self'", $policy[0]);
            self::assertSame([], array_filter($headers, static fn (string $line): bool => stripos($line, 'X-Powered-By:') === 0));
        } finally {
            proc_terminate($server);
            proc_close($server);
        }
    }

    /** @return list<string>|null the answer's status line and headers, or null when nothing answers */
    private static function headersOf(string $url): ?array
    {
        $context = stream_context_create(['http' => ['ignore_errors' => true, 'follow_location' => 0, 'timeout' => 5]]);
        $body = @file_get_contents($url, false, $context);

        return $body === false ? null : $http_response_header;
    }
}
