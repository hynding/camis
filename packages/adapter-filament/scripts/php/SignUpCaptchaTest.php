<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request as Sent;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * The sign-up captcha (TURNSTILE_SECRET_KEY): with a secret set no account is made without a token
 * Cloudflare accepts, over REST or GraphQL, and without one nothing is asked. Cloudflare's answers
 * are faked, and a call to anywhere else fails the test. CI copies this into the scaffolded app's
 * tests/Feature.
 */
class SignUpCaptchaTest extends TestCase
{
    use RefreshDatabase;

    private const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    private const MISSING = 'Please complete the captcha.';

    private const REFUSED = 'The captcha was not accepted. Please try again.';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        config(['camis.captcha.turnstile_secret' => 'the-secret', 'camis.users_permissions.advanced.email_confirmation' => false]);
        Http::preventStrayRequests();
    }

    /** @param array<string, mixed> $answer */
    private static function cloudflare(array $answer, int $status = 200): void
    {
        Http::fake([self::VERIFY => Http::response($answer, $status)]);
    }

    private function signUp(?string $token = null, string $username = 'ann'): TestResponse
    {
        return $this->postJson('/api/auth/local/register', ['username' => $username, 'email' => "{$username}@example.test", 'password' => 'secret1'], $token === null ? [] : ['X-Captcha-Token' => $token]);
    }

    private static function assertRefused(TestResponse $response, string $message): void
    {
        $response->assertStatus(400)->assertJsonPath('data', null)
            ->assertJsonPath('error.name', 'ValidationError')->assertJsonPath('error.message', $message);
        self::assertSame(0, User::query()->count());
    }

    public function test_without_a_secret_a_sign_up_needs_no_token_and_cloudflare_is_not_asked(): void
    {
        config(['camis.captcha.turnstile_secret' => '']);
        Http::fake();
        $this->signUp()->assertOk()->assertJsonPath('user.username', 'ann');
        $this->signUp('a-token', 'bob')->assertOk();
        Http::assertNothingSent();
    }

    /** An app whose configuration was cached by an earlier camis has no key for it. */
    public function test_a_configuration_without_the_key_is_no_captcha(): void
    {
        config(['camis.captcha' => null]);
        $this->signUp()->assertOk();
    }

    public function test_an_accepted_token_makes_the_account(): void
    {
        self::cloudflare(['success' => true, 'hostname' => 'example.test']);
        $this->signUp(' a-token ')->assertOk()->assertJsonPath('user.email', 'ann@example.test');
        Http::assertSentCount(1);
        Http::assertSent(fn (Sent $sent): bool => $sent->url() === self::VERIFY && $sent->method() === 'POST' && $sent->isForm()
            && $sent->data() === ['secret' => 'the-secret', 'response' => 'a-token', 'remoteip' => '127.0.0.1']);
    }

    public function test_a_missing_token_is_refused_without_asking_cloudflare(): void
    {
        Http::fake();
        self::assertRefused($this->signUp(), self::MISSING);
        self::assertRefused($this->signUp('  '), self::MISSING);
        Http::assertNothingSent();
    }

    public function test_a_rejected_token_is_refused_and_no_fault_of_the_servers(): void
    {
        Log::spy();
        foreach (['invalid-input-response', 'timeout-or-duplicate'] as $code) {
            Http::swap(new \Illuminate\Http\Client\Factory());
            self::cloudflare(['success' => false, 'error-codes' => [$code]]);
            self::assertRefused($this->signUp('a-token'), self::REFUSED);
        }
        Log::shouldNotHaveReceived('error');
    }

    /** @return array<string, array{array<string, mixed>|string, int, string}> */
    public static function unverifiable(): array
    {
        return [
            'a wrong secret' => [['success' => false, 'error-codes' => ['invalid-input-secret']], 200, 'invalid-input-secret'],
            'a fault of Cloudflare\'s' => [['success' => false, 'error-codes' => ['internal-error']], 200, 'internal-error'],
            'an error page' => ['<html>Bad gateway</html>', 502, 'HTTP 502'],
            'an answer of no verdict' => [[], 200, 'HTTP 200'],
            'a verdict that is not true' => [['success' => 'true'], 200, 'HTTP 200'],
        ];
    }

    /** @param array<string, mixed>|string $answer */
    #[DataProvider('unverifiable')]
    public function test_a_token_that_cannot_be_checked_is_refused_and_the_log_says_why(array|string $answer, int $status, string $why): void
    {
        Log::spy();
        Http::fake([self::VERIFY => Http::response($answer, $status)]);
        self::assertRefused($this->signUp('a-token'), self::REFUSED);
        self::assertLogged($why);
    }

    public function test_cloudflare_out_of_reach_refuses_the_sign_up_and_the_log_says_why(): void
    {
        Log::spy();
        Http::fake([self::VERIFY => Http::failedConnection('timed out')]);
        self::assertRefused($this->signUp('a-token'), self::REFUSED);
        self::assertLogged('timed out');
    }

    /** What went wrong, and neither the secret nor the visitor's token. */
    private static function assertLogged(string $why): void
    {
        Log::shouldHaveReceived('error')->once()->withArgs(fn (string $line): bool => str_contains($line, $why)
            && ! str_contains($line, 'the-secret') && ! str_contains($line, 'a-token'));
    }

    /** The check costs a call to Cloudflare, so the registration throttle comes first. */
    public function test_a_throttled_sign_up_asks_cloudflare_nothing(): void
    {
        config(['camis.auth_throttle_per_minute' => 1]);
        self::cloudflare(['success' => false, 'error-codes' => ['invalid-input-response']]);
        self::assertRefused($this->signUp('a-token'), self::REFUSED);
        $this->signUp('a-token')->assertStatus(429);
        Http::assertSentCount(1);
    }

    public function test_signing_in_and_recovering_a_password_need_no_token(): void
    {
        Http::fake();
        $this->postJson('/api/auth/local', ['identifier' => 'nobody', 'password' => 'secret1'])
            ->assertStatus(400)->assertJsonPath('error.message', 'Invalid identifier or password');
        $this->postJson('/api/auth/forgot-password', ['email' => 'nobody@example.test'])->assertOk();
        Http::assertNothingSent();
    }

    private function graphqlSignUp(?string $token = null): TestResponse
    {
        return $this->postJson('/graphql', ['query' => 'mutation { register(input: { username: "ann", email: "ann@example.test", password: "secret1" }) { jwt user { username } } }'], $token === null ? [] : ['X-Captcha-Token' => $token])->assertOk();
    }

    public function test_graphql_signs_nobody_up_past_the_captcha(): void
    {
        self::cloudflare(['success' => false, 'error-codes' => ['invalid-input-response']]);
        $this->graphqlSignUp()->assertJsonPath('errors.0.message', self::MISSING);
        $this->graphqlSignUp('a-token')->assertJsonPath('errors.0.message', self::REFUSED);
        self::assertSame(0, User::query()->count());
    }

    public function test_graphql_signs_up_with_an_accepted_token(): void
    {
        self::cloudflare(['success' => true]);
        $this->graphqlSignUp('a-token')->assertJsonPath('data.register.user.username', 'ann');
    }
}
