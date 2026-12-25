<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use App\Support\StrapiSessions;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Hashing\BcryptHasher;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * A change of an account's password or address ends every session and token it has, whoever makes
 * it, and nothing that rested on the credential it replaced outlives it (issue #159). Each race is
 * held still here: the change runs inside the other request, right after the check it makes.
 * scripts/account-race.mjs sends them for real, to a served app. CI copies this into the
 * scaffolded app's tests/Feature.
 */
class AccountSessionsTest extends TestCase
{
    use RefreshDatabase;

    private const OLD = 'secret1';

    private const NEW = 'secret2';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        config(['camis.auth_throttle_per_minute' => 600]);
    }

    /** As a fresh request finds the app: StrapiCredentials switches the default guard. */
    private function freshRequest(): void
    {
        $this->app['auth']->shouldUse('web');
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();
    }

    private function register(string $username = 'ada'): User
    {
        $this->freshRequest();
        $this->postJson('/api/auth/local/register', ['username' => $username, 'email' => "{$username}@example.test", 'password' => self::OLD])->assertOk();

        return self::account($username);
    }

    private static function account(string $username = 'ada'): User
    {
        return User::query()->where('username', $username)->sole();
    }

    private function signIn(string $username = 'ada', string $password = self::OLD): TestResponse
    {
        $this->freshRequest();

        return $this->postJson('/api/auth/local', ['identifier' => $username, 'password' => $password]);
    }

    private function changePassword(string $jwt, string $new = self::NEW): TestResponse
    {
        $this->freshRequest();

        return $this->withToken($jwt)->postJson('/api/auth/change-password', ['currentPassword' => self::OLD, 'password' => $new, 'passwordConfirmation' => $new]);
    }

    private function reset(string $code, string $new = self::NEW): TestResponse
    {
        $this->freshRequest();

        return $this->postJson('/api/auth/reset-password', ['code' => $code, 'password' => $new, 'passwordConfirmation' => $new]);
    }

    private function accepted(string $jwt): bool
    {
        $this->freshRequest();

        return $this->withToken($jwt)->getJson('/api/users/me')->getStatusCode() === 200;
    }

    private static function inMode(string $mode): void
    {
        config(['camis.users_permissions.jwt_management' => $mode]);
    }

    /** What an administrator's session may do over the API: every grant on users. */
    private function administrator(): User
    {
        $admin = $this->register('root');
        foreach (['user.read', 'user.update'] as $permission) {
            \Spatie\Permission\Models\Permission::findOrCreate($permission);
            $admin->givePermissionTo($permission);
        }

        return $admin;
    }

    /** @return array<string, array{\Closure(self, User, string): mixed}> */
    private static function changes(): array
    {
        return [
            'the owner changes the password' => [fn (self $test, User $user, string $jwt) => $test->changePassword($jwt)->assertOk()],
            'a code resets the password' => [function (self $test, User $user): void {
                $user->forceFill(['reset_password_token' => 'a-code'])->save();
                $test->reset('a-code')->assertOk();
            }],
            'an administrator sets the password over the API' => [function (self $test, User $user): void {
                $test->freshRequest();
                $test->withToken((string) $test->signIn('root')->json('jwt'))->putJson("/api/users/{$user->id}", ['password' => self::NEW])->assertOk();
            }],
            'an administrator changes the address over the API' => [function (self $test, User $user): void {
                $test->freshRequest();
                $test->withToken((string) $test->signIn('root')->json('jwt'))->putJson("/api/users/{$user->id}", ['email' => 'moved@example.test'])->assertOk();
            }],
            'code saves the password through the model' => [fn (self $test, User $user) => $user->fresh()->forceFill(['password' => Hash::make(self::NEW)])->save()],
            'code ends the sessions' => [fn (self $test, User $user) => StrapiSessions::end($user)],
        ];
    }

    /** @return iterable<string, array{string, \Closure}> */
    public static function changesInEachMode(): iterable
    {
        foreach (['legacy-support', 'refresh'] as $mode) {
            foreach (self::changes() as $name => [$change]) {
                yield "{$name} ({$mode})" => [$mode, $change];
            }
        }
    }

    #[DataProvider('changesInEachMode')]
    public function test_a_credential_change_ends_every_session(string $mode, \Closure $change): void
    {
        $user = $this->register();
        $this->administrator();
        $this->register('grace');
        // A token of the other mode, issued before the setting changed, is a session too.
        self::inMode($mode === 'refresh' ? 'legacy-support' : 'refresh');
        $other = (string) $this->signIn()->assertOk()->json('jwt');
        self::inMode($mode);
        $first = (string) $this->signIn()->assertOk()->json('jwt');
        $second = $this->signIn()->assertOk();
        $kept = (string) $this->signIn('grace')->assertOk()->json('jwt');
        self::assertTrue($this->accepted($first));

        $change($this, $user, $first);

        foreach ([$other, $first, (string) $second->json('jwt')] as $jwt) {
            self::assertFalse($this->accepted($jwt));
        }
        self::assertTrue($this->accepted($kept));
        if ($mode === 'refresh') {
            $this->freshRequest();
            $this->postJson('/api/auth/refresh', ['refreshToken' => $second->json('refreshToken')])->assertStatus(401);
        }
    }

    /** @return array<string, array{string}> */
    public static function modes(): array
    {
        return ['legacy-support' => ['legacy-support'], 'refresh' => ['refresh']];
    }

    #[DataProvider('modes')]
    public function test_the_request_that_made_the_change_goes_on_with_a_new_session(string $mode): void
    {
        self::inMode($mode);
        $this->register();
        $jwt = (string) $this->changePassword((string) $this->signIn()->json('jwt'))->assertOk()->json('jwt');
        self::assertTrue($this->accepted($jwt));
        self::assertTrue($this->accepted((string) $this->signIn('ada', self::NEW)->assertOk()->json('jwt')));
    }

    public function test_a_write_that_changes_neither_keeps_the_sessions(): void
    {
        $user = $this->register();
        $jwt = (string) $this->signIn()->json('jwt');
        $user->fresh()->forceFill(['username' => 'countess', 'email' => 'ADA@example.test'])->save();
        self::assertTrue($this->accepted($jwt));
    }

    /** Runs $work once, right after the next password found to match. */
    private function onceAPasswordMatched(\Closure $work): void
    {
        app('hash')->extend('camis-hook', fn () => new class ($work) extends BcryptHasher {
            public function __construct(private ?\Closure $work)
            {
                parent::__construct(['rounds' => 4]);
            }

            public function check(#[\SensitiveParameter] $value, $hashedValue, array $options = []): bool
            {
                $matches = parent::check($value, $hashedValue, $options);
                if ($matches && $this->work !== null) {
                    [$work, $this->work] = [$this->work, null];
                    $work();
                }

                return $matches;
            }
        });
        config(['hashing.driver' => 'camis-hook']);
        app('hash')->forgetDrivers();
    }

    private static function changedElsewhere(string $password = self::NEW): void
    {
        self::account()->forceFill(['password' => password_hash($password, PASSWORD_BCRYPT, ['cost' => 4])])->save();
    }

    #[DataProvider('modes')]
    public function test_a_sign_in_that_checked_the_old_password_is_refused_once_it_changed(string $mode): void
    {
        self::inMode($mode);
        $this->register();
        $this->onceAPasswordMatched(fn () => self::changedElsewhere());

        $this->signIn()->assertStatus(400)->assertJsonPath('error.message', 'Invalid identifier or password');

        self::assertSame(0, self::account()->tokens()->count());
        self::assertSame(0, DB::table('strapi_sessions')->count());
        $this->signIn('ada', self::NEW)->assertOk();
    }

    public function test_a_second_change_that_proved_the_password_the_first_replaced_is_refused(): void
    {
        $this->register();
        $jwt = (string) $this->signIn()->json('jwt');
        $this->onceAPasswordMatched(fn () => self::changedElsewhere());

        $this->changePassword($jwt, 'the intruders')->assertStatus(400)->assertJsonPath('error.message', 'The provided current password is invalid');

        $this->signIn('ada', self::NEW)->assertOk();
    }

    public function test_a_reset_code_is_taken_once_however_many_requests_carry_it(): void
    {
        $user = $this->register();
        $user->forceFill(['reset_password_token' => 'a-code'])->save();
        // Another request's reset, between this one's lookup of the code and its write.
        $pending = true;
        User::retrieved(function () use (&$pending): void {
            if ($pending) {
                $pending = false;
                self::account()->forceFill(['reset_password_token' => null, 'password' => Hash::make(self::NEW)])->save();
            }
        });

        $this->reset('a-code', 'second use')->assertStatus(400)->assertJsonPath('error.message', 'Incorrect code provided');

        $this->signIn('ada', self::NEW)->assertOk();
    }

    public function test_a_change_leaves_no_code_mailed_before_it(): void
    {
        $user = $this->register();
        $user->forceFill(['reset_password_token' => 'to the old address', 'confirmation_token' => 'this too'])->save();
        $user->fresh()->forceFill(['email' => 'moved@example.test'])->save();
        self::assertNull(self::account()->reset_password_token);
        self::assertNull(self::account()->confirmation_token);

        $user->fresh()->forceFill(['reset_password_token' => 'for the old password'])->save();
        self::changedElsewhere();
        self::assertNull(self::account()->reset_password_token);
    }

    public function test_a_recovery_that_read_the_old_address_stores_and_mails_no_code(): void
    {
        \Illuminate\Support\Facades\Mail::getSymfonyTransport()->flush();
        $this->register();
        $this->freshRequest();
        // With accounts hidden the mail goes once the answer has gone; the address changes in between.
        config(['camis.users_permissions.hide_account_existence' => true]);
        \Illuminate\Support\Facades\Event::listen(\Illuminate\Foundation\Http\Events\RequestHandled::class, fn () => self::account()->forceFill(['email' => 'moved@example.test'])->save());

        $this->postJson('/api/auth/forgot-password', ['email' => 'ada@example.test'])->assertOk();

        self::assertNull(self::account()->reset_password_token);
        self::assertCount(0, \Illuminate\Support\Facades\Mail::getSymfonyTransport()->messages());
    }

    public function test_a_refresh_token_rotating_as_the_password_changes_leaves_no_session(): void
    {
        self::inMode('refresh');
        $this->register();
        $token = (string) $this->signIn()->json('refreshToken');
        $pending = true;
        DB::listen(function ($query) use (&$pending): void {
            if ($pending && str_contains($query->sql, 'strapi_sessions') && str_starts_with($query->sql, 'select')) {
                $pending = false;
                self::changedElsewhere();
            }
        });

        $this->freshRequest();
        $this->postJson('/api/auth/refresh', ['refreshToken' => $token])->assertStatus(401);

        self::assertFalse($pending);
        self::assertSame(0, self::account()->tokens()->count());
        self::assertSame(0, DB::table('strapi_sessions')->count());
    }

    /** A sign-in stores the password again at the configured cost: not a change of it. */
    public function test_storing_a_password_again_at_another_cost_ends_no_session(): void
    {
        $user = $this->register();
        $jwt = (string) $this->signIn()->json('jwt');
        DB::table('users')->where('id', $user->id)->update(['password' => password_hash(self::OLD, PASSWORD_BCRYPT, ['cost' => 5])]);

        $this->signIn()->assertOk();

        self::assertFalse(Hash::needsRehash((string) self::account()->password));
        self::assertTrue($this->accepted($jwt));
    }

    public function test_storing_it_again_never_brings_back_a_password_changed_meanwhile(): void
    {
        $user = $this->register();
        DB::table('users')->where('id', $user->id)->update(['password' => password_hash(self::OLD, PASSWORD_BCRYPT, ['cost' => 5])]);
        $this->onceAPasswordMatched(fn () => self::changedElsewhere());

        $this->signIn()->assertStatus(400);

        $this->signIn('ada', self::NEW)->assertOk();
    }

    /** Two sign-ins at once, both storing the password again: neither is refused. */
    public function test_a_sign_in_goes_on_when_another_one_stored_the_password_again(): void
    {
        $user = $this->register();
        DB::table('users')->where('id', $user->id)->update(['password' => password_hash(self::OLD, PASSWORD_BCRYPT, ['cost' => 5])]);
        $this->onceAPasswordMatched(fn () => DB::table('users')->where('id', $user->id)->update(['password' => password_hash(self::OLD, PASSWORD_BCRYPT, ['cost' => 4])]));

        $this->signIn()->assertOk();
    }

    public function test_a_deleted_account_leaves_no_token(): void
    {
        $user = $this->register();
        $this->signIn()->assertOk();
        $user->fresh()->delete();
        self::assertSame(0, DB::table('personal_access_tokens')->count());
    }
}
