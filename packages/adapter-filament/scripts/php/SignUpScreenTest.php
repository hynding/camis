<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use App\Support\CamisSignUpRefused;
use App\Support\CamisSignUpRequest;
use App\Support\StrapiProviders;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Spatie\Permission\Models\Role;
use Tests\TestCase;

/** A sign-up screen a test stands in for the project's hook (IR accounts.signUp). */
final class TestSignUpScreen
{
    /** @var list<CamisSignUpRequest> */
    public static array $seen = [];

    public function screen(CamisSignUpRequest $signUp): ?string
    {
        self::$seen[] = $signUp;
        $birthYear = $signUp->field('birthYear');
        if ($signUp->field('role') === 'closed') {
            throw new CamisSignUpRefused('Sign-ups are closed for the summer.', forbidden: true);
        }
        if ($birthYear === 1900) {
            throw new CamisSignUpRefused('Check the year you were born.', field: 'birthYear');
        }
        if (! is_int($birthYear) || $birthYear > 2013) {
            throw new CamisSignUpRefused('Ask a grown-up to sign you up.');
        }

        return $signUp->field('role') === 'teacher' ? 'teacher' : null;
    }
}

/**
 * The sign-up screen: its hook sees a password's sign-up and a provider's first sign-in before
 * any account is made, with fields no account keeps, and refuses it or chooses the role. CI copies
 * this into the scaffolded app's tests/Feature.
 */
class SignUpScreenTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        Role::findOrCreate('teacher');
        TestSignUpScreen::$seen = [];
        config([
            'camis.users_permissions.advanced.email_confirmation' => false,
            'camis.sign_up' => [
                'hook' => TestSignUpScreen::class,
                'fields' => ['role' => 'string', 'birthYear' => 'integer'],
                'roles' => ['teacher'],
            ],
        ]);
        Http::preventStrayRequests();
    }

    /** @param array<string, mixed> $extra */
    private function register(array $extra, string $username = 'ann'): \Illuminate\Testing\TestResponse
    {
        return $this->postJson('/api/auth/local/register', ['username' => $username, 'email' => "{$username}@example.test", 'password' => 'secret1', ...$extra]);
    }

    public function test_a_refused_sign_up_makes_no_account_and_answers_the_hook_s_message(): void
    {
        $this->register(['birthYear' => 2016])->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', 'Ask a grown-up to sign you up.');
        $this->assertSame(0, User::query()->count());
    }

    public function test_a_refusal_can_name_its_field_or_be_forbidden(): void
    {
        $this->register(['birthYear' => 1900])->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', 'Check the year you were born.')
            ->assertJsonPath('error.details.errors.0.path', ['birthYear'])
            ->assertJsonPath('error.details.errors.0.message', 'Check the year you were born.');
        $this->register(['birthYear' => 2000, 'role' => 'closed'])->assertStatus(403)
            ->assertJsonPath('error.name', 'ForbiddenError')
            ->assertJsonPath('error.message', 'Sign-ups are closed for the summer.');
        $this->assertSame(0, User::query()->count());
    }

    public function test_the_hook_sees_the_sign_up_and_its_fields_and_chooses_the_role(): void
    {
        $this->register(['birthYear' => 1990, 'role' => 'teacher'])->assertOk()->assertJsonStructure(['jwt', 'user']);
        $user = User::query()->sole();
        $this->assertTrue($user->hasRole('teacher'));
        $this->assertFalse($user->hasRole('authenticated'));
        $seen = TestSignUpScreen::$seen[0];
        $this->assertSame(['local', 'ann@example.test', 'ann'], [$seen->provider, $seen->email, $seen->username]);
        $this->assertSame(['role' => 'teacher', 'birthYear' => 1990], $seen->fields);
    }

    public function test_without_a_role_the_account_takes_the_default_and_keeps_none_of_the_fields(): void
    {
        $this->register(['birthYear' => 1990, 'role' => 'student'])->assertOk();
        $user = User::query()->sole();
        $this->assertTrue($user->hasRole('authenticated'));
        $this->assertArrayNotHasKey('birthYear', $user->getAttributes());
        $this->assertArrayNotHasKey('role', $user->getAttributes());
    }

    public function test_a_field_of_the_wrong_type_is_refused_before_the_hook(): void
    {
        $this->register(['birthYear' => '1990'])->assertStatus(400)->assertJsonPath('error.message', 'birthYear must be of type integer');
        $this->assertSame([], TestSignUpScreen::$seen);
        $this->assertSame(0, User::query()->count());
    }

    public function test_a_field_the_screen_does_not_read_is_still_an_invalid_parameter(): void
    {
        $this->register(['birthYear' => 1990, 'shoeSize' => 9])->assertStatus(400)->assertJsonPath('error.message', 'Invalid parameters: shoeSize');
    }

    public function test_a_role_the_screen_may_not_give_is_the_project_s_bug_and_makes_no_account(): void
    {
        config(['camis.sign_up.roles' => []]);
        $this->withoutExceptionHandling();
        $this->expectException(\LogicException::class);
        try {
            $this->register(['birthYear' => 1990, 'role' => 'teacher']);
        } finally {
            $this->assertSame(0, User::query()->count());
        }
    }

    private function twitterRoundTrip(): void
    {
        StrapiProviders::configure('twitter', ['enabled' => true, 'key' => 'consumer', 'secret' => 'shh', 'callback' => 'http://frontend.test/twitter']);
        Http::fake([
            'api.twitter.com/oauth/request_token' => Http::response('oauth_token=req&oauth_token_secret=s&oauth_callback_confirmed=true', 200, ['Content-Type' => 'application/x-www-form-urlencoded']),
            'api.twitter.com/oauth/access_token' => Http::response('oauth_token=acc&oauth_token_secret=s&screen_name=jack', 200, ['Content-Type' => 'application/x-www-form-urlencoded']),
            'api.twitter.com/1.1/account/verify_credentials.json*' => Http::response(['screen_name' => 'jack', 'email' => 'jack@example.test']),
        ]);
        $this->get('/api/connect/twitter');
        $this->get('/api/connect/twitter/callback?oauth_token=req&oauth_verifier=v')->assertRedirect('http://frontend.test/twitter');
    }

    public function test_a_provider_s_first_sign_in_waits_for_the_fields_then_signs_up_through_the_screen(): void
    {
        $this->twitterRoundTrip();
        $this->getJson('/api/auth/twitter/callback')->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', 'Finish signing up')
            ->assertJsonPath('error.details.signUp', ['provider' => 'twitter', 'fields' => ['role', 'birthYear']]);
        $this->assertSame(0, User::query()->count());

        $this->postJson('/api/auth/twitter/sign-up', ['role' => 'teacher', 'birthYear' => 1985])->assertOk()
            ->assertJsonPath('user.username', 'jack')->assertJsonPath('user.provider', 'twitter');
        $this->assertTrue(User::query()->sole()->hasRole('teacher'));
        $this->assertSame('twitter', TestSignUpScreen::$seen[0]->provider);

        // Once the account is there, the provider signs it in as before.
        $this->getJson('/api/auth/twitter/callback')->assertOk()->assertJsonPath('user.username', 'jack');
    }

    public function test_a_refused_provider_sign_up_makes_no_account_and_forgets_the_provider_s_answer(): void
    {
        $this->twitterRoundTrip();
        $this->postJson('/api/auth/twitter/sign-up', ['birthYear' => 2018])->assertStatus(400)
            ->assertJsonPath('error.message', 'Ask a grown-up to sign you up.');
        $this->assertSame(0, User::query()->count());
        $this->postJson('/api/auth/twitter/sign-up', ['birthYear' => 1985])->assertStatus(400)
            ->assertJsonPath('error.message', 'OAuth authentication requires a completed provider session');
    }

    public function test_without_a_screen_a_provider_signs_up_at_once_and_its_finish_is_not_found(): void
    {
        config(['camis.sign_up' => null]);
        $this->twitterRoundTrip();
        $this->postJson('/api/auth/twitter/sign-up', [])->assertNotFound();
        $this->getJson('/api/auth/twitter/callback')->assertOk()->assertJsonPath('user.username', 'jack');
        $this->register([], 'bob')->assertOk();
        $this->assertSame(2, User::query()->count());
    }
}
