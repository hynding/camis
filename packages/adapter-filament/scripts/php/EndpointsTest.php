<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Hooks\Contracts\MemoAuditMiddleware;
use App\Hooks\Contracts\MemoCountEndpoint;
use App\Hooks\Contracts\MemoPinEndpoint;
use App\Hooks\MemoAudit;
use App\Hooks\MemoCount;
use App\Hooks\MemoPin;
use App\Models\Memo;
use App\Models\User;
use App\Support\StrapiApiTokens;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Tests\TestCase;

/**
 * IR endpoints, Strapi's custom routes (the author-role fixture's MemoPin, which the authenticated
 * role lists, and the public MemoCount): the route reaches its hand-written handler with the path's
 * params, only for a role that lists it, and a public one for anyone; MemoPin's middleware
 * (MemoAudit) wraps its handler once the role is checked. CI's author-role job copies this into
 * tests/Feature.
 */
class EndpointsTest extends TestCase
{
    use RefreshDatabase;

    /** What reached the middleware and the handler, in order. */
    public static array $reached = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        // The handlers a project writes in place of the seeded ones.
        self::$reached = [];
        $this->app->bind(MemoAudit::class, fn () => new class implements MemoAuditMiddleware {
            public function handle(Request $request, Closure $next): Response
            {
                EndpointsTest::$reached[] = 'middleware';
                if ($request->header('X-Refuse') !== null) {
                    return response()->json(['refused' => true], 409);
                }
                $response = $next($request);
                $response->headers->set('X-Memo-Audit', 'seen');

                return $response;
            }
        });
        $this->app->bind(MemoPin::class, fn () => new class implements MemoPinEndpoint {
            public function handle(Request $request): mixed
            {
                EndpointsTest::$reached[] = 'handler';
                if ($request->header('X-Validate') !== null) {
                    $request->validate(['title' => ['required', 'string'], 'tags' => ['array'], 'tags.*' => ['integer']]);
                }

                return ['data' => ['pinned' => $request->route('id'), 'by' => $request->user()?->username]];
            }
        });
        $this->app->bind(MemoCount::class, fn () => new class implements MemoCountEndpoint {
            public function handle(Request $request): mixed
            {
                return ['data' => Memo::count()];
            }
        });
    }

    /** A request with this bearer alone, as a client of the API sends it. */
    private function asClient(string $key): static
    {
        $this->app['auth']->forgetGuards();

        return $this->withHeader('Authorization', 'Bearer '.$key);
    }

    private function jwt(string $role): string
    {
        $user = User::factory()->create(['username' => $role]);
        $user->assignRole($role);

        return $user->createToken('api')->plainTextToken;
    }

    public function test_a_role_that_lists_an_endpoint_reaches_its_handler_with_the_path_s_params(): void
    {
        $this->asClient($this->jwt('authenticated'))->postJson('/api/memos/abc/pin')
            ->assertOk()->assertExactJson(['data' => ['pinned' => 'abc', 'by' => 'authenticated']]);
    }

    public function test_a_caller_whose_role_does_not_list_it_is_refused(): void
    {
        $this->assertContains($this->postJson('/api/memos/abc/pin')->status(), [401, 403]);
        \Spatie\Permission\Models\Role::findOrCreate('reader');
        $this->asClient($this->jwt('reader'))->postJson('/api/memos/abc/pin')
            ->assertForbidden()->assertJsonPath('error.name', 'ForbiddenError');
    }

    public function test_a_full_access_token_calls_it_and_a_read_only_one_does_not(): void
    {
        $full = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access']);
        $this->asClient($full['accessKey'])->postJson('/api/memos/abc/pin')->assertOk();
        $read = StrapiApiTokens::create(['name' => 'read', 'type' => 'read-only']);
        $this->asClient($read['accessKey'])->postJson('/api/memos/abc/pin')->assertForbidden();
    }

    public function test_anyone_calls_a_public_endpoint_and_it_is_not_taken_for_a_memo_s_key(): void
    {
        Memo::create(['title' => 'One']);
        $this->getJson('/api/memos/count')->assertOk()->assertExactJson(['data' => 1]);
        $this->asClient('not-a-token')->getJson('/api/memos/count')->assertOk();
    }

    public function test_an_endpoint_s_middleware_wraps_its_handler(): void
    {
        $this->asClient($this->jwt('authenticated'))->postJson('/api/memos/abc/pin')
            ->assertOk()->assertHeader('X-Memo-Audit', 'seen')
            ->assertExactJson(['data' => ['pinned' => 'abc', 'by' => 'authenticated']]);
        $this->assertSame(['middleware', 'handler'], self::$reached);
    }

    public function test_an_endpoint_s_middleware_may_answer_in_place_of_its_handler(): void
    {
        $this->asClient($this->jwt('authenticated'))->withHeader('X-Refuse', '1')
            ->postJson('/api/memos/abc/pin')->assertStatus(409)->assertExactJson(['refused' => true]);
        $this->assertSame(['middleware'], self::$reached);
    }

    public function test_a_caller_whose_role_does_not_list_it_never_reaches_its_middleware(): void
    {
        $this->assertContains($this->postJson('/api/memos/abc/pin')->status(), [401, 403]);
        \Spatie\Permission\Models\Role::findOrCreate('reader');
        $this->asClient($this->jwt('reader'))->postJson('/api/memos/abc/pin')->assertForbidden();
        $this->assertSame([], self::$reached);
    }

    // Strapi answers a path it has no route for with a 404 whatever the method; Laravel's GET-only
    // fallback made any other method a 405 naming the supported ones.
    public function test_a_path_with_no_route_is_a_404_for_every_method(): void
    {
        foreach (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as $method) {
            $this->json($method, '/api/memos/1/no-such-thing')->assertNotFound()->assertJsonPath('error.status', 404);
        }
    }

    public function test_a_handler_s_validation_errors_answer_field_by_field_in_strapi_s_shape(): void
    {
        $this->asClient($this->jwt('authenticated'))->withHeader('X-Validate', '1')
            ->postJson('/api/memos/abc/pin', ['tags' => [1, 'two']])
            ->assertStatus(400)
            ->assertJsonPath('data', null)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', 'The title field is required.')
            ->assertJsonPath('error.details.errors', [
                ['path' => ['title'], 'message' => 'The title field is required.', 'name' => 'ValidationError'],
                ['path' => ['tags', '1'], 'message' => 'The tags.1 field must be an integer.', 'name' => 'ValidationError'],
            ]);
    }

    public function test_a_throttle_per_account_gives_each_account_its_own_budget(): void
    {
        config(['camis-endpoints.MemoPin.throttle_per_minute' => 2]);
        $ann = $this->jwt('authenticated');
        $this->asClient($ann)->postJson('/api/memos/abc/pin')->assertOk();
        $this->asClient($ann)->postJson('/api/memos/abc/pin')->assertOk();
        $this->asClient($ann)->postJson('/api/memos/abc/pin')->assertStatus(429)->assertJsonPath('error.name', 'RateLimitError');

        $bob = User::factory()->create(['username' => 'bob']);
        $bob->assignRole('authenticated');
        // The same address, another account: a school's pupils share one.
        $this->asClient($bob->createToken('api')->plainTextToken)->postJson('/api/memos/abc/pin')->assertOk();
    }

    public function test_a_throttle_per_account_counts_a_caller_without_one_by_address(): void
    {
        // A public endpoint's caller is never signed in.
        config(['camis-endpoints.MemoTally.throttle_per' => 'account', 'camis-endpoints.MemoTally.throttle_per_minute' => 1]);
        $this->getJson('/api/memos/x/tally')->assertOk();
        $this->getJson('/api/memos/x/tally')->assertStatus(429);
    }
}
