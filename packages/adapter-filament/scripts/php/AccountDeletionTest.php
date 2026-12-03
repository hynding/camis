<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Comment;
use App\Models\Diary;
use App\Models\Locale;
use App\Models\Note;
use App\Models\Recipe;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * A user deleting their own account (the account-deletion fixture, issue #135): DELETE
 * /api/users/me removes, in one transaction, every row the user owns (a grant assigns its owner
 * from user.id), the user's sessions and tokens, then the user; another user's rows and rows nobody
 * owns stay, and a refusal leaves everything as it was. CI's account-deletion job copies this into
 * the scaffolded app's tests/Feature, once per database.
 */
class AccountDeletionTest extends TestCase
{
    use RefreshDatabase;

    /** The factory's password. */
    private const PASSWORD = 'password';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        Locale::create(['code' => 'fr', 'name' => 'French (fr)']);
    }

    private function account(string $username, string $role = 'authenticated', array $state = []): User
    {
        $user = User::factory()->create(['username' => $username, 'email' => "{$username}@example.test", ...$state]);
        $user->assignRole($role);

        return $user;
    }

    private function token(User $user): string
    {
        return $user->createToken('api')->plainTextToken;
    }

    /** @param array<string, mixed>|null $body */
    private function send(string $method, string $uri, ?string $token, ?array $body = null): TestResponse
    {
        $this->app['auth']->forgetGuards();
        // withToken() stays on the test case, so a request with none drops it.
        $request = $token === null ? $this->flushHeaders() : $this->withToken($token);

        return $request->json($method, '/api/'.$uri, $body ?? []);
    }

    /** @param array<string, mixed>|null $body */
    private function deleteMe(?string $token, ?array $body = ['password' => self::PASSWORD]): TestResponse
    {
        return $this->send('DELETE', 'users/me', $token, $body);
    }

    /** A note, a published diary (its draft and published rows) and a recipe in two locales: five rows. */
    private function ownRows(string $token): array
    {
        $note = $this->send('POST', 'notes', $token, ['data' => ['title' => 'Mine']])->assertCreated()->json('data.documentId');
        $diary = $this->send('POST', 'diaries', $token, ['data' => ['title' => 'Dear diary']])->assertCreated()->json('data.documentId');
        $recipe = $this->send('POST', 'recipes', $token, ['data' => ['title' => 'Soup']])->assertCreated()->json('data.documentId');
        // Its French row, as the admin's translation makes it: a document in two locales.
        $english = Recipe::query()->where('document_id', $recipe)->firstOrFail();
        Recipe::forceCreate(['title' => 'Soupe', 'locale' => 'fr', 'document_id' => $recipe, 'owner_id' => $english->owner_id]);

        return ['note' => $note, 'diary' => $diary, 'recipe' => $recipe];
    }

    private function openSession(User $user): void
    {
        DB::table('strapi_sessions')->insert([
            'session_id' => bin2hex(random_bytes(16)),
            'user_id' => $user->getKey(),
            'status' => 'active',
            'token_hash' => hash('sha256', 'secret'),
            'expires_at' => now()->addDay(),
            'absolute_expires_at' => now()->addMonth(),
            'created_at' => now(),
        ]);
    }

    private function assertKept(User $user, int $rows): void
    {
        $this->assertTrue(User::query()->whereKey($user->getKey())->exists());
        $owned = Note::query()->where('owner_id', $user->getKey())->count()
            + Diary::query()->where('owner_id', $user->getKey())->count()
            + Recipe::query()->where('owner_id', $user->getKey())->count();
        $this->assertSame($rows, $owned);
    }

    public function test_a_user_deletes_their_account_with_every_row_they_own_and_nothing_else(): void
    {
        $ada = $this->account('ada');
        $adaToken = $this->token($ada);
        $this->ownRows($adaToken);
        $this->openSession($ada);
        $bob = $this->account('bob');
        $bobToken = $this->token($bob);
        $bobs = $this->ownRows($bobToken);
        $this->openSession($bob);
        $adaDiary = Diary::query()->where('owner_id', $ada->getKey())->firstOrFail();
        // Nobody's row, written by bob, linking ada's diary: the link is set to null.
        $comment = Comment::create(['body' => 'Nice', 'author_id' => $bob->getKey(), 'diary_id' => $adaDiary->getKey()]);
        $this->assertKept($ada, 5);

        $this->deleteMe($adaToken)
            ->assertOk()
            ->assertJsonPath('id', $ada->getKey())
            ->assertJsonPath('username', 'ada')
            ->assertJsonPath('email', 'ada@example.test')
            ->assertJsonMissingPath('password');

        $this->assertFalse(User::query()->whereKey($ada->getKey())->exists());
        $this->assertSame(0, DB::table('personal_access_tokens')->where('tokenable_id', $ada->getKey())->count());
        $this->assertSame(0, DB::table('strapi_sessions')->where('user_id', $ada->getKey())->count());
        $this->assertSame(0, DB::table('model_has_roles')->where('model_id', $ada->getKey())->where('model_type', User::class)->count());
        $this->assertSame(0, Note::query()->where('owner_id', $ada->getKey())->count());
        $this->assertSame(0, Diary::query()->where('owner_id', $ada->getKey())->count());
        $this->assertSame(0, Recipe::query()->where('owner_id', $ada->getKey())->count());
        // Bob's rows, sessions and tokens, and the rows nobody owns, stay.
        $this->assertKept($bob, 5);
        $this->assertSame(1, DB::table('strapi_sessions')->where('user_id', $bob->getKey())->count());
        $this->send('GET', "notes/{$bobs['note']}", $bobToken)->assertOk();
        $this->assertNull($comment->fresh()->diary_id);
        $this->assertSame('Nice', $comment->fresh()->body);
        // The deleted account's token no longer signs in.
        $this->send('GET', 'users/me', $adaToken)->assertUnauthorized();
    }

    public function test_without_a_session_nothing_is_deleted(): void
    {
        $ada = $this->account('ada');
        $this->ownRows($this->token($ada));

        // As GET /users/me answers it, and Strapi: the public role holds no such action.
        $this->deleteMe(null)->assertForbidden()->assertJsonPath('error.name', 'ForbiddenError');
        $this->assertKept($ada, 5);
    }

    public function test_a_blocked_or_unconfirmed_account_is_refused_as_every_session_route_refuses_it(): void
    {
        $blocked = $this->account('blocked', 'authenticated', ['blocked' => true]);
        $this->deleteMe($this->token($blocked))->assertUnauthorized()->assertJsonPath('error.message', 'Invalid credentials');
        $this->assertTrue(User::query()->whereKey($blocked->getKey())->exists());

        config(['camis.users_permissions.advanced.email_confirmation' => true]);
        $pending = $this->account('pending', 'authenticated', ['confirmed' => false]);
        $this->deleteMe($this->token($pending))->assertUnauthorized()->assertJsonPath('error.message', 'Invalid credentials');
        $this->assertTrue(User::query()->whereKey($pending->getKey())->exists());
    }

    public function test_a_missing_or_wrong_password_is_refused_alike(): void
    {
        $ada = $this->account('ada');
        $token = $this->token($ada);
        $this->ownRows($token);

        foreach ([null, [], ['password' => 'wrong'], ['password' => ['password']], ['password' => 12345678]] as $body) {
            $this->deleteMe($token, $body)
                ->assertStatus(400)
                ->assertJsonPath('error.name', 'ValidationError')
                ->assertJsonPath('error.message', 'The provided current password is invalid');
        }
        $this->assertKept($ada, 5);
    }

    public function test_the_password_is_not_asked_when_the_project_turns_it_off(): void
    {
        config(['camis.users_permissions.account_deletion.require_password' => false]);
        $ada = $this->account('ada');

        $this->deleteMe($this->token($ada), null)->assertOk()->assertJsonPath('username', 'ada');
        $this->assertFalse(User::query()->whereKey($ada->getKey())->exists());
    }

    public function test_a_body_that_is_not_json_is_refused_unread(): void
    {
        $ada = $this->account('ada');
        $this->app['auth']->forgetGuards();

        $this->withToken($this->token($ada))
            ->call('DELETE', '/api/users/me', ['password' => self::PASSWORD], [], [], ['CONTENT_TYPE' => 'application/x-www-form-urlencoded', 'HTTP_ACCEPT' => 'application/json'])
            ->assertStatus(415);
        $this->assertTrue(User::query()->whereKey($ada->getKey())->exists());
    }

    public function test_it_is_throttled_per_account(): void
    {
        config(['camis.auth_throttle_per_minute' => 2]);
        $ada = $this->account('ada');
        $token = $this->token($ada);
        $bob = $this->account('bob');

        $this->deleteMe($token, ['password' => 'wrong'])->assertStatus(400);
        $this->deleteMe($token, ['password' => 'wrong'])->assertStatus(400);
        $this->deleteMe($token)->assertStatus(429)->assertJsonPath('error.name', 'RateLimitError')->assertHeader('Retry-After');
        $this->assertTrue(User::query()->whereKey($ada->getKey())->exists());
        // Another account keeps its own turns.
        $this->deleteMe($this->token($bob))->assertOk();
    }

    public function test_a_key_that_refuses_the_delete_leaves_everything_as_it_was(): void
    {
        $ada = $this->account('ada');
        $token = $this->token($ada);
        $this->ownRows($token);
        $this->openSession($ada);
        $note = Note::query()->where('owner_id', $ada->getKey())->firstOrFail();
        // A plain type's key restricts: this comment refuses the note's delete.
        Comment::create(['body' => 'Pinned', 'note_id' => $note->getKey()]);

        // As the content API answers a key its delete breaks.
        $this->deleteMe($token)->assertStatus(400)->assertJsonPath('error.message', 'Validation failed');

        $this->assertKept($ada, 5);
        $this->assertSame(1, DB::table('strapi_sessions')->where('user_id', $ada->getKey())->count());
        $this->assertSame(1, DB::table('personal_access_tokens')->where('tokenable_id', $ada->getKey())->count());
        $this->send('GET', 'users/me', $token)->assertOk();
    }

    /**
     * A comment naming ada as its author is nobody's row (no grant assigns its author), so it is not
     * deleted, and its key to the user restricts as it restricts an administrator's delete.
     */
    public function test_a_row_naming_the_user_through_a_relation_no_grant_assigns_refuses_the_delete(): void
    {
        $ada = $this->account('ada');
        $token = $this->token($ada);
        $this->ownRows($token);
        $comment = Comment::create(['body' => 'Hello', 'author_id' => $ada->getKey()]);

        // As the content API answers a key its delete breaks.
        $this->deleteMe($token)->assertStatus(400)->assertJsonPath('error.message', 'Validation failed');

        $this->assertKept($ada, 5);
        $this->assertSame($ada->getKey(), (int) $comment->fresh()->author_id);
    }

    public function test_a_refresh_cookie_sent_with_it_is_cleared(): void
    {
        $ada = $this->account('ada');
        $this->app['auth']->forgetGuards();

        $this->withToken($this->token($ada))
            ->withHeader('x-strapi-refresh-cookie', 'httpOnly')
            ->deleteJson('/api/users/me', ['password' => self::PASSWORD])
            ->assertOk()
            ->assertCookieExpired('strapi_up_refresh', false);
    }

    public function test_an_administrator_deletes_a_user_who_owns_rows_with_those_rows(): void
    {
        $ada = $this->account('ada');
        $this->ownRows($this->token($ada));
        $bob = $this->account('bob');
        $this->ownRows($this->token($bob));
        $manager = $this->account('manager', 'manager');

        $this->send('DELETE', "users/{$ada->getKey()}", $this->token($manager))->assertOk()->assertJsonPath('username', 'ada');

        $this->assertFalse(User::query()->whereKey($ada->getKey())->exists());
        $this->assertSame(0, Note::query()->where('owner_id', $ada->getKey())->count());
        $this->assertKept($bob, 5);
    }

    public function test_one_user_cannot_delete_another_through_it(): void
    {
        $ada = $this->account('ada');
        $bob = $this->account('bob');
        $this->ownRows($this->token($bob));

        // An id in the body or the query is never read: only the session's own account goes.
        $this->send('DELETE', "users/me?id={$bob->getKey()}", $this->token($ada), ['password' => self::PASSWORD, 'id' => $bob->getKey()])
            ->assertOk()->assertJsonPath('username', 'ada');
        $this->assertKept($bob, 5);
        // Nor may a session's own role delete another account by id.
        $carol = $this->account('carol');
        $this->send('DELETE', "users/{$bob->getKey()}", $this->token($carol))->assertForbidden();
        $this->assertKept($bob, 5);
    }
}
