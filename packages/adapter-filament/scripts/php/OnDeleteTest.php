<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Contract;
use App\Models\Event;
use App\Models\Property;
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
 * leaves a visit without it (setNull). A cascade deletes the events of a caller whose role may
 * delete properties and nothing else, as the option states. A refused delete changes nothing. CI's
 * on-delete job copies this into the scaffolded app's tests/Feature, once per database.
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

    public function test_once_no_contract_links_to_it_the_property_is_deleted(): void
    {
        $contract = Contract::forceCreate(['reference' => 'C-1', 'property_id' => $this->property->id]);
        $maker = $this->account('authenticated');
        $this->as($maker, 'DELETE', "properties/{$this->property->document_id}")->assertStatus(409);
        $this->as($maker, 'DELETE', "contracts/{$contract->document_id}")->assertSuccessful();
        $this->as($maker, 'DELETE', "properties/{$this->property->document_id}")->assertSuccessful();
        $this->assertSame(0, Property::query()->count());
    }
}
