<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Book;
use App\Models\Contract;
use App\Models\Event;
use App\Models\Milestone;
use App\Models\Property;
use App\Models\Shelf;
use App\Models\Task;
use App\Models\User;
use App\Models\Visit;
use App\Support\StrapiUpload;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Tests\TestCase;

/**
 * A relation's onDelete (the on-delete fixture, issue #100): deleting a property deletes its events
 * (cascade) with their file links, is refused with 409 while a contract links to it (restrict), and
 * leaves a visit without it (setNull). A contract naming one of its events goes with the event
 * before the contracts' restrict is read, as the relations are declared (as on the Strapi target,
 * #155). A cascade deletes the events of a caller whose role may delete properties and nothing
 * else, as the option states. A refused delete changes nothing. A cycle of cascades (a task's
 * parent, a task and its milestone) is walked once, each entry of it deleted, and nothing outside
 * it. A soft delete keeps the row, so what cascades from it stays until it is deleted for good.
 * CI's on-delete job copies this into the scaffolded app's tests/Feature, once per database.
 */
class OnDeleteTest extends TestCase
{
    use RefreshDatabase;

    private Property $property;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->property = Property::forceCreate(['name' => 'House']);
    }

    private function account(string $role): User
    {
        $user = User::factory()->create(['username' => $role, 'email' => "{$role}@example.test"]);
        $user->assignRole($role);

        return $user;
    }

    /** @param array<string, mixed> $body */
    private function as(User $user, string $method, string $uri, array $body = []): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken($user->createToken('api')->plainTextToken)->json($method, '/api/'.$uri, $body);
    }

    public function test_deleting_a_property_deletes_its_events_and_their_file_links_whatever_the_callers_grants_on_events(): void
    {
        $event = Event::forceCreate(['title' => 'Open day', 'property_id' => $this->property->id]);
        $file = StrapiUpload::store(UploadedFile::fake()->createWithContent('plan.txt', 'floor plan'), []);
        DB::table('files_related_mph')->insert(['file_id' => $file->id, 'related_id' => $event->id, 'related_type' => $event->getMorphClass(), 'field' => 'photo', 'order' => 1]);
        $visit = Visit::forceCreate(['note' => 'Viewing', 'property_id' => $this->property->id]);

        $owner = $this->account('owner');
        $this->as($owner, 'GET', "events/{$event->document_id}")->assertForbidden();
        $this->as($owner, 'DELETE', "properties/{$this->property->document_id}")->assertSuccessful();

        $this->assertSame(0, Property::query()->count());
        $this->assertSame(0, Event::query()->withoutGlobalScopes()->count());
        $this->assertSame(0, DB::table('files_related_mph')->where('related_id', $event->id)->count());
        $this->assertSame(1, DB::table('files')->where('id', $file->id)->count(), 'the file itself is kept');
        $this->assertNull(Visit::query()->whereKey($visit->id)->value('property_id'));
    }

    public function test_a_property_a_contract_links_to_is_not_deleted_and_nothing_changes(): void
    {
        $event = Event::forceCreate(['title' => 'Open day', 'property_id' => $this->property->id]);
        Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id]);
        $visit = Visit::forceCreate(['note' => 'Viewing', 'property_id' => $this->property->id]);

        $this->as($this->account('authenticated'), 'DELETE', "properties/{$this->property->document_id}")
            ->assertStatus(409);

        $this->assertSame(1, Property::query()->count());
        $this->assertSame(1, Event::query()->whereKey($event->id)->count(), 'the cascade before the refusal is rolled back');
        $this->assertSame($this->property->id, Visit::query()->whereKey($visit->id)->value('property_id'));
    }

    public function test_the_admin_and_any_other_delete_of_the_model_is_refused_the_same(): void
    {
        Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id]);

        $this->expectException(ConflictHttpException::class);
        try {
            $this->property->delete();
        } finally {
            $this->assertSame(1, Property::query()->count());
        }
    }

    public function test_a_delete_that_failed_and_was_rolled_back_leaves_the_next_delete_of_the_same_entry_whole(): void
    {
        $parent = Task::forceCreate(['title' => 'parent']);
        $child = Task::forceCreate(['title' => 'child', 'parent_id' => $parent->id]);
        Milestone::forceCreate(['name' => 'v1', 'task_id' => $parent->id]);
        $failing = true;
        $deletedTasks = [];
        // The child's delete is reached first; the milestone's, after it, fails the first time.
        Milestone::deleting(function () use (&$failing): void {
            if ($failing) {
                throw new \RuntimeException('the database went away');
            }
        });
        Task::deleting(function (Task $task) use (&$deletedTasks): void {
            $deletedTasks[] = $task->title;
        });

        try {
            $parent->delete();
            $this->fail('the milestone fails the delete');
        } catch (\RuntimeException) {
        }
        $this->assertSame(3, Task::query()->count() + Milestone::query()->count(), 'the failed delete is rolled back');

        $failing = false;
        $deletedTasks = [];
        $parent->delete();

        $this->assertEqualsCanonicalizing(['parent', 'child'], $deletedTasks, 'the child is deleted through its model again');
        $this->assertSame(0, Task::query()->count() + Milestone::query()->count());
    }

    public function test_a_contract_that_goes_with_one_of_the_propertys_events_goes_before_its_restrict_is_read(): void
    {
        // The relations into the property apply in the order they are declared, as on the Strapi
        // target: its events' cascade first, which takes the contract naming one, then the
        // contracts' restrict, which finds none.
        $event = Event::forceCreate(['title' => 'Open day', 'property_id' => $this->property->id]);
        Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id, 'event_id' => $event->id]);

        $this->as($this->account('authenticated'), 'DELETE', "properties/{$this->property->document_id}")
            ->assertSuccessful();

        $this->assertSame(0, Property::query()->count());
        $this->assertSame(0, Event::query()->withoutGlobalScopes()->count());
        $this->assertSame(0, Contract::query()->count());
    }

    public function test_a_contract_naming_an_event_of_another_property_still_restricts(): void
    {
        Event::forceCreate(['title' => 'Open day', 'property_id' => $this->property->id]);
        $elsewhere = Event::forceCreate(['title' => 'Elsewhere']);
        Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id, 'event_id' => $elsewhere->id]);

        $this->as($this->account('authenticated'), 'DELETE', "properties/{$this->property->document_id}")
            ->assertStatus(409);

        $this->assertSame(1, Property::query()->count());
        $this->assertSame(2, Event::query()->withoutGlobalScopes()->count());
    }

    public function test_once_no_contract_links_to_it_the_property_is_deleted(): void
    {
        $contract = Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id]);
        $maker = $this->account('authenticated');
        $this->as($maker, 'DELETE', "properties/{$this->property->document_id}")->assertStatus(409);
        $this->as($maker, 'DELETE', "contracts/{$contract->document_id}")->assertSuccessful();
        $this->as($maker, 'DELETE', "properties/{$this->property->document_id}")->assertSuccessful();
        $this->assertSame(0, Property::query()->count());
    }

    public function test_a_task_in_a_cycle_of_parents_is_deleted_with_the_cycle_and_what_hangs_from_it_once(): void
    {
        $first = Task::forceCreate(['title' => 'first']);
        $second = Task::forceCreate(['title' => 'second', 'parent_id' => $first->id]);
        $first->forceFill(['parent_id' => $second->id])->save();
        $child = Task::forceCreate(['title' => 'child', 'parent_id' => $first->id]);
        $apart = Task::forceCreate(['title' => 'apart']);

        $this->as($this->account('authenticated'), 'DELETE', "tasks/{$first->document_id}")->assertSuccessful();

        $this->assertSame([$apart->id], Task::query()->pluck('id')->all());
        $this->assertSame(0, Task::query()->whereKey([$second->id, $child->id])->count());
    }

    public function test_a_task_and_its_milestone_each_cascading_from_the_other_are_both_deleted_from_either(): void
    {
        $maker = $this->account('authenticated');
        foreach (['task', 'milestone'] as $deleted) {
            $task = Task::forceCreate(['title' => 'launch']);
            $milestone = Milestone::forceCreate(['name' => 'v1', 'task_id' => $task->id]);
            $task->forceFill(['milestone_id' => $milestone->id])->save();
            $kept = Milestone::forceCreate(['name' => 'v2']);

            $uri = $deleted === 'task' ? "tasks/{$task->document_id}" : "milestones/{$milestone->document_id}";
            $this->as($maker, 'DELETE', $uri)->assertSuccessful();

            $this->assertSame(0, Task::query()->count(), $deleted);
            $this->assertSame([$kept->id], Milestone::query()->pluck('id')->all(), $deleted);
            $kept->delete();
        }
    }

    public function test_a_model_delete_in_a_cycle_ends_too(): void
    {
        $first = Task::forceCreate(['title' => 'first']);
        $second = Task::forceCreate(['title' => 'second', 'parent_id' => $first->id]);
        $first->forceFill(['parent_id' => $second->id])->save();

        $second->delete();

        $this->assertSame(0, Task::query()->count());
    }

    public function test_a_soft_delete_keeps_what_cascades_from_it_until_it_is_deleted_for_good(): void
    {
        $shelf = Shelf::forceCreate(['label' => 'Fiction']);
        $book = Book::forceCreate(['title' => 'Emma', 'shelf_id' => $shelf->id]);
        $shelf->delete();
        $this->assertSoftDeleted($shelf);
        $this->assertModelExists($book);
        $shelf->forceDelete();
        $this->assertModelMissing($shelf);
        $this->assertModelMissing($book);
    }
}
