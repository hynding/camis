<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use App\Support\CamisAccountLimits;
use App\Support\StrapiUsers;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * The limits per account beside those per caller address (issue #159): a guesser with many
 * addresses gets no more turns at one name or one account than the setting allows. CI copies this
 * into the scaffolded app's tests/Feature.
 */
class AccountLimitsTest extends TestCase
{
    use RefreshDatabase;

    private int $client = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        config(['camis.auth_throttle_per_minute' => 5]);
        StrapiUsers::add(['username' => 'ada', 'email' => 'ada@example.test', 'password' => Hash::make('secret1'), 'confirmed' => true]);
    }

    /** Each request from an address of its own, and as a request of its own. */
    private function fromAnywhere(string $method, string $path, array $body, ?string $jwt = null): TestResponse
    {
        $this->app['auth']->forgetGuards();
        $this->client++;

        return $this->withServerVariables(['REMOTE_ADDR' => "10.1.{$this->client}.1"])
            ->json($method, $path, $body, $jwt === null ? [] : ['Authorization' => "Bearer {$jwt}"]);
    }

    private function signIn(string $identifier, string $password = 'wrong'): TestResponse
    {
        return $this->fromAnywhere('POST', '/api/auth/local', ['identifier' => $identifier, 'password' => $password]);
    }

    public function test_sign_ins_to_one_name_are_counted_only_where_the_setting_says(): void
    {
        for ($i = 0; $i < 20; $i++) {
            $this->signIn('ada')->assertStatus(400);
        }
        config(['camis.sign_in_per_account_per_hour' => 3]);
        foreach (['ada', 'nobody'] as $name) {
            foreach ([$name, mb_strtoupper($name), " {$name}"] as $written) {
                $this->signIn($written)->assertStatus(400);
            }
            // The right password has no turn left either, and an unknown name is answered alike.
            $answer = $this->signIn($name, 'secret1')->assertStatus(429);
            self::assertGreaterThan(60, (int) $answer->headers->get('Retry-After'));
        }
        $this->signIn('ada@example.test', 'secret1')->assertOk();
        $this->travel(61)->minutes();
        $this->signIn('ada', 'secret1')->assertOk();
    }

    /** Names MySQL's collation takes for "strasse", or "strasse@example.test", and folding does not. */
    private const COUNTED_APART = ["str\u{200b}asse", "str\u{ad}asse", "str\u{1}asse", "strasse\u{200b}@example.test"];

    public function test_a_name_counted_apart_from_the_account_it_finds_finds_none(): void
    {
        $user = StrapiUsers::add(['username' => 'strasse', 'email' => 'strasse@example.test', 'password' => Hash::make('secret1'), 'confirmed' => true]);
        foreach (self::COUNTED_APART as $name) {
            self::assertSame($user, CamisAccountLimits::reached($user, $name), 'no limit, no difference');
        }
        config(['camis.sign_in_per_account_per_hour' => 3]);
        foreach (self::COUNTED_APART as $name) {
            self::assertNull(CamisAccountLimits::reached($user, $name));
            $this->signIn($name, 'secret1')->assertStatus(400)->assertJsonPath('error.message', 'Invalid identifier or password');
        }
        foreach (['Strasse', "stra\u{df}e", 'STRASSE@example.test', "\u{ff53}trasse", 'strasse  ', "strasse\0"] as $name) {
            self::assertSame($user, CamisAccountLimits::reached($user, $name));
        }
        self::assertNull(CamisAccountLimits::reached(null, 'strasse'));
    }

    public function test_a_turn_the_limit_a_minute_refused_is_none_of_the_hours(): void
    {
        config(['camis.sign_in_per_account_per_hour' => 6]);
        $this->client = 200;
        for ($i = 0; $i < 10; $i++) {
            $this->client = 200;
            $this->signIn('ada');
        }
        $this->signIn('ada', 'secret1')->assertOk();
        $this->signIn('ada', 'secret1')->assertStatus(429);
    }

    public function test_every_request_that_takes_the_accounts_password_shares_one_limit(): void
    {
        config(['camis.password_per_account_per_hour' => 2]);
        $jwt = (string) $this->signIn('ada', 'secret1')->json('jwt');
        $change = ['currentPassword' => 'wrong', 'password' => 'secret2', 'passwordConfirmation' => 'secret2'];
        $this->fromAnywhere('POST', '/api/auth/change-password', $change, $jwt)->assertStatus(400);
        $this->fromAnywhere('DELETE', '/api/users/me', ['password' => 'wrong'], $jwt)->assertStatus(400);
        $answer = $this->fromAnywhere('POST', '/api/auth/change-password', ['currentPassword' => 'secret1'] + $change, $jwt)->assertStatus(429);
        self::assertGreaterThan(60, (int) $answer->headers->get('Retry-After'));
        $this->fromAnywhere('DELETE', '/api/users/me', ['password' => 'secret1'], $jwt)->assertStatus(429);
        self::assertSame(1, User::query()->count());
        $this->travel(61)->minutes();
        $this->fromAnywhere('DELETE', '/api/users/me', ['password' => 'secret1'], $jwt)->assertOk();
    }
}
