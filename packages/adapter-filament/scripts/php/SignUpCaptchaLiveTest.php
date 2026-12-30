<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SignUpCaptchaTest fakes Cloudflare; this asks it, with the secret keys and the token it publishes
 * for testing (developers.cloudflare.com/turnstile/troubleshooting/testing), which guard nothing.
 * It needs the network. CI copies this into the scaffolded app's tests/Feature.
 */
class SignUpCaptchaLiveTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

    private const PASSES = '1x0000000000000000000000000000000AA';

    private const FAILS = '2x0000000000000000000000000000000AA';

    private const SPENT = '3x0000000000000000000000000000000AA';

    public function test_cloudflare_decides_who_signs_up(): void
    {
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $account = ['username' => 'ann', 'email' => 'ann@example.test', 'password' => 'secret1'];
        foreach ([self::FAILS, self::SPENT] as $secret) {
            config(['camis.captcha.turnstile_secret' => $secret]);
            $this->postJson('/api/auth/local/register', $account, ['X-Captcha-Token' => self::TOKEN])
                ->assertStatus(400)->assertJsonPath('error.message', 'The captcha was not accepted. Please try again.');
        }
        self::assertSame(0, User::query()->count());
        config(['camis.captcha.turnstile_secret' => self::PASSES]);
        $this->postJson('/api/auth/local/register', $account, ['X-Captcha-Token' => self::TOKEN])->assertOk();
        self::assertSame(1, User::query()->count());
    }
}
