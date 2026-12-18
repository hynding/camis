<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Landings\Pages\CreateLanding;
use App\Filament\Resources\Landings\Pages\EditLanding;
use App\Http\Serializers\LandingSerializer;
use App\Models\AdminUser;
use App\Models\Landing;
use App\Models\User;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiMcpServer;
use App\Support\StrapiUpload;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * The generated admin's Builder for a dynamic zone (the strapi-api fixture's Landing blocks),
 * beyond what dynamic-zone-vectors.json reaches over REST: it writes the rows the API reads, in
 * its order, reads them back, and publishing takes them along, an item's files included. CI copies
 * this into the scaffolded app's tests/Feature.
 */
class DynamicZonesTest extends TestCase
{
    use RefreshDatabase;

    private function login(array $permissions): void
    {
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $user = AdminUser::forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $user->givePermissionTo($permissions);
        $this->actingAs($user, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
    }

    /** @return list<string> */
    private function components(Landing $landing): array
    {
        return array_column(LandingSerializer::toWire($landing->fresh())['blocks'], '__component');
    }

    public function test_the_builder_writes_the_zone_the_api_reads(): void
    {
        $this->login(['landing.create', 'landing.read', 'landing.update', 'landing.publish']);
        Livewire::test(CreateLanding::class)
            ->fillForm(['title' => 'Home', 'blocks' => [
                'a' => ['type' => 'shared.quantity', 'data' => ['amount' => 2, 'unit' => 'kg']],
                'b' => ['type' => 'shared.hero', 'data' => ['heading' => 'Hi', 'price_minor' => 5, 'price_currency' => 'EUR']],
            ]])
            ->call('create')
            ->assertHasNoFormErrors();
        $landing = Landing::sole();
        $this->assertSame(['shared.quantity', 'shared.hero'], $this->components($landing));
        // The item's embedded component goes by the item's id.
        $hero = LandingSerializer::toWire($landing->fresh())['blocks'][1];
        $this->assertEquals(['id' => $hero['id'], 'currency' => 'EUR', 'minor' => '5'], $hero['price']);

        $page = Livewire::test(EditLanding::class, ['record' => $landing->getRouteKey()]);
        $state = array_values($page->get('data')['blocks']);
        $this->assertSame(['shared.quantity', 'shared.hero'], array_column($state, 'type'));
        $this->assertSame('Hi', $state[1]['data']['heading']);

        // Set, not fillForm, which would merge the reordered items into the hydrated ones.
        $page->set('data.blocks', ['x' => $state[1], 'y' => $state[0]])->call('save')->assertHasNoFormErrors();
        $this->assertSame(['shared.hero', 'shared.quantity'], $this->components($landing));

        $page->callAction('publish');
        $published = Landing::whereNotNull('published_at')->sole();
        $this->assertSame(['shared.hero', 'shared.quantity'], $this->components($published));
    }

    /**
     * Strapi's edit view titles a zone's item by its component's display name and the value of the
     * component's main field (by default its first string attribute), and numbers none of them;
     * the block picker offers the display name alone.
     */
    public function test_a_zones_items_are_titled_by_their_components_main_field(): void
    {
        $this->login(['landing.create', 'landing.read', 'landing.update']);
        Livewire::test(CreateLanding::class)
            ->fillForm(['title' => 'Home', 'blocks' => [
                'a' => ['type' => 'shared.quantity', 'data' => ['amount' => 2, 'unit' => 'kg']],
                'b' => ['type' => 'shared.hero', 'data' => ['heading' => 'Hi', 'price_minor' => 5, 'price_currency' => 'EUR']],
                'c' => ['type' => 'shared.quantity', 'data' => ['amount' => 3, 'unit' => null]],
            ]])
            ->call('create')
            ->assertHasNoFormErrors();

        $blocks = Livewire::test(EditLanding::class, ['record' => Landing::sole()->getRouteKey()])->instance()->form
            ->getComponent(fn ($component): bool => $component instanceof \Filament\Forms\Components\Builder && $component->getName() === 'blocks');
        $this->assertNotNull($blocks);
        $labels = array_map(
            fn (\Filament\Schemas\Schema $item): string => (string) $item->getParentComponent()->getLabel($item->getRawState()),
            array_values($blocks->getItems()),
        );
        $this->assertSame(['Quantity - kg', 'Hero - Hi', 'Quantity'], $labels);
        $this->assertFalse($blocks->hasBlockNumbers());
        $this->assertSame('Hero', (string) $blocks->getBlock('shared.hero')->getLabel());
    }

    public function test_an_items_image_is_picked_kept_and_published_with_it(): void
    {
        $this->login(['landing.create', 'landing.read', 'landing.update', 'landing.publish', 'file.read']);
        $upload = UploadedFile::fake()->image('wide.png', 10, 10);
        $image = StrapiUpload::storePath($upload->getRealPath(), 'wide.png', []);
        Livewire::test(CreateLanding::class)
            ->fillForm(['title' => 'Framed', 'blocks' => [
                'a' => ['type' => 'shared.frame', 'data' => ['caption' => 'Opening', 'image' => [$image->getKey()]]],
                'b' => ['type' => 'shared.frame', 'data' => ['caption' => 'Blank']],
            ]])
            ->call('create')
            ->assertHasNoFormErrors();
        $landing = Landing::sole();
        $blocks = LandingSerializer::toWire($landing->fresh())['blocks'];
        $this->assertSame('wide.png', $blocks[0]['image']['name']);
        $this->assertNull($blocks[1]['image']);
        $this->assertDatabaseHas('files_related_mph', ['file_id' => $image->getKey(), 'field' => 'image', 'related_type' => (new \App\Models\LandingBlocksFrame())->getMorphClass()]);

        $page = Livewire::test(EditLanding::class, ['record' => $landing->getRouteKey()]);
        $state = array_values($page->get('data')['blocks']);
        $this->assertSame([$image->getKey()], array_map('intval', (array) $state[0]['data']['image']));
        $page->call('save')->assertHasNoFormErrors();
        $this->assertSame('wide.png', LandingSerializer::toWire($landing->fresh())['blocks'][0]['image']['name']);

        $page->callAction('publish');
        $published = Landing::whereNotNull('published_at')->sole();
        $this->assertSame('wide.png', LandingSerializer::toWire($published)['blocks'][0]['image']['name']);

        // Deleting the entry deletes its items one by one, and their links with them.
        Landing::query()->get()->each->delete();
        $this->assertDatabaseCount('files_related_mph', 0);
    }

    public function test_the_api_refuses_a_zone_to_a_caller_without_the_grant(): void
    {
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->postJson('/api/landings', ['data' => ['title' => 'Home', 'blocks' => [['__component' => 'shared.hero', 'heading' => 'Hi']]]])
            ->assertForbidden();
        $this->assertSame(0, Landing::count());
    }

    /**
     * Strapi lists a zone's items as any; the MCP server checks a call against each component's
     * fields (#128), so an item that names no component of the zone, or holds a field its
     * component lacks or a value of another type, is refused before anything is written.
     */
    public function test_an_mcp_call_is_refused_an_item_its_component_does_not_take(): void
    {
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $owner = AdminUser::forceCreate(['firstname' => 'Admin', 'email' => 'admin@example.test', 'is_active' => true]);
        $grants = ['landing.create', 'landing.read'];
        $owner->givePermissionTo($grants);
        $call = function (array $blocks) use ($owner, $grants): array {
            ['token' => $token] = StrapiAdminTokens::create($owner, ['name' => uniqid('mcp '), 'admin_permissions' => $grants]);

            return (new StrapiMcpServer($token, $owner))->handle([
                'jsonrpc' => '2.0',
                'id' => 1,
                'method' => 'tools/call',
                'params' => ['name' => 'create_landing', 'arguments' => ['data' => ['title' => 'Home', 'blocks' => $blocks]]],
            ])['result'];
        };

        foreach ([
            [['__component' => 'shared.link', 'label' => 'Not in this zone']],
            [['__component' => 'shared.hero', 'heading' => 'Hi', 'unknown' => 'x']],
            [['__component' => 'shared.hero', 'heading' => ['not', 'a', 'string']]],
            [['heading' => 'No component named']],
        ] as $blocks) {
            $refused = $call($blocks);
            $this->assertTrue($refused['isError'] ?? false, json_encode($blocks));
            $this->assertStringStartsWith('Input validation error: Invalid arguments for tool create_landing:', $refused['content'][0]['text']);
        }
        $this->assertSame(0, Landing::count());

        $made = $call([['__component' => 'shared.hero', 'heading' => 'Hi'], ['__component' => 'shared.quantity', 'amount' => 2, 'unit' => 'kg']]);
        $this->assertArrayNotHasKey('isError', $made);
        $this->assertSame(['shared.hero', 'shared.quantity'], $this->components(Landing::query()->sole()));
    }
}
