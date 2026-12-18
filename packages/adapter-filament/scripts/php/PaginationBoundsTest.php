<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Property;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * A page, a page size, a start or a limit past what an integer holds (the relation-conditions
 * fixture's properties): the offset a page asks for saturates at the largest integer, as a start
 * past it already does, so the list answers an empty page, never a 500, on every database. A
 * default or largest page size the environment sets that no page could use (zero, negative or no
 * number) is Strapi's own default instead, and a default above the largest is held to it. CI's
 * relation-conditions job copies this into the scaffolded app's tests/Feature, once per database.
 */
class PaginationBoundsTest extends TestCase
{
    use RefreshDatabase;

    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $user = User::factory()->create(['username' => 'alice', 'email' => 'alice@example.test']);
        $user->assignRole('authenticated');
        $this->token = $user->createToken('api')->plainTextToken;
        Property::forceCreate(['name' => 'Alice House', 'owner_id' => $user->id]);
    }

    /** @return array<string, mixed> */
    private function page(string $query): array
    {
        return $this->withToken($this->token)->getJson('/api/properties?'.$query)->assertOk()->json();
    }

    public function test_a_page_past_the_largest_offset_is_an_empty_page(): void
    {
        foreach (['99999999999999999999', '9223372036854775807', '9223372036854775806', '368934881474191034'] as $page) {
            $answer = $this->page("pagination[page]={$page}");
            $this->assertSame([], $answer['data'], $page);
            $this->assertSame(25, $answer['meta']['pagination']['pageSize'], $page);
            $this->assertSame(1, $answer['meta']['pagination']['total'], $page);
        }
        $answer = $this->page('pagination[page]=99999999999999999999&pagination[pageSize]=100');
        $this->assertSame([], $answer['data']);
        $this->assertSame(100, $answer['meta']['pagination']['pageSize']);
    }

    public function test_a_start_a_limit_or_a_page_size_past_an_integer_is_held_to_its_bounds(): void
    {
        $this->assertSame([], $this->page('pagination[start]=99999999999999999999')['data']);
        $this->assertCount(1, $this->page('pagination[limit]=99999999999999999999')['data']);
        $this->assertSame(100, $this->page('pagination[pageSize]=99999999999999999999')['meta']['pagination']['pageSize']);
        $this->assertCount(1, $this->page('pagination[page]=1')['data']);
        // A page below the first is the first, however far below.
        $this->assertCount(1, $this->page('pagination[page]=-99999999999999999999')['data']);
    }

    public function test_a_default_or_largest_page_size_no_page_could_use_is_strapis_own_default(): void
    {
        foreach ([0, -1, 'none', '2.5', ''] as $set) {
            config(['camis.rest.default_limit' => $set, 'camis.rest.max_limit' => 100]);
            $this->assertSame(25, $this->page('')['meta']['pagination']['pageSize'], var_export($set, true));
            $this->assertSame(25, $this->page('pagination[page]=2')['meta']['pagination']['pageSize'], var_export($set, true));
            $this->assertSame([], $this->page('pagination[page]=2')['data'], var_export($set, true));
        }
        foreach (['none', '2.5', ''] as $set) {
            config(['camis.rest.default_limit' => 25, 'camis.rest.max_limit' => $set]);
            $this->assertSame(100, $this->page('pagination[pageSize]=1000')['meta']['pagination']['pageSize'], var_export($set, true));
        }
        // 0 or a negative number is no cap, as Strapi reads it and as earlier versions did.
        foreach ([0, -1, '-3'] as $set) {
            config(['camis.rest.default_limit' => 25, 'camis.rest.max_limit' => $set]);
            $this->assertSame(1000, $this->page('pagination[pageSize]=1000')['meta']['pagination']['pageSize'], var_export($set, true));
        }
        // A default above the largest is held to it.
        config(['camis.rest.default_limit' => 50, 'camis.rest.max_limit' => 10]);
        $this->assertSame(10, $this->page('')['meta']['pagination']['pageSize']);
        $this->assertSame(10, $this->page('pagination[page]=3')['meta']['pagination']['pageSize']);
    }
}
