<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Claims\Pages\CreateClaim;
use App\Models\AdminUser;
use App\Models\Claim;
use App\Models\File;
use App\Models\User;
use App\Support\StrapiUpload;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * A media field's MIME types (the media-types fixture, issue #100): a claim's scan takes a PDF or
 * any image, its photos PNGs, and a receipt item's copy a PDF. A link to a file of another type is
 * refused with 400 and changes nothing, however it is written (set, connect, a component item, an
 * upload linking itself, the admin's picker). CI's media-types job copies this into the scaffolded
 * app's tests/Feature, once per database.
 */
class MediaTypesTest extends TestCase
{
    use RefreshDatabase;

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->user = User::factory()->create(['username' => 'claimant', 'email' => 'claimant@example.test']);
        $this->user->assignRole('authenticated');
    }

    /** @param array<string, mixed> $body */
    private function api(string $method, string $uri, array $body = []): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken($this->user->createToken('api')->plainTextToken)->json($method, '/api/'.$uri, $body);
    }

    private function file(string $name, string $content): File
    {
        $path = tempnam(sys_get_temp_dir(), 'media');
        file_put_contents($path, $content);

        return StrapiUpload::storePath($path, $name, []);
    }

    private function pdf(): File
    {
        return $this->file('scan.pdf', "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
    }

    private function text(): File
    {
        return $this->file('notes.txt', "plain notes\n");
    }

    private function png(): File
    {
        $image = UploadedFile::fake()->image('photo.png', 4, 4);

        return StrapiUpload::storePath($image->getRealPath(), 'photo.png', []);
    }

    private function assertRefused(TestResponse $response, string $type, string $key): void
    {
        $response->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError')
            ->assertJsonPath('error.message', "File type '{$type}' is not allowed in {$key}");
    }

    public function test_a_file_of_a_listed_type_is_linked(): void
    {
        $pdf = $this->pdf();
        $png = $this->png();
        $this->api('POST', 'claims', ['data' => ['title' => 'A', 'scan' => $pdf->id, 'photos' => [$png->id], 'receipts' => [['shop' => 'S', 'copy' => $pdf->id]]]])
            ->assertSuccessful();
        $claim = Claim::sole();
        $this->assertSame([$pdf->id], $claim->scan()->pluck('files.id')->all());
        $this->assertSame([$png->id], $claim->photos()->pluck('files.id')->all());

        // image/* takes any image.
        $this->api('PUT', "claims/{$claim->document_id}", ['data' => ['scan' => $png->id]])->assertSuccessful();
        $this->assertSame([$png->id], $claim->scan()->pluck('files.id')->all());
    }

    public function test_a_file_of_another_type_is_refused_and_nothing_changes(): void
    {
        $text = $this->text();
        $pdf = $this->pdf();
        $this->assertRefused($this->api('POST', 'claims', ['data' => ['title' => 'A', 'scan' => $text->id]]), 'text/plain', 'scan');
        $this->assertSame(0, Claim::query()->count());

        $this->api('POST', 'claims', ['data' => ['title' => 'A', 'scan' => $pdf->id]])->assertSuccessful();
        $claim = Claim::sole();
        $this->assertRefused($this->api('PUT', "claims/{$claim->document_id}", ['data' => ['scan' => ['connect' => [$text->id]]]]), 'text/plain', 'scan');
        $this->assertRefused($this->api('PUT', "claims/{$claim->document_id}", ['data' => ['title' => 'B', 'photos' => ['set' => [$this->png()->id, $pdf->id]]]]), 'application/pdf', 'photos');
        $this->assertRefused($this->api('PUT', "claims/{$claim->document_id}", ['data' => ['receipts' => [['shop' => 'S', 'copy' => $text->id]]]]), 'text/plain', 'copy');

        $claim->refresh();
        $this->assertSame('A', $claim->title);
        $this->assertSame([$pdf->id], $claim->scan()->pluck('files.id')->all());
        $this->assertSame([], $claim->photos()->pluck('files.id')->all());
    }

    public function test_an_upload_linking_itself_to_a_field_must_be_of_its_types(): void
    {
        $this->api('POST', 'claims', ['data' => ['title' => 'A']])->assertSuccessful();
        $claim = Claim::sole();
        $form = ['ref' => 'api::claim.claim', 'refId' => $claim->id, 'field' => 'photos'];
        $this->app['auth']->forgetGuards();
        $refused = $this->withToken($this->user->createToken('api')->plainTextToken)
            ->post('/api/upload', [...$form, 'files' => UploadedFile::fake()->createWithContent('notes.txt', "plain notes\n")], ['Accept' => 'application/json']);
        $this->assertRefused($refused, 'text/plain', 'photos');
        $this->assertSame(0, File::query()->count());
        $this->assertSame(0, DB::table('files_related_mph')->count());

        $this->app['auth']->forgetGuards();
        $this->withToken($this->user->createToken('api')->plainTextToken)
            ->post('/api/upload', [...$form, 'files' => UploadedFile::fake()->image('photo.png', 4, 4)], ['Accept' => 'application/json'])
            ->assertCreated();
        $this->assertSame(1, $claim->photos()->count());
    }

    public function test_the_admins_picker_takes_only_files_of_its_types(): void
    {
        $admin = AdminUser::forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $admin->givePermissionTo(['claim.read', 'claim.create', 'file.read']);
        $this->actingAs($admin, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));

        Livewire::test(CreateClaim::class)
            ->fillForm(['title' => 'A', 'scan' => [$this->text()->getKey()]])
            ->call('create')
            ->assertHasFormErrors(['scan']);
        $this->assertSame(0, Claim::query()->count());

        $pdf = $this->pdf();
        Livewire::test(CreateClaim::class)
            ->fillForm(['title' => 'A', 'scan' => [$pdf->getKey()]])
            ->call('create')
            ->assertHasNoFormErrors();
        $this->assertSame([$pdf->id], Claim::sole()->scan()->pluck('files.id')->all());
    }
}
