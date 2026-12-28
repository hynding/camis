<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Support\Facades\Http;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * The sign-up captcha on the Strapi storage layout, whose registration is a controller of its own:
 * the check is SignUpCaptchaTest's, so this one asks only that it stands before that controller. The
 * sign-ups name no account, so the controller refuses in its own words what the captcha lets
 * through, and no table of Strapi's is needed. CI copies this into the app overlaid with
 * --storage strapi.
 */
class StorageSignUpCaptchaTest extends TestCase
{
    private const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    protected function setUp(): void
    {
        parent::setUp();
        config(['camis.captcha.turnstile_secret' => 'the-secret', 'cache.default' => 'array']);
        Http::preventStrayRequests();
    }

    private function signUp(?string $token = null): TestResponse
    {
        return $this->postJson('/api/auth/local/register', [], $token === null ? [] : ['X-Captcha-Token' => $token])
            ->assertStatus(400)->assertJsonPath('error.name', 'ValidationError');
    }

    public function test_a_missing_or_rejected_token_stops_a_sign_up_before_its_controller(): void
    {
        Http::fake([self::VERIFY => Http::response(['success' => false, 'error-codes' => ['invalid-input-response']])]);
        $this->signUp()->assertJsonPath('error.message', 'Please complete the captcha.');
        $this->signUp('a-token')->assertJsonPath('error.message', 'The captcha was not accepted. Please try again.');
    }

    public function test_an_accepted_token_or_no_secret_reaches_the_controller(): void
    {
        Http::fake([self::VERIFY => Http::response(['success' => true])]);
        self::assertStringContainsString('username', (string) $this->signUp('a-token')->json('error.message'));
        config(['camis.captcha.turnstile_secret' => '']);
        self::assertStringContainsString('username', (string) $this->signUp()->json('error.message'));
        Http::assertSentCount(1);
    }
}
