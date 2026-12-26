<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Properties\Pages\EditProperty;
use App\Models\AdminUser;
use App\Models\Agenda;
use App\Models\Event;
use App\Models\Plaque;
use App\Models\Property;
use App\Models\User;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiApiTokens;
use App\Support\StrapiMcpServer;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * The inverse-writes fixture (scripts/overlay.ts --bundle inverse-writes): every account reads each
 * event, plaque and agenda, but updates an event or a plaque only at a property it owns, and no
 * agenda. A link written from the side that holds no key (a property's events and plaque, an
 * event's agendas) moves rows of the other type: it is an update of each, checked before the write
 * and as written, on the REST API (GraphQL writes through the same controllers) and the MCP tools.
 */
class InverseWritesTest extends TestCase
{
    use RefreshDatabase;

    private User $alice;

    private User $bob;

    /** @var array<string, Property> */
    private array $properties = [];

    /** @var array<string, Event> */
    private array $events = [];

    /** @var array<string, Plaque> */
    private array $plaques = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->alice = $this->account('alice');
        $this->bob = $this->account('bob');
        foreach (['alice' => 'Alice House', 'cottage' => 'Alice Cottage', 'barn' => 'Alice Barn', 'bob' => 'Bob House'] as $key => $name) {
            $owner = $key === 'bob' ? $this->bob : $this->alice;
            $this->properties[$key] = Property::forceCreate(['name' => $name, 'owner_id' => $owner->id]);
        }
        foreach (['alice', 'cottage', 'bob'] as $key) {
            $this->events[$key] = Event::forceCreate(['title' => "{$key} open day", 'property_id' => $this->properties[$key]->id]);
            $this->plaques[$key] = Plaque::forceCreate(['text' => "{$key} plaque", 'property_id' => $this->properties[$key]->id]);
        }
        $this->events['none'] = Event::forceCreate(['title' => 'nowhere', 'property_id' => null]);
    }

    private function account(string $name): User
    {
        $user = User::factory()->create(['username' => $name, 'email' => "{$name}@example.test"]);
        $user->assignRole('authenticated');

        return $user;
    }

    private function as(User $user, string $method, string $uri, array $data): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken($user->createToken('api')->plainTextToken)->json($method, '/api/'.$uri, ['data' => $data]);
    }

    /** @return array<string, int|null> where each event and plaque is now */
    private function where(): array
    {
        $at = [];
        foreach ([...array_map(fn (Event $e) => ['event', $e], $this->events), ...array_map(fn (Plaque $p) => ['plaque', $p], $this->plaques)] as $key => [$kind, $row]) {
            $at["{$kind}:{$row->getKey()}"] = $row->newQuery()->whereKey($row->getKey())->value('property_id');
        }

        return $at;
    }

    private static function assertForbidden(TestResponse $response, string $what): void
    {
        $response->assertStatus(403);
        self::assertSame(['status' => 403, 'name' => 'ForbiddenError', 'message' => 'Forbidden'], array_intersect_key((array) $response->json('error'), ['status' => 1, 'name' => 1, 'message' => 1]), $what);
    }

    private function house(string $key): string
    {
        return 'properties/'.$this->properties[$key]->document_id;
    }

    private function doc(string $key): string
    {
        return $this->events[$key]->document_id;
    }

    public function test_an_inverse_write_moves_only_events_the_account_may_update_before_and_after(): void
    {
        $this->as($this->alice, 'GET', 'events/'.$this->doc('bob'), [])->assertOk();
        $before = $this->where();
        foreach ([
            'connect an event it may not update' => ['events' => ['connect' => [$this->doc('bob')]]],
            'connect an event at no property' => ['events' => ['connect' => [$this->doc('none')]]],
            'set a list holding one it may not update' => ['events' => ['set' => [$this->doc('alice'), $this->doc('bob')]]],
            'a plain list holding one it may not update' => ['events' => [$this->doc('alice'), $this->doc('bob')]],
            'disconnect its own (left at no property)' => ['events' => ['disconnect' => [$this->doc('alice')]]],
            'set none (its own left at no property)' => ['events' => ['set' => []]],
            'a plain empty list' => ['events' => []],
        ] as $what => $data) {
            self::assertForbidden($this->as($this->alice, 'PUT', $this->house('alice'), ['name' => 'Renamed'] + $data), $what);
            $this->assertSame($before, $this->where(), "{$what}: nothing moved");
            $this->assertSame('Alice House', $this->properties['alice']->fresh()->name, "{$what}: nothing written");
        }

        $count = Property::query()->count();
        self::assertForbidden($this->as($this->alice, 'POST', 'properties', ['name' => 'New', 'events' => ['connect' => [$this->doc('bob')]]]), 'create with a connect');
        $this->assertSame($count, Property::query()->count(), 'no property made');
        $this->assertSame($before, $this->where());

        // Its own events, still at its own properties: moved.
        $this->as($this->alice, 'PUT', $this->house('alice'), ['events' => ['connect' => [$this->doc('cottage')]]])->assertOk();
        $this->assertSame($this->properties['alice']->id, (int) $this->events['cottage']->fresh()->property_id);
        $this->as($this->alice, 'PUT', $this->house('alice'), ['events' => ['set' => [$this->doc('alice'), $this->doc('cottage')]]])->assertOk();
        $made = $this->as($this->alice, 'POST', 'properties', ['name' => 'Annex', 'events' => ['connect' => [$this->doc('cottage')]]])->assertCreated();
        $this->assertSame((int) Property::query()->where('document_id', $made->json('data.documentId'))->value('id'), (int) $this->events['cottage']->fresh()->property_id);
    }

    public function test_a_one_to_one_written_from_its_inverse_checks_the_plaque_it_takes_and_the_one_it_displaces(): void
    {
        $before = $this->where();
        self::assertForbidden($this->as($this->alice, 'PUT', $this->house('alice'), ['plaque' => $this->plaques['bob']->document_id]), "another's plaque");
        // The cottage's plaque the account may update, but Alice House's own would be left at none.
        self::assertForbidden($this->as($this->alice, 'PUT', $this->house('alice'), ['plaque' => ['connect' => [$this->plaques['cottage']->document_id]]]), 'a displaced plaque');
        $this->assertSame($before, $this->where());

        $this->as($this->alice, 'PUT', $this->house('barn'), ['plaque' => ['connect' => [$this->plaques['cottage']->document_id]]])->assertOk();
        $this->assertSame($this->properties['barn']->id, (int) $this->plaques['cottage']->fresh()->property_id);
    }

    public function test_a_many_to_many_written_from_its_inverse_is_an_update_of_each_agenda_it_links(): void
    {
        $agenda = Agenda::forceCreate(['title' => 'week']);
        $this->as($this->alice, 'PUT', 'events/'.$this->doc('alice'), ['title' => 'alice open day'])->assertOk();
        self::assertForbidden($this->as($this->alice, 'PUT', 'events/'.$this->doc('alice'), ['agendas' => ['connect' => [$agenda->document_id]]]), 'no agenda update');
        $this->assertSame([], $agenda->events()->pluck('events.id')->all());
        $agenda->events()->attach($this->events['alice']->id);
        self::assertForbidden($this->as($this->alice, 'PUT', 'events/'.$this->doc('alice'), ['agendas' => ['set' => []]]), 'an unlink is an update too');
        $this->assertSame([$this->events['alice']->id], array_map('intval', $agenda->events()->pluck('events.id')->all()));
    }

    /**
     * An API token stands for no account, so none of its rows decide: a custom one is refused every
     * inverse, whatever its scopes (DEPLOY.md, "API tokens"), and a full-access one writes any.
     */
    public function test_a_custom_token_writes_no_inverse_and_a_full_access_one_any(): void
    {
        $scopes = [];
        foreach (['property', 'event', 'plaque', 'agenda'] as $type) {
            foreach (['find', 'findOne', 'create', 'update', 'delete'] as $action) {
                $scopes[] = "api::{$type}.{$type}.{$action}";
            }
        }
        $custom = StrapiApiTokens::create(['name' => 'custom', 'type' => 'custom', 'permissions' => $scopes])['accessKey'];
        $full = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'];
        $agenda = Agenda::forceCreate(['title' => 'week']);
        $put = function (string $key, string $uri, array $data): TestResponse {
            $this->app['auth']->forgetGuards();

            return $this->withToken($key)->json('PUT', '/api/'.$uri, ['data' => $data]);
        };
        $before = $this->where();
        $put($custom, $this->house('alice'), ['name' => 'Alice House'])->assertOk();
        foreach ([
            [$this->house('alice'), ['events' => ['connect' => [$this->doc('bob')]]]],
            [$this->house('alice'), ['events' => ['set' => []]]],
            [$this->house('barn'), ['plaque' => $this->plaques['bob']->document_id]],
            ['events/'.$this->doc('alice'), ['agendas' => ['connect' => [$agenda->document_id]]]],
        ] as [$uri, $data]) {
            self::assertForbidden($put($custom, $uri, $data), (string) json_encode($data));
        }
        $this->assertSame($before, $this->where());
        $this->assertSame([], $agenda->events()->pluck('events.id')->all());

        // From the side that moves it is an update of that entry alone, which its scopes name.
        $put($custom, 'events/'.$this->doc('none'), ['property' => $this->properties['barn']->document_id])->assertOk();
        $this->assertSame($this->properties['barn']->id, (int) $this->events['none']->fresh()->property_id);

        $put($full, $this->house('alice'), ['events' => ['connect' => [$this->doc('bob')]]])->assertOk();
        $this->assertSame($this->properties['alice']->id, (int) $this->events['bob']->fresh()->property_id);
    }

    public function test_an_admin_roles_mcp_inverse_write_takes_the_same_checks(): void
    {
        $steward = AdminUser::query()->forceCreate(['id' => $this->alice->id, 'firstname' => 'S', 'email' => 's@example.test', 'is_active' => true]);
        $steward->assignRole('steward');
        ['token' => $token] = StrapiAdminTokens::create($steward, ['name' => 'mcp', 'admin_permissions' => ['property.read', 'property.update', 'event.read', 'event.update']]);
        $call = fn (array $data) => (new StrapiMcpServer($token, $steward))->handle(['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call', 'params' => ['name' => 'update_property', 'arguments' => ['documentId' => $this->properties['alice']->document_id, 'data' => $data]]])['result'];
        $before = $this->where();
        foreach (['connect' => ['connect' => [$this->doc('bob')]], 'at no property' => ['connect' => [$this->doc('none')]], 'set none' => ['set' => []]] as $what => $events) {
            $result = $call(['name' => 'Renamed', 'events' => $events]);
            $this->assertTrue($result['isError'] ?? false, $what);
            $this->assertStringContainsString('Forbidden', $result['content'][0]['text'], $what);
            $this->assertSame($before, $this->where(), $what);
            $this->assertSame('Alice House', $this->properties['alice']->fresh()->name, $what);
        }
        $this->assertArrayNotHasKey('isError', $call(['name' => 'Alice House', 'events' => ['connect' => [$this->doc('cottage')]]]));
        $this->assertSame($this->properties['alice']->id, (int) $this->events['cottage']->fresh()->property_id);
    }

    /**
     * The admin's picker of a property's events: an event at no property is one the steward reads
     * (its read is outright) but may not update (its update holds at a property it owns), so it is
     * refused before the write, although as written it would be at the steward's own property.
     */
    public function test_the_admin_picker_refuses_an_event_at_no_property_before_the_write(): void
    {
        $steward = AdminUser::query()->forceCreate(['id' => $this->alice->id, 'firstname' => 'S', 'email' => 's@example.test', 'is_active' => true]);
        $steward->assignRole('steward');
        $this->actingAs($steward, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
        $before = $this->where();
        Livewire::test(EditProperty::class, ['record' => $this->properties['alice']->getRouteKey()])
            ->fillForm(['name' => 'Renamed', 'events' => [$this->events['alice']->id, $this->events['none']->id]])
            ->call('save')
            ->assertHasErrors();
        $this->assertSame($before, $this->where());
        $this->assertSame('Alice House', $this->properties['alice']->fresh()->name);
        Livewire::test(EditProperty::class, ['record' => $this->properties['alice']->getRouteKey()])
            ->fillForm(['events' => [$this->events['alice']->id, $this->events['cottage']->id]])
            ->call('save')
            ->assertHasNoErrors();
        $this->assertSame($this->properties['alice']->id, (int) $this->events['cottage']->fresh()->property_id);
    }
}
