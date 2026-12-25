<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use App\Support\StrapiSessions;
use Illuminate\Database\Events\QueryExecuted;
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

    private static function changedElsewhere(string $password = self::NEW, string $username = 'ada'): void
    {
        self::account($username)->forceFill(['password' => password_hash($password, PASSWORD_BCRYPT, ['cost' => 4])])->save();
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

    /** Runs $work once, as the $nth account of what follows is read. */
    private static function asAccountIsRead(int $nth, \Closure $work): void
    {
        User::retrieved(function () use (&$nth, $work): void {
            if (--$nth === 0) {
                $work();
            }
        });
    }

    /**
     * What a session asks for its own account, each once the session has been taken: the change of
     * the password that ends it commits before the write.
     *
     * @return array<string, array{\Closure(self, User): TestResponse, int}>
     */
    public static function writesOfOnesOwn(): array
    {
        $edit = fn (array $body): \Closure => fn (self $test, User $user) => $test->putJson("/api/users/{$user->id}", $body);

        return [
            'an edit of the password' => [$edit(['password' => 'the intruders']), 2],
            'an edit of the address' => [$edit(['email' => 'intruder@example.test']), 2],
            'an edit of neither' => [$edit(['username' => 'intruder', 'blocked' => true]), 2],
            'its deletion by id' => [fn (self $test, User $user) => $test->deleteJson("/api/users/{$user->id}"), 2],
            'its deletion' => [fn (self $test) => $test->deleteJson('/api/users/me'), 1],
        ];
    }

    #[DataProvider('writesOfOnesOwn')]
    public function test_a_request_whose_session_ended_writes_nothing_of_its_account(\Closure $write, int $reads): void
    {
        config(['camis.users_permissions.account_deletion.require_password' => false]);
        $user = $this->register();
        foreach (['user.read', 'user.update', 'user.delete'] as $permission) {
            \Spatie\Permission\Models\Permission::findOrCreate($permission);
            $user->givePermissionTo($permission);
        }
        $jwt = (string) $this->signIn()->json('jwt');
        $this->freshRequest();
        $this->withToken($jwt);
        self::asAccountIsRead($reads, fn () => self::changedElsewhere());

        $write($this, $user)->assertStatus(401);

        self::assertSame(['ada@example.test', false], [self::account()->email, (bool) self::account()->blocked]);
        $this->signIn('ada', self::NEW)->assertOk();
    }

    /** A project whose API takes the browser's session (Sanctum's stateful one) has no token to look for. */
    public function test_a_browser_session_writes_nothing_of_its_account_once_the_password_changed(): void
    {
        $user = $this->administrator();
        $this->freshRequest();
        $this->actingAs($user->fresh())->putJson("/api/users/{$user->id}", ['username' => 'rooted'])->assertOk();
        $this->freshRequest();
        $this->actingAs($user->fresh());
        self::asAccountIsRead(1, fn () => self::changedElsewhere(username: 'rooted'));

        // As Strapi answers a request that brings no token.
        $this->putJson("/api/users/{$user->id}", ['password' => 'the intruders'])->assertStatus(403);

        $this->signIn('rooted', self::NEW)->assertOk();
    }

    /** What an ended session of its own is refused is its own account: the request was let in before. */
    public function test_an_administrators_write_of_another_account_goes_on_as_either_sessions_end(): void
    {
        $user = $this->register();
        $this->administrator();
        foreach (['root', 'ada'] as $changed) {
            $jwt = (string) $this->signIn('root', $changed === 'root' ? self::OLD : self::NEW)->json('jwt');
            $this->freshRequest();
            $this->withToken($jwt);
            $pending = true;
            User::retrieved(function (User $read) use (&$pending, $user, $changed): void {
                if ($pending && $read->is($user)) {
                    $pending = false;
                    self::changedElsewhere(username: $changed);
                }
            });
            $this->putJson("/api/users/{$user->id}", ['blocked' => $changed === 'root'])->assertOk();
            self::assertFalse($pending);
            self::assertSame($changed === 'root', (bool) self::account()->blocked);
        }
    }

    /** The account first, as a change locks it, and then its token: the other way round the two would meet. */
    public function test_a_write_of_an_account_locks_it_before_the_token_that_asks(): void
    {
        if (DB::connection()->getDriverName() === 'sqlite') {
            self::markTestSkipped('SQLite has no row locks');
        }
        $user = $this->administrator();
        $jwt = (string) $this->signIn('root')->json('jwt');
        $this->freshRequest();
        $locked = [];
        DB::listen(function (QueryExecuted $query) use (&$locked): void {
            if (preg_match('/ from .(\w+). .*for update\b/', $query->sql, $table) === 1) {
                $locked[] = $table[1];
            }
        });

        $this->withToken($jwt)->putJson("/api/users/{$user->id}", ['username' => 'rooted'])->assertOk();

        self::assertSame(['users', 'personal_access_tokens'], array_slice($locked, 0, 2));
    }

    public function test_a_session_goes_on_writing_its_own_account_until_it_ends(): void
    {
        $user = $this->administrator();
        $jwt = (string) $this->signIn('root')->json('jwt');
        $this->withToken($jwt)->putJson("/api/users/{$user->id}", ['username' => 'rooted'])->assertOk();
        $this->freshRequest();
        $this->withToken($jwt)->putJson("/api/users/{$user->id}", ['password' => self::NEW])->assertOk();
        $this->freshRequest();
        $this->withToken($jwt)->putJson("/api/users/{$user->id}", ['password' => 'again'])->assertStatus(401);
    }

    private function confirmOverGraphql(string $code): TestResponse
    {
        $this->freshRequest();

        return $this->postJson('/graphql', ['query' => "mutation { emailConfirmation(confirmation: \"{$code}\") { jwt user { username } } }"]);
    }

    public function test_a_confirmation_over_graphql_signs_in_whoever_held_the_code_once(): void
    {
        $user = $this->register();
        $user->forceFill(['confirmed' => false, 'confirmation_token' => 'a-code'])->save();
        self::assertTrue($this->accepted((string) $this->confirmOverGraphql('a-code')->json('data.emailConfirmation.jwt')));
        self::assertTrue((bool) self::account()->confirmed);
        self::assertNull($this->confirmOverGraphql('a-code')->json('data.emailConfirmation.jwt'));
    }

    public function test_two_requests_with_one_confirmation_code_sign_in_once(): void
    {
        $user = $this->register();
        $user->forceFill(['confirmed' => false, 'confirmation_token' => 'a-code'])->save();
        $tokens = $user->tokens()->count();
        // The other request, between this one's lookup of the code and its write.
        self::asAccountIsRead(1, fn () => DB::table('users')->where('id', $user->id)->update(['confirmed' => true, 'confirmation_token' => null]));

        self::assertNull($this->confirmOverGraphql('a-code')->json('data.emailConfirmation.jwt'));
        self::assertSame($tokens, $user->tokens()->count());
    }

    /** @return iterable<string, array{string}> */
    public static function confirmations(): iterable
    {
        yield 'as the code is read' => ['retrieved'];
        yield 'once it is written' => ['committed'];
    }

    #[DataProvider('confirmations')]
    public function test_a_confirmation_over_graphql_leaves_no_session_a_change_did_not_end(string $when): void
    {
        $user = $this->register();
        $this->signIn();
        $user->forceFill(['confirmed' => false, 'confirmation_token' => 'a-code'])->save();
        $before = $user->tokens()->count();
        $pending = true;
        $change = function () use (&$pending): void {
            if ($pending) {
                $pending = false;
                self::account()->forceFill(['email' => 'moved@example.test'])->save();
            }
        };
        if ($when === 'retrieved') {
            self::asAccountIsRead(1, $change);
        } else {
            // Another request finds the row free once the outermost transaction of the write is over.
            $level = DB::transactionLevel();
            \Illuminate\Support\Facades\Event::listen(\Illuminate\Database\Events\TransactionCommitted::class, function ($event) use ($level, $change, $user): void {
                if ($event->connection->transactionLevel() <= $level && (bool) DB::table('users')->where('id', $user->id)->value('confirmed')) {
                    $change();
                }
            });
        }

        $jwt = $this->confirmOverGraphql('a-code')->json('data.emailConfirmation.jwt');

        self::assertFalse($pending);
        self::assertGreaterThan(0, $before);
        self::assertSame(0, self::account()->tokens()->count());
        self::assertTrue($jwt === null || ! $this->accepted($jwt));
    }

    public function test_a_save_outside_a_transaction_ends_the_sessions_before_it_is_seen(): void
    {
        $user = $this->register();
        $this->signIn()->assertOk();
        $user->forceFill(['reset_password_token' => 'a-code'])->save();
        $left = null;
        DB::connection()->beforeExecuting(function (string $sql) use (&$left, $user): void {
            if ($left === null && preg_match('/^update .users. set .password. = /', $sql) === 1) {
                $left = [];
                $left = [$user->tokens()->count(), DB::table('users')->where('id', $user->id)->value('reset_password_token')];
            }
        });

        self::changedElsewhere();

        self::assertSame([0, null], $left);
    }

    public function test_a_save_outside_a_transaction_ends_what_was_issued_until_it_was_seen(): void
    {
        $user = $this->register();
        $pending = true;
        // After the listener of camis's own, and so between what it ends and the write.
        User::updating(function (User $saved) use (&$pending, $user): void {
            if ($pending && $saved->isDirty('password')) {
                $pending = false;
                $user->createToken('issued on the old password');
                DB::table('users')->where('id', $user->id)->update(['reset_password_token' => 'a-code']);
            }
        });

        self::changedElsewhere();

        self::assertFalse($pending);
        self::assertSame(0, $user->tokens()->count());
        self::assertNull(self::account()->reset_password_token);
    }

    public function test_a_deleted_account_leaves_no_token(): void
    {
        $user = $this->register();
        $this->signIn()->assertOk();
        $user->fresh()->delete();
        self::assertSame(0, DB::table('personal_access_tokens')->count());
    }
}
