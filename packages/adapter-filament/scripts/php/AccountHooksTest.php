<?php

declare(strict_types=1);

// The project's own hooks, which camis seeds as empty stubs: declared here before the app's are
// loaded, so the test runs on a generated app as it is.

namespace App\Hooks {
    use App\Hooks\Contracts\CloseAccountHook;
    use App\Hooks\Contracts\TellOwnerHook;

    final class Heard
    {
        /** @var list<array{string, array<string, mixed>}> */
        public static array $calls = [];

        public static ?string $refuses = null;

        public static function hear(string $hook, array $input): void
        {
            self::$calls[] = [$hook, $input];
            if (self::$refuses === $hook) {
                throw new \RuntimeException("{$hook} refused");
            }
        }
    }

    final class TellOwner implements TellOwnerHook
    {
        public function run(array $input): void
        {
            Heard::hear('TellOwner', $input);
        }
    }

    final class CloseAccount implements CloseAccountHook
    {
        public function run(array $input): void
        {
            Heard::hear('CloseAccount', $input);
        }
    }
}

namespace Tests\Feature {
    use App\Hooks\Heard;
    use App\Models\User;
    use Illuminate\Foundation\Testing\RefreshDatabase;
    use Illuminate\Support\Facades\Hash;
    use Tests\TestCase;

    /**
     * Hooks on the built-in User (the account-deletion fixture, issue #159): one after each change
     * of a password, whoever makes it, given what it names and no password; one before an account
     * is deleted. CI's account-deletion job copies this into the scaffolded app's tests/Feature.
     */
    class AccountHooksTest extends TestCase
    {
        use RefreshDatabase;

        protected function setUp(): void
        {
            parent::setUp();
            $this->seed(\Database\Seeders\RolePermissionSeeder::class);
            Heard::$calls = [];
            Heard::$refuses = null;
        }

        private function account(): User
        {
            $user = User::factory()->create(['username' => 'ada', 'email' => 'ada@example.test']);
            $user->assignRole('authenticated');
            Heard::$calls = [];

            return $user;
        }

        private function changePassword(User $user): \Illuminate\Testing\TestResponse
        {
            $this->app['auth']->forgetGuards();

            return $this->withToken($user->createToken('api')->plainTextToken)->postJson('/api/auth/change-password', ['currentPassword' => 'password', 'password' => 'another', 'passwordConfirmation' => 'another']);
        }

        public function test_a_new_password_runs_the_hook_whoever_sets_it(): void
        {
            $user = $this->account();
            $told = ['TellOwner', ['id' => $user->id, 'email' => 'ada@example.test']];

            $jwt = (string) $this->changePassword($user)->assertOk()->json('jwt');
            self::assertSame([$told], Heard::$calls);

            $user->fresh()->forceFill(['password' => Hash::make('a third')])->save();
            self::assertSame([$told, $told], Heard::$calls);

            $user->fresh()->forceFill(['username' => 'countess'])->save();
            self::assertCount(2, Heard::$calls);
            self::assertNotSame('', $jwt);
        }

        public function test_a_hook_that_throws_undoes_the_change(): void
        {
            $user = $this->account();
            Heard::$refuses = 'TellOwner';
            $this->changePassword($user)->assertStatus(500);
            self::assertTrue(Hash::check('password', (string) $user->fresh()->password));
        }

        public function test_a_deleted_account_runs_its_hook_which_may_refuse(): void
        {
            $user = $this->account();
            Heard::$refuses = 'CloseAccount';
            $token = $user->createToken('api')->plainTextToken;
            $this->withToken($token)->deleteJson('/api/users/me', ['password' => 'password'])->assertStatus(500);
            self::assertNotNull($user->fresh());

            Heard::$refuses = null;
            Heard::$calls = [];
            $this->app['auth']->forgetGuards();
            $this->withToken($token)->deleteJson('/api/users/me', ['password' => 'password'])->assertOk();
            self::assertSame([['CloseAccount', ['id' => $user->id, 'email' => 'ada@example.test']]], Heard::$calls);
        }
    }
}
