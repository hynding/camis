<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Bookings\Pages\CreateBooking;
use App\Filament\Resources\Events\Pages\CreateEvent;
use App\Filament\Resources\Events\Pages\EditEvent;
use App\Models\AdminUser;
use App\Models\Booking;
use App\Models\Event;
use App\Models\Property;
use App\Models\Task;
use App\Models\User;
use App\Models\Viewing;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiDocuments;
use App\Support\StrapiMcpServer;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * A condition one owning relation deep (the relation-conditions fixture, issue #99): an account
 * reads, edits and deletes only the events of the properties it owns, and creates or moves one
 * only to a property it owns. An event at another's property, at a property nobody owns or at none
 * is neither listed, counted, filtered on, populated, read, changed nor deleted. A task is read
 * under its parent's owner, a relation to its own type, listed exactly as it is read. A steward,
 * an admin role under the same condition, creates and moves an event only to a property it owns in
 * the admin panel and through its MCP tools, the entry as written checked before it is kept. CI's
 * relation-conditions job copies this into the scaffolded app's tests/Feature, once per database.
 */
class RelationConditionsTest extends TestCase
{
    use RefreshDatabase;

    private User $alice;

    private User $bob;

    /** @var array<string, Property> */
    private array $properties = [];

    /** @var array<string, Event> */
    private array $events = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->alice = $this->account('alice');
        $this->bob = $this->account('bob');
        $this->properties = [
            'alice' => Property::forceCreate(['name' => 'Alice House', 'owner_id' => $this->alice->id]),
            'bob' => Property::forceCreate(['name' => 'Bob House', 'owner_id' => $this->bob->id]),
            'nobody' => Property::forceCreate(['name' => 'Empty House', 'owner_id' => null]),
        ];
        foreach ($this->properties as $who => $property) {
            $this->events[$who] = Event::forceCreate(['title' => "{$who} open day", 'property_id' => $property->id]);
        }
        $this->events['none'] = Event::forceCreate(['title' => 'nowhere', 'property_id' => null]);
    }

    private function account(string $username): User
    {
        $user = User::factory()->create(['username' => $username, 'email' => "{$username}@example.test"]);
        $user->assignRole('authenticated');

        return $user;
    }

    /** @param array<string, mixed> $body */
    private function as(User $user, string $method, string $uri, array $body = []): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken($user->createToken('api')->plainTextToken)->json($method, '/api/'.$uri, $body);
    }

    private function title(string $who): string
    {
        return (string) Event::query()->whereKey($this->events[$who]->id)->value('title');
    }

    public function test_a_list_holds_and_counts_only_the_events_of_the_callers_properties(): void
    {
        $page = $this->as($this->alice, 'GET', 'events')->assertOk();
        $this->assertSame(['alice open day'], array_column($page->json('data'), 'title'));
        $this->assertSame(1, $page->json('meta.pagination.total'));
        $this->assertSame(['bob open day'], array_column($this->as($this->bob, 'GET', 'events')->json('data'), 'title'));
    }

    public function test_a_filter_through_the_relation_is_no_oracle_for_another_owners_events(): void
    {
        // As Strapi, the content API refuses a filter into the users-permissions user at all.
        $this->as($this->alice, 'GET', 'events?filters[property][owner][id][$eq]='.$this->bob->id)
            ->assertStatus(400)->assertJsonPath('error.message', 'Invalid key owner at property.owner');
        foreach ([
            'events?filters[property][name][$eq]=Bob%20House',
            'events?filters[property][id][$null]=true',
        ] as $uri) {
            $page = $this->as($this->alice, 'GET', $uri)->assertOk();
            $this->assertSame([], $page->json('data'), $uri);
            $this->assertSame(0, $page->json('meta.pagination.total'), $uri);
        }
    }

    public function test_an_event_of_another_owner_of_nobody_or_of_no_property_is_not_found(): void
    {
        $this->as($this->alice, 'GET', 'events/'.$this->events['alice']->document_id)->assertOk();
        foreach (['bob', 'nobody', 'none'] as $who) {
            $this->as($this->alice, 'GET', 'events/'.$this->events[$who]->document_id)->assertNotFound();
        }
    }

    public function test_a_populated_property_holds_only_the_events_the_caller_reads(): void
    {
        $mine = $this->as($this->alice, 'GET', 'properties/'.$this->properties['alice']->document_id.'?populate=events')->assertOk();
        $this->assertSame(['alice open day'], array_column($mine->json('data.events'), 'title'));
        $theirs = $this->as($this->alice, 'GET', 'properties/'.$this->properties['bob']->document_id.'?populate=events')->assertOk();
        $this->assertSame([], $theirs->json('data.events'));
    }

    public function test_another_owners_event_can_be_neither_changed_nor_moved_to_the_callers_property(): void
    {
        $bobs = 'events/'.$this->events['bob']->document_id;
        $this->as($this->alice, 'PUT', $bobs, ['data' => ['title' => 'taken']])->assertNotFound();
        $this->as($this->alice, 'PUT', $bobs, ['data' => ['property' => $this->properties['alice']->document_id]])->assertNotFound();
        $this->assertSame('bob open day', $this->title('bob'));
        $this->assertSame($this->properties['bob']->id, Event::query()->whereKey($this->events['bob']->id)->value('property_id'));
    }

    public function test_an_event_moved_away_from_the_callers_property_is_refused_and_left_as_it_was(): void
    {
        $mine = 'events/'.$this->events['alice']->document_id;
        foreach ([$this->properties['bob']->document_id, $this->properties['nobody']->document_id, null] as $to) {
            $this->as($this->alice, 'PUT', $mine, ['data' => ['title' => 'moved', 'property' => $to]])->assertForbidden();
            $this->assertSame('alice open day', $this->title('alice'));
            $this->assertSame($this->properties['alice']->id, Event::query()->whereKey($this->events['alice']->id)->value('property_id'));
        }
        $this->as($this->alice, 'PUT', $mine, ['data' => ['title' => 'renamed']])->assertOk();
        $this->assertSame('renamed', $this->title('alice'));
    }

    public function test_an_event_is_created_only_at_a_property_the_caller_owns(): void
    {
        $before = Event::query()->count();
        foreach ([$this->properties['bob']->document_id, $this->properties['nobody']->document_id] as $at) {
            $this->as($this->alice, 'POST', 'events', ['data' => ['title' => 'planted', 'property' => $at]])->assertForbidden();
        }
        $this->as($this->alice, 'POST', 'events', ['data' => ['title' => 'nowhere']])->assertForbidden();
        $this->assertSame($before, Event::query()->count());
        $made = $this->as($this->alice, 'POST', 'events', ['data' => ['title' => 'mine', 'property' => $this->properties['alice']->document_id]])->assertCreated();
        $this->assertSame('mine', $made->json('data.title'));
        $this->assertSame($before + 1, Event::query()->count());
    }

    public function test_another_owners_event_is_not_deleted(): void
    {
        $this->as($this->alice, 'DELETE', 'events/'.$this->events['bob']->document_id)->assertNoContent();
        $this->assertTrue(Event::query()->whereKey($this->events['bob']->id)->exists());
        $this->as($this->alice, 'DELETE', 'events/'.$this->events['alice']->document_id)->assertNoContent();
        $this->assertFalse(Event::query()->whereKey($this->events['alice']->id)->exists());
    }

    public function test_a_draft_moved_away_from_the_callers_property_is_refused_and_left_as_it_was(): void
    {
        $made = $this->as($this->alice, 'POST', 'viewings?status=draft', ['data' => ['title' => 'tour', 'property' => $this->properties['alice']->document_id]])->assertCreated();
        $documentId = $made->json('data.documentId');
        $draft = fn () => Viewing::query()->where('document_id', $documentId)->whereNull('published_at')->sole();
        $this->as($this->alice, 'PUT', "viewings/{$documentId}?status=draft", ['data' => ['title' => 'moved', 'property' => $this->properties['bob']->document_id]])->assertForbidden();
        $this->assertSame('tour', $draft()->title);
        $this->assertSame($this->properties['alice']->id, $draft()->property_id);
        $this->as($this->alice, 'PUT', "viewings/{$documentId}?status=draft", ['data' => ['title' => 'renamed']])->assertOk();
        $this->assertSame('renamed', $draft()->title);
    }

    public function test_a_task_is_listed_and_read_only_under_a_parent_the_caller_owns(): void
    {
        $bobRoot = Task::forceCreate(['title' => 'bob root', 'owner_id' => $this->bob->id]);
        $aliceRoot = Task::forceCreate(['title' => 'alice root', 'owner_id' => $this->alice->id]);
        // Alice owns this one, but not its parent: the condition reads the parent's owner.
        $aliceUnderBob = Task::forceCreate(['title' => 'alice under bob', 'owner_id' => $this->alice->id, 'parent_id' => $bobRoot->id]);
        $bobUnderAlice = Task::forceCreate(['title' => 'bob under alice', 'owner_id' => $this->bob->id, 'parent_id' => $aliceRoot->id]);

        $page = $this->as($this->alice, 'GET', 'tasks')->assertOk();
        $this->assertSame(['bob under alice'], array_column($page->json('data'), 'title'));
        $this->assertSame(1, $page->json('meta.pagination.total'));
        $this->as($this->alice, 'GET', 'tasks/'.$aliceUnderBob->document_id)->assertNotFound();
        $this->as($this->alice, 'GET', 'tasks/'.$bobUnderAlice->document_id)->assertOk();
        $this->assertSame(['alice under bob'], array_column($this->as($this->bob, 'GET', 'tasks')->json('data'), 'title'));
    }

    public function test_a_property_changing_hands_takes_its_events_with_it(): void
    {
        $this->properties['bob']->forceFill(['owner_id' => $this->alice->id])->save();
        $page = $this->as($this->alice, 'GET', 'events')->assertOk();
        $this->assertSame(['alice open day', 'bob open day'], array_column($page->json('data'), 'title'));
        $this->assertSame([], $this->as($this->bob, 'GET', 'events')->json('data'));
    }

    /** An admin account of the steward role whose id is Alice's, so it owns her property. */
    private function steward(): AdminUser
    {
        $steward = AdminUser::query()->forceCreate(['id' => $this->alice->id, 'firstname' => 'Steward', 'email' => 'steward@example.test', 'is_active' => true]);
        $steward->assignRole('steward');

        return $steward;
    }

    /**
     * A tools/call of the MCP server, with an admin token holding the steward's event grants.
     *
     * @param  array<string, mixed>  $arguments
     * @return array<string, mixed>
     */
    private function mcp(AdminUser $owner, string $tool, array $arguments): array
    {
        ['token' => $token] = StrapiAdminTokens::create($owner, ['name' => uniqid('mcp '), 'admin_permissions' => ['event.create', 'event.read', 'event.update', 'event.delete', 'viewing.read', 'viewing.update', 'viewing.delete', 'viewing.publish']]);

        return (new StrapiMcpServer($token, $owner))->handle([
            'jsonrpc' => '2.0',
            'id' => 1,
            'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])['result'];
    }

    public function test_an_admin_role_creates_an_event_in_the_panel_only_at_a_property_it_owns(): void
    {
        $this->actingAs($this->steward(), 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));

        Livewire::test(CreateEvent::class)
            ->fillForm(['title' => 'planted', 'property_id' => $this->properties['bob']->id])
            ->call('create');
        $this->assertSame(0, Event::query()->where('title', 'planted')->count(), 'nothing is kept of a refused create');

        Livewire::test(CreateEvent::class)
            ->fillForm(['title' => 'mine', 'property_id' => $this->properties['alice']->id])
            ->call('create')
            ->assertHasNoFormErrors();
        $this->assertSame(1, Event::query()->where('title', 'mine')->count());
    }

    public function test_an_admin_role_cannot_move_its_event_to_anothers_property_in_the_panel(): void
    {
        $this->actingAs($this->steward(), 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
        $event = $this->events['alice'];

        Livewire::test(EditEvent::class, ['record' => $event->getRouteKey()])
            ->fillForm(['title' => 'moved', 'property_id' => $this->properties['bob']->id])
            ->call('save');
        $this->assertSame($this->properties['alice']->id, Event::query()->whereKey($event->id)->value('property_id'));
        $this->assertSame('alice open day', $this->title('alice'), 'nothing is kept of a refused update');

        Livewire::test(EditEvent::class, ['record' => $event->getRouteKey()])
            ->fillForm(['title' => 'renamed'])
            ->call('save')
            ->assertHasNoFormErrors();
        $this->assertSame('renamed', $this->title('alice'));
    }

    public function test_an_admin_roles_mcp_tools_create_and_move_an_event_only_at_a_property_it_owns(): void
    {
        $steward = $this->steward();
        $count = Event::query()->count();

        $planted = $this->mcp($steward, 'create_event', ['data' => ['title' => 'planted', 'property' => $this->properties['bob']->document_id]]);
        $this->assertTrue($planted['isError'] ?? false);
        $this->assertSame($count, Event::query()->count(), 'nothing is kept of a refused create');

        $made = $this->mcp($steward, 'create_event', ['data' => ['title' => 'mine', 'property' => $this->properties['alice']->document_id]]);
        $this->assertArrayNotHasKey('isError', $made);

        $alice = $this->events['alice'];
        $moved = $this->mcp($steward, 'update_event', ['documentId' => $alice->document_id, 'data' => ['title' => 'moved', 'property' => $this->properties['bob']->document_id]]);
        $this->assertTrue($moved['isError'] ?? false);
        $this->assertSame($this->properties['alice']->id, Event::query()->whereKey($alice->id)->value('property_id'));
        $this->assertSame('alice open day', $this->title('alice'));

        $bobs = $this->events['bob'];
        $taken = $this->mcp($steward, 'update_event', ['documentId' => $bobs->document_id, 'data' => ['property' => $this->properties['alice']->document_id]]);
        $this->assertTrue($taken['isError'] ?? false);
        $this->assertSame($this->properties['bob']->id, Event::query()->whereKey($bobs->id)->value('property_id'));
        $this->assertTrue($this->mcp($steward, 'delete_event', ['documentId' => $bobs->document_id])['isError'] ?? false);
        $this->assertTrue($this->mcp($steward, 'get_event', ['documentId' => $bobs->document_id])['isError'] ?? false);
        $listed = $this->mcp($steward, 'list_event', []);
        $this->assertNotContains('bob open day', array_column($listed['structuredContent']['results'] ?? [], 'title'));
    }

    /** A viewing at $who's property with a published version and a draft changed since. */
    private function viewing(string $who): Viewing
    {
        $draft = Viewing::forceCreate(['title' => "{$who} tour", 'property_id' => $this->properties[$who]->id]);
        StrapiDocuments::publish($draft, \App\Http\Serializers\ViewingSerializer::class);
        $draft->forceFill(['title' => "{$who} tour, changed"])->save();

        return $draft;
    }

    /** @return list<string> the titles of $draft's document's versions, its draft first */
    private static function versions(Viewing $draft): array
    {
        return Viewing::query()->where('document_id', $draft->document_id)->orderByRaw('published_at is not null')->pluck('title')->all();
    }

    public function test_an_admin_roles_mcp_tools_publish_unpublish_and_discard_only_what_it_may_update(): void
    {
        $steward = $this->steward();
        $bobs = $this->viewing('bob');
        $before = self::versions($bobs);
        $this->assertSame(['bob tour, changed', 'bob tour'], $before);

        foreach (['publish_viewing' => [], 'unpublish_viewing' => [], 'discard_viewing_draft' => []] as $tool => $more) {
            $this->assertSame('bob tour, changed', $this->mcp($steward, 'get_viewing', ['documentId' => $bobs->document_id])['structuredContent']['data']['title'] ?? null, 'the steward reads it');
            $this->assertTrue($this->mcp($steward, $tool, ['documentId' => $bobs->document_id, ...$more])['isError'] ?? false, $tool);
            $this->assertSame($before, self::versions($bobs), "{$tool} leaves it as it was");
        }

        $alices = $this->viewing('alice');
        $this->assertArrayNotHasKey('isError', $this->mcp($steward, 'publish_viewing', ['documentId' => $alices->document_id]));
        $this->assertSame(['alice tour, changed', 'alice tour, changed'], self::versions($alices));
        $this->assertArrayNotHasKey('isError', $this->mcp($steward, 'unpublish_viewing', ['documentId' => $alices->document_id]));
        $this->assertSame(['alice tour, changed'], self::versions($alices));
    }

    public function test_an_admin_roles_mcp_delete_takes_only_what_its_delete_condition_allows(): void
    {
        $steward = $this->steward();
        $bobs = $this->viewing('bob');
        $this->assertTrue($this->mcp($steward, 'delete_viewing', ['documentId' => $bobs->document_id])['isError'] ?? false);
        $this->assertSame(2, Viewing::query()->where('document_id', $bobs->document_id)->count(), 'neither version is deleted');

        $alices = $this->viewing('alice');
        $this->assertArrayNotHasKey('isError', $this->mcp($steward, 'delete_viewing', ['documentId' => $alices->document_id]));
        $this->assertSame(0, Viewing::query()->where('document_id', $alices->document_id)->count());
    }

    public function test_a_relation_picker_offers_and_links_only_the_entries_the_admin_role_reads(): void
    {
        $this->actingAs($this->steward(), 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));

        $page = Livewire::test(CreateBooking::class);
        $offered = $page->instance()->form->getFlatFields()['event_id']->getOptions();
        $this->assertSame(['alice open day'], array_values($offered), 'only the events of its own property, by title');

        $page->fillForm(['note' => 'planted', 'event_id' => $this->events['bob']->id])
            ->call('create')
            ->assertHasFormErrors(['event_id']);
        $this->assertSame(0, Booking::query()->count(), 'no link to an entry it cannot read');

        Livewire::test(CreateBooking::class)
            ->fillForm(['note' => 'mine', 'event_id' => $this->events['alice']->id])
            ->call('create')
            ->assertHasNoFormErrors();
        $this->assertSame($this->events['alice']->id, Booking::query()->sole()->event_id);
    }
}
