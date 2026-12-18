<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Agendas\Pages\CreateAgenda;
use App\Filament\Resources\Agendas\Pages\EditAgenda;
use App\Filament\Resources\Bookings\Pages\CreateBooking;
use App\Filament\Resources\Bookings\Pages\EditBooking;
use App\Filament\Resources\Properties\Pages\EditProperty;
use App\Filament\Resources\Events\Pages\CreateEvent;
use App\Filament\Resources\Events\Pages\EditEvent;
use App\Models\AdminUser;
use App\Models\Agenda;
use App\Models\AgendaBlocksLegStops;
use App\Models\Booking;
use App\Models\Event;
use App\Models\Property;
use App\Models\Task;
use App\Models\User;
use App\Models\Viewing;
use App\Support\StrapiAdminPermissions;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiDocuments;
use App\Support\StrapiMcpServer;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Spatie\Permission\Models\Permission;
use Spatie\Permission\Models\Role;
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
    private function mcp(AdminUser $owner, string $tool, array $arguments, array $permissions = ['event.create', 'event.read', 'event.update', 'event.delete', 'viewing.read', 'viewing.update', 'viewing.delete', 'viewing.publish']): array
    {
        ['token' => $token] = StrapiAdminTokens::create($owner, ['name' => uniqid('mcp '), 'admin_permissions' => $permissions]);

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

    /**
     * Strapi's super admin is no role of the IR's: an account holding only a role the IR does not
     * name (as the first admin of a project with no admin role gets one holding every grant) is
     * decided by its token's permissions, as Strapi decides its super admin, not by the conditions
     * of the IR's roles (an event at another's property, updated or linked from the property), nor
     * refused what no IR role is granted (a task's update and delete).
     */
    public function test_an_mcp_owner_holding_no_role_of_the_irs_is_decided_by_its_tokens_permissions(): void
    {
        $role = Role::findOrCreate('super-admin');
        foreach (array_keys(StrapiAdminPermissions::PERMISSIONS) as $permission) {
            Permission::findOrCreate($permission);
        }
        $role->syncPermissions(Permission::all());
        $owner = AdminUser::query()->forceCreate(['firstname' => 'Super', 'email' => 'super@example.test', 'is_active' => true]);
        $owner->assignRole($role);
        $every = ['event.read', 'event.update', 'property.read', 'property.update', 'task.read', 'task.update', 'task.delete'];
        $task = Task::forceCreate(['title' => 'chores']);

        $updated = $this->mcp($owner, 'update_task', ['documentId' => $task->document_id, 'data' => ['title' => 'done']], $every);
        $this->assertArrayNotHasKey('isError', $updated, json_encode($updated));
        $this->assertSame('done', $task->fresh()->title);
        $bobs = $this->events['bob'];
        $moved = $this->mcp($owner, 'update_event', ['documentId' => $bobs->document_id, 'data' => ['title' => 'bob closed day']], $every);
        $this->assertArrayNotHasKey('isError', $moved, json_encode($moved));
        $this->assertSame('bob closed day', $bobs->fresh()->title);
        $linked = $this->mcp($owner, 'update_property', ['documentId' => $this->properties['alice']->document_id, 'data' => ['name' => 'Alice House', 'events' => ['connect' => [$bobs->document_id]]]], $every);
        $this->assertArrayNotHasKey('isError', $linked, json_encode($linked));
        $this->assertSame($this->properties['alice']->id, $bobs->fresh()->property_id, 'a link from the inverse side moves the event');
        $deleted = $this->mcp($owner, 'delete_task', ['documentId' => $task->document_id], $every);
        $this->assertArrayNotHasKey('isError', $deleted, json_encode($deleted));
        $this->assertNull($task->fresh());
    }

    private const OUTSIDE_GRANTS = ['event.read', 'event.update', 'event.delete', 'property.read', 'property.update', 'viewing.read', 'viewing.update', 'viewing.delete', 'viewing.publish'];

    /** An admin account made outside the IR: by a role the IR does not name, or by permissions given directly. */
    private function outsider(string $name, bool $direct): AdminUser
    {
        foreach (self::OUTSIDE_GRANTS as $permission) {
            Permission::findOrCreate($permission);
        }
        $account = AdminUser::query()->forceCreate(['id' => 9000 + strlen($name), 'firstname' => $name, 'email' => "{$name}@example.test", 'is_active' => true]);
        if ($direct) {
            $account->givePermissionTo(self::OUTSIDE_GRANTS);
        } else {
            $account->assignRole(Role::findOrCreate('editor')->givePermissionTo(self::OUTSIDE_GRANTS));
        }

        return $account;
    }

    /**
     * Only Strapi's super admin is decided by its token alone: an admin account holding a role the
     * IR does not name, or permissions given directly, is held to the IR's roles as the panel holds
     * it, so it lists none of the events and changes, deletes, publishes and links none of them.
     */
    public function test_an_mcp_owner_made_outside_the_irs_roles_other_than_the_super_admin_is_refused(): void
    {
        foreach (['editor' => false, 'granted' => true] as $name => $direct) {
            $owner = $this->outsider($name, $direct);
            $call = fn (string $tool, array $arguments): array => $this->mcp($owner, $tool, $arguments, self::OUTSIDE_GRANTS);
            $bobs = $this->events['bob'];

            $this->assertSame([], $call('list_event', [])['structuredContent']['results'] ?? null, "{$name} lists no event");
            $this->assertTrue($call('update_event', ['documentId' => $bobs->document_id, 'data' => ['title' => 'taken']])['isError'] ?? false, "{$name} updates no event");
            $this->assertTrue($call('delete_event', ['documentId' => $bobs->document_id])['isError'] ?? false, "{$name} deletes no event");
            $this->assertSame('bob open day', $this->title('bob'));
            $viewing = $this->viewing('bob');
            $before = self::versions($viewing);
            $this->assertTrue($call('publish_viewing', ['documentId' => $viewing->document_id])['isError'] ?? false, "{$name} publishes no viewing");
            $this->assertSame($before, self::versions($viewing));
            $this->assertTrue($call('update_property', ['documentId' => $this->properties['alice']->document_id, 'data' => ['name' => 'Alice House', 'events' => ['connect' => [$bobs->document_id]]]])['isError'] ?? false, "{$name} moves no event from the property's side");
            $this->assertSame($this->properties['bob']->id, $bobs->fresh()->property_id);
        }

        // A steward holding that role too is held as a steward.
        $steward = $this->steward();
        $steward->assignRole('editor');
        $this->assertTrue($this->mcp($steward, 'update_event', ['documentId' => $this->events['bob']->document_id, 'data' => ['title' => 'taken']])['isError'] ?? false);
        $this->assertSame('bob open day', $this->title('bob'));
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

    /** The steward signed in to the admin panel. */
    private function inPanel(): void
    {
        $this->actingAs($this->steward(), 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
    }

    /** An agenda linking $event in each of its pickers: to-many, a repeatable's item, its single component and a zone's item. */
    private function agenda(string $title, Event $event): Agenda
    {
        $agenda = Agenda::forceCreate(['title' => $title, 'lead_label' => 'lead', 'lead_event_id' => $event->id]);
        $agenda->events()->attach($event->id);
        $agenda->slots()->create(['label' => 'slot', 'event_id' => $event->id]);
        $agenda->blocksSlot()->create(['position' => 0, 'label' => 'block', 'event_id' => $event->id]);

        return $agenda;
    }

    /** @return array<string, list<int|string|null>> what each of the agenda's pickers links */
    private static function agendaLinks(Agenda $agenda): array
    {
        $agenda = $agenda->fresh();

        return [
            'events' => $agenda->events()->pluck('events.id')->all(),
            'slots' => $agenda->slots()->pluck('event_id')->all(),
            'lead' => [$agenda->lead_event_id],
            'blocks' => $agenda->blocksSlot()->pluck('event_id')->all(),
        ];
    }

    public function test_an_entry_linked_to_one_the_admin_role_cannot_read_saves_unchanged_without_naming_it(): void
    {
        $this->inPanel();
        $bobs = $this->events['bob'];

        $booking = Booking::forceCreate(['note' => 'theirs', 'event_id' => $bobs->id]);
        $page = Livewire::test(EditBooking::class, ['record' => $booking->getRouteKey()]);
        $page->assertDontSee('bob open day');
        $picker = $page->instance()->form->getFlatFields()['event_id'];
        $this->assertSame('An entry you cannot read', $picker->getOptionLabel());
        $this->assertNotContains('bob open day', $picker->getOptions(), 'it is offered, unnamed, as the link it holds');
        $this->assertSame([], $picker->getSearchResults('bob'), 'a search finds only what the role reads');
        $page->fillForm(['note' => 'renamed'])->call('save')->assertHasNoFormErrors();
        $this->assertSame(['renamed', $bobs->id], [$booking->fresh()->note, $booking->fresh()->event_id], 'the forward link is kept');

        $agenda = $this->agenda('theirs', $bobs);
        $before = self::agendaLinks($agenda);
        Livewire::test(EditAgenda::class, ['record' => $agenda->getRouteKey()])
            ->assertDontSee('bob open day')
            ->fillForm(['title' => 'renamed'])
            ->call('save')
            ->assertHasNoFormErrors();
        $this->assertSame('renamed', $agenda->fresh()->title);
        $this->assertSame($before, self::agendaLinks($agenda), 'the to-many, component and zone links are kept');

        Livewire::test(EditProperty::class, ['record' => $this->properties['bob']->getRouteKey()])
            ->assertDontSee('bob open day')
            ->fillForm(['name' => 'Bob Home'])
            ->call('save')
            ->assertHasNoFormErrors();
        $this->assertSame(['Bob Home', $this->properties['bob']->id], [$this->properties['bob']->fresh()->name, $bobs->fresh()->property_id], 'the inverse link is kept');
    }

    /**
     * A zone item keeps the link it holds to an entry the account cannot read, but another item of
     * the same zone and component is offered only what the account reads: the held key is matched
     * per item, by the item's stored row, not shared across the zone.
     */
    public function test_a_zone_item_is_offered_only_the_hidden_link_it_holds_itself(): void
    {
        $this->inPanel();
        $bobs = $this->events['bob']->id;
        $agenda = $this->agenda('theirs', $this->events['bob']);
        $before = self::agendaLinks($agenda);
        $page = Livewire::test(EditAgenda::class, ['record' => $agenda->getRouteKey()]);
        $page->set('data.blocks.second', ['type' => 'shared.slot', 'data' => ['label' => 'second', 'event_id' => $bobs]])
            ->call('save')
            ->assertHasErrors();
        $this->assertSame($before, self::agendaLinks($agenda), 'a second item takes no hidden link');

        Livewire::test(EditAgenda::class, ['record' => $agenda->getRouteKey()])
            ->set('data.blocks.second', ['type' => 'shared.slot', 'data' => ['label' => 'second', 'event_id' => $this->events['alice']->id]])
            ->call('save')
            ->assertHasNoErrors();
        $this->assertSame([$bobs, $this->events['alice']->id], array_map('intval', $agenda->fresh()->blocksSlot()->orderBy('position')->pluck('event_id')->all()), 'the held item keeps its link beside a readable one');
    }

    /**
     * A picker inside a zone item is matched to that item, the one the zone names: a new leg whose
     * stop is keyed as another leg is offered nothing that leg holds hidden, so it cannot take that
     * leg's link to an entry the account cannot read.
     */
    public function test_a_zone_items_nested_picker_is_not_offered_anothers_hidden_link_by_its_key(): void
    {
        $this->inPanel();
        $bobs = $this->events['bob']->id;
        $agenda = $this->agenda('theirs', $this->events['bob']);
        $agenda->blocksLeg()->create(['position' => 1, 'label' => 'leg', 'event_id' => $bobs]);
        $page = Livewire::test(EditAgenda::class, ['record' => $agenda->getRouteKey()]);
        $held = collect($page->get('data.blocks'))->filter(fn (array $item): bool => $item['type'] === 'shared.leg')->keys()->first();
        $this->assertIsString($held, 'the stored leg is in the form');
        $page->set('data.blocks.fresh', ['type' => 'shared.leg', 'data' => ['label' => 'fresh', 'event_id' => null, 'stops' => [
            $held => ['label' => 'stop', 'event_id' => $bobs],
        ]]])
            ->call('save')
            ->assertHasErrors();
        $this->assertSame(0, AgendaBlocksLegStops::query()->where('event_id', $bobs)->count(), 'no stop takes the hidden link');
    }

    /**
     * A duplicate copies the links the account reads and drops each to an entry it cannot read, at
     * any depth (a to-many, a to-one, a repeatable's item, a zone's item), saying so: the copy is a
     * new entry, which takes no link it could not pick.
     */
    public function test_a_duplicate_drops_the_links_to_entries_the_admin_role_cannot_read(): void
    {
        $this->inPanel();
        $mine = $this->agenda('mine', $this->events['alice']);
        Livewire::test(EditAgenda::class, ['record' => $mine->getRouteKey()])->callAction('duplicate')->assertNotified('Duplicated');
        $copy = Agenda::query()->where('title', 'mine')->whereKeyNot($mine->getKey())->sole();
        $this->assertSame(self::agendaLinks($mine), self::agendaLinks($copy), 'the links it reads are copied');

        $theirs = $this->agenda('theirs', $this->events['bob']);
        $before = self::agendaLinks($theirs);
        Livewire::test(EditAgenda::class, ['record' => $theirs->getRouteKey()])
            ->callAction('duplicate')
            ->assertNotified('Duplicated: some links were not copied, to entries you cannot read');
        $copy = Agenda::query()->where('title', 'theirs')->whereKeyNot($theirs->getKey())->sole();
        $this->assertSame(['events' => [], 'slots' => [null], 'lead' => [null], 'blocks' => [null]], self::agendaLinks($copy));
        $this->assertSame($before, self::agendaLinks($theirs), 'the original keeps its links');
    }

    public function test_a_picker_takes_no_new_link_to_an_entry_the_admin_role_cannot_read(): void
    {
        $this->inPanel();
        $bobs = $this->events['bob']->id;

        $booking = Booking::forceCreate(['note' => 'mine', 'event_id' => null]);
        Livewire::test(EditBooking::class, ['record' => $booking->getRouteKey()])
            ->fillForm(['event_id' => $bobs])->call('save')->assertHasFormErrors(['event_id']);
        $this->assertNull($booking->fresh()->event_id);

        $agenda = $this->agenda('mine', $this->events['alice']);
        $before = self::agendaLinks($agenda);
        $edit = fn () => Livewire::test(EditAgenda::class, ['record' => $agenda->getRouteKey()]);
        $edit()->fillForm(['events' => [$this->events['alice']->id, $bobs]])->call('save')->assertHasErrors();
        $edit()->fillForm(['lead_event_id' => $bobs])->call('save')->assertHasFormErrors(['lead_event_id']);
        $slots = $edit();
        $item = array_key_first($slots->get('data.slots'));
        $slots->set("data.slots.{$item}.event_id", $bobs)->call('save')->assertHasErrors();
        $blocks = $edit();
        $block = array_key_first($blocks->get('data.blocks'));
        $blocks->set("data.blocks.{$block}.data.event_id", $bobs)->call('save')->assertHasErrors();
        $this->assertSame($before, self::agendaLinks($agenda), 'nothing links the event it cannot read');

        Livewire::test(CreateAgenda::class)
            ->fillForm(['title' => 'planted', 'events' => [$bobs]])->call('create')->assertHasErrors();
        $this->assertSame(0, Agenda::query()->where('title', 'planted')->count());
    }

    public function test_a_property_inverse_picker_moves_an_event_only_as_the_event_may_be_updated(): void
    {
        $this->inPanel();
        $bobHouse = $this->properties['bob'];

        Livewire::test(EditProperty::class, ['record' => $bobHouse->getRouteKey()])
            ->fillForm(['name' => 'Bob Home', 'events' => []])->call('save')->assertHasErrors();
        $this->assertSame($bobHouse->id, $this->events['bob']->fresh()->property_id, 'an event it may not update is not unlinked');
        $this->assertSame('Bob House', $bobHouse->fresh()->name, 'nothing of the refused save is kept');

        Livewire::test(EditProperty::class, ['record' => $bobHouse->getRouteKey()])
            ->fillForm(['events' => [$this->events['bob']->id, $this->events['alice']->id]])->call('save')->assertHasErrors();
        $this->assertSame($this->properties['alice']->id, $this->events['alice']->fresh()->property_id, 'its event is not moved where its condition no longer holds');

        $cottage = Property::forceCreate(['name' => 'Alice Cottage', 'owner_id' => $this->alice->id]);
        $party = Event::forceCreate(['title' => 'cottage party', 'property_id' => $cottage->id]);
        Livewire::test(EditProperty::class, ['record' => $this->properties['alice']->getRouteKey()])
            ->fillForm(['events' => [$this->events['alice']->id, $party->id]])->call('save')->assertHasNoErrors();
        $this->assertSame($this->properties['alice']->id, $party->fresh()->property_id, 'an event it may update, still under its condition, moves');
    }

    public function test_an_admin_roles_mcp_publish_and_unpublish_take_only_what_its_publish_condition_allows(): void
    {
        $steward = $this->steward();
        $embargoed = $this->viewing('alice');
        $embargoed->forceFill(['title' => 'embargoed'])->save();
        $this->assertArrayNotHasKey('isError', $this->mcp($steward, 'update_viewing', ['documentId' => $embargoed->document_id, 'data' => ['title' => 'embargoed']]), 'it may update it');
        $before = self::versions($embargoed);
        foreach (['publish_viewing', 'unpublish_viewing'] as $tool) {
            $this->assertTrue($this->mcp($steward, $tool, ['documentId' => $embargoed->document_id])['isError'] ?? false, $tool);
            $this->assertSame($before, self::versions($embargoed), "{$tool} leaves it as it was");
        }
    }
}
