<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\StrapiApiToken;
use App\Support\StrapiApiTokens;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Route;
use Illuminate\Testing\TestResponse;
use Symfony\Component\Console\Output\ConsoleOutputInterface;
use Symfony\Component\Console\Output\ConsoleSectionOutput;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Output\StreamOutput;
use Tests\TestCase;

/**
 * What a production deployment turns on (DEPLOY.md's Production settings): the security headers on
 * API answers and not the JSON policy on the admin panel's pages, CAMIS_FORCE_HTTPS, the content
 * API's throttle and camis:token. The settings are read per request, so the test sets them in
 * config. CI copies this into the scaffolded app's tests/Feature; bootstrap/app.php must carry
 * camis scaffold's patchBootstrapHttpSecurity lines.
 */
class ProductionSettingsTest extends TestCase
{
    use RefreshDatabase;

    private const JSON_POLICY = "default-src 'none'; frame-ancestors 'none'";

    private const PAGE_POLICY = "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
    }

    /** A request as a fresh client makes it, with no session or token of an earlier one. */
    private function fresh(): static
    {
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();

        return $this;
    }

    public function test_an_api_answer_carries_the_security_headers_and_the_json_policy(): void
    {
        $response = $this->getJson('/api/books')->assertOk();
        $response->assertHeader('X-Content-Type-Options', 'nosniff')
            ->assertHeader('Referrer-Policy', 'no-referrer')
            ->assertHeader('X-Frame-Options', 'DENY')
            ->assertHeader('Content-Security-Policy', self::JSON_POLICY);
        $this->assertStringContainsString('camera=()', (string) $response->headers->get('Permissions-Policy'));
        // Off by default.
        $response->assertHeaderMissing('Strict-Transport-Security');

        // An error in Strapi's envelope, and a path the API has no route for, get them too.
        $this->getJson('/api/notes')->assertForbidden()->assertHeader('Content-Security-Policy', self::JSON_POLICY);
        $this->getJson('/api/no-such-type')->assertNotFound()->assertHeader('X-Frame-Options', 'DENY');
        // So does Strapi's admin API.
        $this->getJson('/admin/init')->assertOk()->assertHeader('Content-Security-Policy', self::JSON_POLICY);
    }

    // The page policy leaves scripts and styles alone: Filament and Livewire run inline scripts.
    public function test_the_admin_panel_pages_keep_their_scripts_under_the_page_policy(): void
    {
        $page = $this->get('/admin/login')->assertOk();
        $this->assertStringContainsString('text/html', (string) $page->headers->get('Content-Type'));
        $page->assertHeader('Content-Security-Policy', self::PAGE_POLICY)
            ->assertHeader('X-Content-Type-Options', 'nosniff')
            ->assertHeader('X-Frame-Options', 'DENY')
            ->assertHeader('Referrer-Policy', 'no-referrer');
        $this->assertStringNotContainsString('script-src', self::PAGE_POLICY);
        $this->assertStringNotContainsString('default-src', self::PAGE_POLICY);
    }

    // Laravel's own answers (a missing page, a wrong method, a CORS preflight, the health check),
    // the admin panel's redirect and a failure all carry them, outside the api group as within it.
    public function test_every_answer_carries_the_security_headers(): void
    {
        Route::get('/fails-here', fn () => throw new \RuntimeException('broken'));
        config(['camis-http.hsts.max_age' => 31536000]);
        $answers = [
            $this->get('/no-such-page')->assertNotFound(),
            $this->post('/up')->assertStatus(405),
            $this->call('OPTIONS', '/api/books', server: ['HTTP_ORIGIN' => 'https://app.example.test', 'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'GET']),
            $this->get('/up')->assertOk(),
            $this->get('/admin')->assertRedirect(),
            $this->get('/fails-here')->assertStatus(500),
        ];
        foreach ($answers as $answer) {
            $answer->assertHeader('X-Content-Type-Options', 'nosniff')
                ->assertHeader('X-Frame-Options', 'DENY')
                ->assertHeader('Referrer-Policy', 'no-referrer')
                ->assertHeader('Strict-Transport-Security', 'max-age=31536000')
                ->assertHeaderMissing('X-Powered-By');
        }
        $this->get('/no-such-page')->assertHeader('Content-Security-Policy', self::PAGE_POLICY);
    }

    /** Within the api group the policy follows the answer's type: HTML gets the page policy, any JSON type the JSON one. */
    public function test_an_api_route_answering_html_gets_the_headers_but_not_the_json_policy(): void
    {
        Route::middleware('api')->get('/api/html-page', fn () => response('<p>x</p>')->header('Content-Type', 'text/html'));
        Route::middleware('api')->get('/api/json-api-page', fn () => response('{"data":[]}')->header('Content-Type', 'application/vnd.api+json'));

        $this->get('/api/html-page')->assertOk()
            ->assertHeader('Content-Security-Policy', self::PAGE_POLICY)
            ->assertHeader('X-Content-Type-Options', 'nosniff');
        $this->get('/api/json-api-page')->assertOk()
            ->assertHeader('Content-Security-Policy', self::JSON_POLICY);
    }

    // A browser ignores it over plain http (RFC 6797 section 8.1), and an app behind a proxy that
    // ends TLS sees plain http: it is sent whatever the scheme, once its max age is set.
    public function test_hsts_is_sent_once_its_max_age_is_set(): void
    {
        $this->get('https://localhost/api/books')->assertOk()->assertHeaderMissing('Strict-Transport-Security');
        $this->get('http://localhost/api/books')->assertOk()->assertHeaderMissing('Strict-Transport-Security');
        config(['camis-http.hsts.max_age' => 31536000]);
        $this->get('https://localhost/api/books')->assertHeader('Strict-Transport-Security', 'max-age=31536000');
        $this->get('http://localhost/api/books')->assertHeader('Strict-Transport-Security', 'max-age=31536000');
        config(['camis-http.hsts.include_subdomains' => true, 'camis-http.hsts.preload' => true]);
        $this->get('https://localhost/api/books')->assertHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }

    public function test_an_empty_setting_sends_no_header_and_a_route_s_own_header_is_kept(): void
    {
        config(['camis-http.headers.X-Frame-Options' => '', 'camis-http.json_content_security_policy' => '']);
        $this->getJson('/api/books')->assertHeaderMissing('X-Frame-Options')->assertHeaderMissing('Content-Security-Policy')
            ->assertHeader('X-Content-Type-Options', 'nosniff');

        // A value that would break the header in two (a line break pasted into .env), or a NUL, is never sent:
        // PHP refuses to send it, so the answer would be a 500.
        config([
            'camis-http.headers.Referrer-Policy' => "no-referrer\r\nSet-Cookie: x=y",
            'camis-http.headers.Permissions-Policy' => "camera=()\n",
            'camis-http.json_content_security_policy' => "default-src 'none'\r",
            'camis-http.headers.X-Frame-Options' => "DENY\0",
        ]);
        $this->getJson('/api/books')->assertOk()->assertHeaderMissing('Referrer-Policy')->assertHeaderMissing('Permissions-Policy')
            ->assertHeaderMissing('Content-Security-Policy')->assertHeaderMissing('X-Frame-Options')
            ->assertHeader('X-Content-Type-Options', 'nosniff');

        config(['camis-http.headers.X-Frame-Options' => 'DENY']);
        Route::middleware('api')->get('/api/framed-by-itself', fn () => response()->json([])->header('X-Frame-Options', 'SAMEORIGIN'));
        $this->getJson('/api/framed-by-itself')->assertHeader('X-Frame-Options', 'SAMEORIGIN');
    }

    public function test_force_https_redirects_a_read_refuses_a_write_and_makes_urls_https(): void
    {
        config(['camis-http.force_https' => true]);
        $this->get('http://localhost/api/books?sort=title')->assertStatus(308)->assertHeader('Location', 'https://localhost/api/books?sort=title');
        $this->postJson('http://localhost/api/auth/local', ['identifier' => 'a', 'password' => 'b'])
            ->assertForbidden()->assertJsonPath('data', null)->assertJsonPath('error.name', 'ForbiddenError')->assertJsonPath('error.message', 'HTTPS is required');
        $this->get('https://localhost/api/books')->assertOk();
        $this->assertStringStartsWith('https://', url('/api/books'));
    }

    /** Behind a proxy Laravel trusts, the proxy's X-Forwarded-Proto says the request came over https. */
    public function test_force_https_honours_a_trusted_proxy(): void
    {
        config(['camis-http.force_https' => true]);
        $forwarded = ['HTTP_X_FORWARDED_PROTO' => 'https', 'REMOTE_ADDR' => '10.0.0.1'];
        $this->withServerVariables($forwarded)->get('http://localhost/api/books')->assertStatus(308);
        \Illuminate\Http\Middleware\TrustProxies::at(['10.0.0.1']);
        try {
            $this->withServerVariables($forwarded)->get('http://localhost/api/books')->assertOk();
        } finally {
            \Illuminate\Http\Middleware\TrustProxies::flushState();
        }
    }

    /**
     * @param callable(): TestResponse $request
     */
    private function assertThrottledAfter(int $limit, callable $request): void
    {
        for ($i = 0; $i < $limit; $i++) {
            $this->assertNotSame(429, $request()->status());
        }
        $response = $request()->assertStatus(429)->assertJsonPath('data', null)->assertJsonPath('error.name', 'RateLimitError');
        $this->assertGreaterThan(0, (int) $response->headers->get('Retry-After'));
    }

    public function test_the_content_api_is_not_throttled_unless_set(): void
    {
        for ($i = 0; $i < 30; $i++) {
            $this->getJson('/api/books')->assertOk();
        }
    }

    public function test_the_content_api_is_throttled_per_address_reads_refusals_and_writes_alike(): void
    {
        config(['camis.rest.throttle_per_minute' => 3]);
        $this->assertThrottledAfter(3, fn (): TestResponse => $this->fresh()->getJson('/api/books'));
        // One bucket for the address, whichever route; refusals were counted too.
        $this->fresh()->postJson('/api/books', ['data' => ['title' => 'Dune']])->assertStatus(429);
        $this->fresh()->getJson('/api/users-permissions/roles')->assertStatus(429);
        // Another address has its own; the credential routes keep theirs.
        $this->fresh()->withServerVariables(['REMOTE_ADDR' => '10.9.9.9'])->getJson('/api/books')->assertOk();
        $this->fresh()->postJson('/api/auth/local', ['identifier' => 'nobody', 'password' => 'wrong'])->assertStatus(400);
    }

    /** A password change is counted per account by its own throttle, so a full address bucket leaves it be. */
    public function test_a_route_with_a_credential_throttle_of_its_own_takes_no_turn(): void
    {
        config(['camis.rest.throttle_per_minute' => 1]);
        $jwt = (string) $this->postJson('/api/auth/local/register', ['username' => 'alice', 'email' => 'alice@example.test', 'password' => 'secret1'])
            ->assertOk()->json('jwt');
        $this->fresh()->withToken($jwt)->getJson('/api/books')->assertOk();
        $this->fresh()->withToken($jwt)->postJson('/api/auth/change-password', ['currentPassword' => 'wrong1', 'password' => 'secret2', 'passwordConfirmation' => 'secret2'])
            ->assertStatus(400)->assertJsonPath('error.name', 'ValidationError');
        // The bucket it skipped is full.
        $this->fresh()->withToken($jwt)->getJson('/api/books')->assertStatus(429);
    }

    public function test_an_api_token_is_counted_per_token_and_only_at_its_own_rate(): void
    {
        config(['camis.rest.throttle_per_minute' => 1]);
        $key = StrapiApiTokens::create(['name' => 'ingest', 'type' => 'full-access'])['accessKey'];
        for ($i = 0; $i < 5; $i++) {
            $this->fresh()->withToken($key)->getJson('/api/books')->assertOk();
        }
        $this->fresh()->getJson('/api/books')->assertOk();
        $this->fresh()->getJson('/api/books')->assertStatus(429);

        config(['camis.rest.token_throttle_per_minute' => 2]);
        $other = StrapiApiTokens::create(['name' => 'site', 'type' => 'read-only'])['accessKey'];
        $this->assertThrottledAfter(2, fn (): TestResponse => $this->fresh()->withToken($other)->getJson('/api/books'));
    }

    /** Runs camis:token, returning its exit code, what it wrote on stdout and on stderr. */
    private function token(array $arguments): array
    {
        $stdout = new class (fopen('php://memory', 'w+')) extends StreamOutput implements ConsoleOutputInterface {
            private OutputInterface $stderr;

            public function getErrorOutput(): OutputInterface
            {
                return $this->stderr ??= new StreamOutput(fopen('php://memory', 'w+'));
            }

            public function setErrorOutput(OutputInterface $error): void
            {
                $this->stderr = $error;
            }

            /** As ConsoleOutput does, so --quiet reaches stderr too. */
            public function setVerbosity(int $level): void
            {
                parent::setVerbosity($level);
                $this->getErrorOutput()->setVerbosity($level);
            }

            public function section(): ConsoleSectionOutput
            {
                throw new \LogicException('no sections');
            }
        };
        $code = Artisan::call('camis:token', $arguments, $stdout);
        $read = static function (StreamOutput $output): string {
            rewind($output->getStream());

            return (string) stream_get_contents($output->getStream());
        };
        /** @var StreamOutput $stderr */
        $stderr = $stdout->getErrorOutput();

        return [$code, $read($stdout), $read($stderr)];
    }

    private function permissionsFile(array $actions): string
    {
        $path = tempnam(sys_get_temp_dir(), 'camis-token-');
        file_put_contents($path, json_encode($actions));

        return $path;
    }

    public function test_camis_token_makes_a_custom_token_that_reads_what_it_was_given_and_no_more(): void
    {
        [$code, $out, $err] = $this->token(['name' => 'ingest', '--type' => 'custom', '--permissions' => $this->permissionsFile(['api::book.book.find']), '--lifespan' => '30', '--description' => 'nightly import']);
        $this->assertSame(0, $code, $err);
        $key = trim($out);
        $this->assertMatchesRegularExpression('/^[0-9a-f]{256}$/', $key, 'stdout holds the key alone');
        $this->assertStringContainsString('ingest', $err);

        $token = StrapiApiToken::where('name', 'ingest')->sole();
        $this->assertSame(StrapiApiTokens::hash($key), $token->access_key);
        $this->assertSame($key, StrapiApiTokens::reveal($token));
        $this->assertSame(['api::book.book.find'], $token->permissions);
        $this->assertSame('nightly import', $token->description);
        $this->assertTrue($token->expires_at->between(now()->addDays(30)->subMinute(), now()->addDays(30)));

        $this->fresh()->withToken($key)->getJson('/api/books')->assertOk();
        $this->fresh()->withToken($key)->getJson('/api/notes')->assertForbidden();
    }

    public function test_camis_token_refuses_a_taken_name_unless_regenerating_and_then_rotates_the_key(): void
    {
        [, $out] = $this->token(['name' => 'site']);
        $old = trim($out);
        $this->assertSame('read-only', StrapiApiToken::where('name', 'site')->sole()->type);

        [$code, $out, $err] = $this->token(['name' => 'site']);
        $this->assertSame(1, $code);
        $this->assertSame('', $out);
        $this->assertStringContainsString('--regenerate', $err);

        [$code, $out] = $this->token(['name' => 'site', '--regenerate' => true]);
        $this->assertSame(0, $code);
        $new = trim($out);
        $this->assertNotSame($old, $new);
        $this->assertSame(1, StrapiApiToken::where('name', 'site')->count());
        $this->fresh()->withToken($new)->getJson('/api/books')->assertOk();
        // The old key verifies no more: it is answered as a token that does not verify.
        $this->fresh()->withToken($old)->getJson('/api/notes')->assertUnauthorized();
    }

    public function test_camis_token_regenerate_takes_the_settings_given_and_restarts_the_lifespan(): void
    {
        [, $out] = $this->token(['name' => 'ingest', '--type' => 'custom', '--permissions' => $this->permissionsFile(['api::book.book.find']), '--lifespan' => '90']);
        $old = trim($out);

        [$code, $out, $err] = $this->token(['name' => 'ingest', '--regenerate' => true, '--type' => 'full-access', '--lifespan' => '7']);
        $this->assertSame(0, $code, $err);
        $new = trim($out);
        $token = StrapiApiToken::where('name', 'ingest')->sole();
        $this->assertSame('full-access', $token->type);
        $this->assertNull($token->permissions);
        $this->assertSame(7 * 86400000, (int) $token->lifespan);
        $this->assertTrue($token->expires_at->between(now()->addDays(7)->subMinute(), now()->addDays(7)));
        $this->assertSame(StrapiApiTokens::hash($new), $token->access_key);

        // Full access now reaches what the custom token was not given; the old key reaches nothing.
        $this->fresh()->withToken($new)->getJson('/api/notes')->assertOk();
        $this->fresh()->withToken($old)->getJson('/api/books')->assertUnauthorized();
    }

    public function test_camis_token_prints_the_key_alone_even_when_quiet(): void
    {
        [$code, $out, $err] = $this->token(['name' => 'site', '--quiet' => true]);
        $this->assertSame(0, $code);
        $this->assertMatchesRegularExpression('/^[0-9a-f]{256}\n$/', $out);
        $this->assertSame('', $err);
        $this->assertSame(StrapiApiTokens::hash(trim($out)), StrapiApiToken::where('name', 'site')->sole()->access_key);
    }

    public function test_camis_token_refuses_what_the_admin_would_not_make(): void
    {
        foreach ([
            [['name' => 'a', '--type' => 'owner'], 'read-only, full-access or custom'],
            [['name' => 'b', '--lifespan' => '14'], '7, 30, 90 or unlimited'],
            [['name' => 'c', '--type' => 'custom'], '--permissions'],
            [['name' => 'd', '--type' => 'custom', '--permissions' => $this->permissionsFile(['api::book.book.find', 'api::book.book.burn'])], 'api::book.book.burn'],
            [['name' => 'e', '--type' => 'custom', '--permissions' => $this->permissionsFile(['api::book.book.find' => true])], 'array of action names'],
            [['name' => 'f', '--type' => 'custom', '--permissions' => '/no/such/file.json'], '/no/such/file.json'],
            [['name' => 'g', '--permissions' => $this->permissionsFile(['api::book.book.find'])], 'custom'],
            [['name' => ' '], 'name'],
            // The columns hold 255 characters: longer is refused before anything is written.
            [['name' => str_repeat('é', 256)], 'The name must be at most 255 characters'],
            [['name' => 'h', '--description' => str_repeat('d', 256)], '--description must be at most 255 characters'],
        ] as [$arguments, $message]) {
            [$code, $out, $err] = $this->token($arguments);
            $this->assertSame(1, $code, json_encode($arguments));
            $this->assertSame('', $out);
            $this->assertStringContainsString($message, $err);
        }
        $this->assertSame(0, StrapiApiToken::count());

        // 255 is the most each takes.
        [$code, , $err] = $this->token(['name' => str_repeat('é', 255), '--description' => str_repeat('d', 255)]);
        $this->assertSame(0, $code, $err);
    }
}
