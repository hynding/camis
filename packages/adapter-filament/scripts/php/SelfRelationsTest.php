<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Sources\Pages\CreateSource;
use App\Filament\Resources\Sources\Pages\EditSource;
use App\Models\AdminUser;
use App\Models\Source;
use Filament\Facades\Filament;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * The self-relations fixture (scripts/overlay.ts --bundle self-relations) on either API style: the
 * models and the admin's forms link an entry to others of its own type, from both sides (issue #170).
 */
class SelfRelationsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $admin = AdminUser::forceCreate(['firstname' => 'Ed', 'email' => 'ed@example.test', 'is_active' => true]);
        $admin->assignRole('Editor');
        $this->actingAs($admin, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
    }

    /** @return list<string> */
    private static function titles(Model $row, string $relation): array
    {
        return $row->{$relation}()->pluck('title')->sort()->values()->all();
    }

    /** @return list<Source> */
    private static function sources(string ...$titles): array
    {
        return array_map(fn (string $title): Source => Source::create(['title' => $title]), $titles);
    }

    public function test_a_type_links_to_itself_from_both_sides(): void
    {
        [$a, $b, $c] = self::sources('A', 'B', 'C');
        $a->kin()->attach([$b->getKey(), $c->getKey()]);
        $c->kinOf()->attach($b->getKey());
        $a->peers()->attach($a->getKey());

        $this->assertSame(['B', 'C'], self::titles($a, 'kin'));
        $this->assertSame([], self::titles($a, 'kinOf'));
        $this->assertSame(['C'], self::titles($b, 'kin'));
        $this->assertSame(['A'], self::titles($b, 'kinOf'));
        $this->assertSame(['A', 'B'], self::titles($c, 'kinOf'));
        $this->assertSame(['A'], self::titles($a, 'peers'));
        $this->assertSame([], self::titles($b, 'peers'));
        $this->assertSame(['A'], Source::whereHas('kin', fn ($query) => $query->where('title', 'B'))->pluck('title')->all());
        $this->assertSame(['C'], Source::whereHas('kinOf', fn ($query) => $query->where('title', 'B'))->pluck('title')->all());
        $this->assertSame(2, Source::withCount('kin')->find($a->getKey())->kin_count);

        // Deleting an entry takes its links from both sides with it.
        $c->delete();
        $this->assertSame(1, DB::table('source_source_kin_lnk')->count());
    }

    public function test_the_admin_form_picks_both_sides(): void
    {
        [$a, $b, $c] = self::sources('A', 'B', 'C');
        Livewire::test(CreateSource::class)
            ->fillForm(['title' => 'D', 'kin' => [$b->getKey(), $a->getKey()], 'kinOf' => [$c->getKey()], 'peers' => [$c->getKey()]])
            ->call('create')
            ->assertHasNoFormErrors();
        $d = Source::where('title', 'D')->sole();
        $this->assertSame(['A', 'B'], self::titles($d, 'kin'));
        $this->assertSame(['C'], self::titles($d, 'kinOf'));
        $this->assertSame(['D'], self::titles($c, 'kin'));

        $page = Livewire::test(EditSource::class, ['record' => $d->getRouteKey()]);
        $this->assertEqualsCanonicalizing([$a->getKey(), $b->getKey()], array_map('intval', $page->get('data.kin')));
        $this->assertSame([$c->getKey()], array_map('intval', $page->get('data.kinOf')));
        $page->fillForm(['kin' => [$a->getKey()], 'kinOf' => []])->call('save')->assertHasNoFormErrors();
        $this->assertSame(['A'], self::titles($d, 'kin'));
        $this->assertSame([], self::titles($d, 'kinOf'));
        $this->assertSame(['C'], self::titles($d, 'peers'));
    }
}
