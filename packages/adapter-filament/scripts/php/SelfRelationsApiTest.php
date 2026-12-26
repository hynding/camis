<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Filament\Resources\Sources\Pages\EditSource;
use App\Models\AdminUser;
use App\Models\Locale;
use App\Models\Memo;
use App\Models\Section;
use App\Models\Source;
use App\Models\Story;
use App\Models\UploadFolder;
use App\Models\User;
use App\Support\StrapiAdminTokens;
use App\Support\StrapiMcpServer;
use Filament\Facades\Filament;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Livewire\Livewire;
use Tests\TestCase;

/**
 * The self-relations fixture on the Strapi API style (scripts/overlay.ts --style strapi --bundle
 * self-relations): REST, GraphQL and MCP read and write a relation of a type to itself in link
 * order from both sides, publishing copies its links, a role's condition holds through it, and an
 * archive carries it (issue #170).
 */
class SelfRelationsApiTest extends TestCase
{
    use RefreshDatabase;

    private User $alice;

    /** @var array<string, string> title → documentId */
    private array $ids = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        $this->alice = $this->account('alice');
    }

    private function account(string $name): User
    {
        $user = User::factory()->create(['username' => $name, 'email' => "{$name}@example.test"]);
        $user->assignRole('authenticated');

        return $user;
    }

    /** @param array<string, mixed> $data */
    private function send(string $method, string $uri, array $data = [], ?User $as = null): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken(($as ?? $this->alice)->createToken('api')->plainTextToken)->json($method, $uri, $data);
    }

    /** @param array<string, mixed> $data */
    private function make(string $type, string $title, array $data = [], string $query = ''): string
    {
        return $this->ids[$title] = (string) $this->send('POST', "/api/{$type}{$query}", ['data' => ['title' => $title, ...$data]])->assertCreated()->json('data.documentId');
    }

    /** @param array<string, mixed> $data */
    private function change(string $type, string $title, array $data, string $query = ''): TestResponse
    {
        return $this->send('PUT', "/api/{$type}/{$this->ids[$title]}{$query}", ['data' => $data]);
    }

    /** @return list<string> the titles one entry's relation lists, in order */
    private function linked(string $type, string $title, string $relation, string $query = ''): array
    {
        return array_column($this->send('GET', "/api/{$type}/{$this->ids[$title]}?populate={$relation}{$query}")->assertOk()->json("data.{$relation}"), 'title');
    }

    public function test_rest_writes_and_reads_both_sides_in_link_order(): void
    {
        foreach (['A', 'B', 'C', 'D'] as $title) {
            $this->make('sources', $title);
        }
        $this->change('sources', 'A', ['kin' => [$this->ids['C'], $this->ids['B']]])->assertOk();
        $this->assertSame(['C', 'B'], $this->linked('sources', 'A', 'kin'));
        $this->assertSame([], $this->linked('sources', 'A', 'kinOf'));
        $this->assertSame(['A'], $this->linked('sources', 'B', 'kinOf'));
        $this->assertSame([], $this->linked('sources', 'B', 'kin'));

        $this->change('sources', 'A', ['kin' => ['connect' => [['documentId' => $this->ids['D'], 'position' => ['before' => $this->ids['B']]]]]])->assertOk();
        $this->assertSame(['C', 'D', 'B'], $this->linked('sources', 'A', 'kin'));
        $this->change('sources', 'A', ['kin' => ['disconnect' => [$this->ids['C']]]])->assertOk();
        $this->assertSame(['D', 'B'], $this->linked('sources', 'A', 'kin'));

        // From the inverse: B is listed by D and then, first, by C.
        $this->change('sources', 'B', ['kinOf' => ['connect' => [$this->ids['D']]]])->assertOk();
        $this->assertSame(['A', 'D'], $this->linked('sources', 'B', 'kinOf'));
        $this->change('sources', 'B', ['kinOf' => ['connect' => [['documentId' => $this->ids['C'], 'position' => ['start' => true]]]]])->assertOk();
        $this->assertSame(['C', 'A', 'D'], $this->linked('sources', 'B', 'kinOf'));
        $this->assertSame(['B'], $this->linked('sources', 'D', 'kin'));
        // Placing B's list moved nothing in A's.
        $this->assertSame(['D', 'B'], $this->linked('sources', 'A', 'kin'));

        // An entry may link itself, and the relation without an inverse is another one.
        $this->change('sources', 'A', ['peers' => [$this->ids['A'], $this->ids['C']]])->assertOk();
        $this->assertSame(['A', 'C'], $this->linked('sources', 'A', 'peers'));
        $this->assertSame(['D', 'B'], $this->linked('sources', 'A', 'kin'));

        $found = fn (string $filter): array => array_column($this->send('GET', "/api/sources?sort=title&{$filter}")->assertOk()->json('data'), 'title');
        $this->assertSame(['A', 'C', 'D'], $found('filters[kin][title][$eq]=B'));
        $this->assertSame(['B', 'D'], $found('filters[kinOf][title][$eq]=A'));
        $this->assertSame(['B'], $found('filters[kinOf][kinOf][title][$eq]=A'));

        // Two levels, each in its own order.
        $deep = $this->send('GET', "/api/sources/{$this->ids['A']}?populate[kin][populate][kinOf][fields][0]=title")->assertOk()->json('data.kin');
        $this->assertSame([['A'], ['C', 'A', 'D']], array_map(fn (array $kin): array => array_column($kin['kinOf'], 'title'), $deep));
    }

    public function test_a_components_relation_to_the_type_holding_it_keeps_its_order(): void
    {
        foreach (['A', 'B', 'C'] as $title) {
            $this->make('sources', $title);
        }
        $related = ['related' => [$this->ids['C'], $this->ids['A'], $this->ids['B']]];
        $this->change('sources', 'A', ['card' => ['label' => 'one', ...$related], 'cards' => [['label' => 'many', ...$related]]])->assertOk();
        $read = $this->send('GET', "/api/sources/{$this->ids['A']}?populate[card][populate]=related&populate[cards][populate]=related")->assertOk()->json('data');
        $this->assertSame(['C', 'A', 'B'], array_column($read['card']['related'], 'title'));
        $this->assertSame(['C', 'A', 'B'], array_column($read['cards'][0]['related'], 'title'));
    }

    public function test_graphql_and_mcp_link_both_sides(): void
    {
        foreach (['A', 'B', 'C'] as $title) {
            $this->make('sources', $title);
        }
        $graphql = fn (string $query): array => $this->send('POST', '/graphql', ['query' => $query])->assertOk()->assertJsonMissingPath('errors')->json('data');
        $graphql("mutation { updateSource(documentId: \"{$this->ids['A']}\", data: { kin: [\"{$this->ids['C']}\", \"{$this->ids['B']}\"] }) { title } }");
        $read = $graphql("{ source(documentId: \"{$this->ids['A']}\") { kin { title kinOf { title } } kinOf { title } } }")['source'];
        $this->assertSame(['kin' => [['title' => 'C', 'kinOf' => [['title' => 'A']]], ['title' => 'B', 'kinOf' => [['title' => 'A']]]], 'kinOf' => []], $read);

        $editor = AdminUser::forceCreate(['firstname' => 'Ed', 'email' => 'ed@example.test', 'is_active' => true]);
        $editor->assignRole('Editor');
        ['token' => $token] = StrapiAdminTokens::create($editor, ['name' => 'mcp', 'admin_permissions' => ['source.read', 'source.update']]);
        $call = fn (string $tool, array $arguments): array => (new StrapiMcpServer($token, $editor))->handle(['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call', 'params' => ['name' => $tool, 'arguments' => $arguments]])['result'];
        $this->assertArrayNotHasKey('isError', $call('update_source', ['documentId' => $this->ids['C'], 'data' => ['title' => 'C', 'kinOf' => ['connect' => [$this->ids['B']]]]]));
        $this->assertSame(['A', 'B'], $this->linked('sources', 'C', 'kinOf'));
        $this->assertSame(['C'], $this->linked('sources', 'B', 'kin'));
        $this->assertArrayNotHasKey('isError', $call('update_source', ['documentId' => $this->ids['A'], 'data' => ['title' => 'A', 'kin' => ['disconnect' => [$this->ids['C']]]]]));
        $this->assertSame(['B'], $this->linked('sources', 'A', 'kin'));
    }

    public function test_links_picked_in_the_admin_take_the_end_of_both_lists(): void
    {
        foreach (['A', 'B', 'C', 'D'] as $title) {
            $this->make('sources', $title);
        }
        $this->change('sources', 'A', ['kin' => [$this->ids['D'], $this->ids['C']]])->assertOk();
        $editor = AdminUser::forceCreate(['firstname' => 'Ed', 'email' => 'ed@example.test', 'is_active' => true]);
        $editor->assignRole('Editor');
        $this->actingAs($editor, 'admin');
        Filament::setCurrentPanel(Filament::getPanel('admin'));
        $row = fn (string $title): Source => Source::where('title', $title)->sole();
        Livewire::test(EditSource::class, ['record' => $row('A')->getRouteKey()])
            ->fillForm(['kin' => [$row('B')->getKey(), $row('C')->getKey(), $row('D')->getKey()]])
            ->call('save')->assertHasNoFormErrors();
        Livewire::test(EditSource::class, ['record' => $row('C')->getRouteKey()])
            ->fillForm(['kinOf' => [$row('B')->getKey(), $row('A')->getKey()]])
            ->call('save')->assertHasNoFormErrors();
        $this->assertSame(['D', 'C', 'B'], $this->linked('sources', 'A', 'kin'));
        $this->assertSame(['A', 'B'], $this->linked('sources', 'C', 'kinOf'));
    }

    public function test_publishing_copies_the_links_in_order_within_each_locale(): void
    {
        Locale::create(['code' => 'fr', 'name' => 'French (fr)']);
        foreach (['One', 'Two', 'Three'] as $title) {
            $this->make('stories', $title, [], '?status=draft');
        }
        $this->change('stories', 'One', ['sequels' => [$this->ids['Three'], $this->ids['Two']]], '?status=draft')->assertOk();
        $this->assertSame(['Three', 'Two'], $this->linked('stories', 'One', 'sequels', '&status=draft'));
        foreach (['Two', 'Three', 'One'] as $title) {
            $this->change('stories', $title, ['title' => $title], '?status=published')->assertOk();
        }
        $this->assertSame(['Three', 'Two'], $this->linked('stories', 'One', 'sequels'));
        $this->assertSame(['Three', 'Two'], $this->linked('stories', 'One', 'sequels', '&status=draft'));
        $this->assertSame(['One'], $this->linked('stories', 'Two', 'prequels'));

        // A second locale's version links that locale's versions, and leaves the first's alone.
        foreach (['Two', 'One'] as $title) {
            $this->change('stories', $title, ['title' => "{$title} fr"], '?locale=fr&status=published')->assertOk();
        }
        $this->change('stories', 'One', ['sequels' => [$this->ids['Two']]], '?locale=fr&status=published')->assertOk();
        $this->assertSame(['Two fr'], $this->linked('stories', 'One', 'sequels', '&locale=fr'));
        $this->assertSame(['Three', 'Two'], $this->linked('stories', 'One', 'sequels'));

        // A link kept to a published row only ever joins rows of one status and locale.
        $pairs = DB::table('story_story_sequels_lnk')->get()->map(fn (object $link): array => [Story::find($link->story_id), Story::find($link->inv_story_id)]);
        $this->assertNotCount(0, $pairs);
        foreach ($pairs as [$from, $to]) {
            $this->assertSame([$from->locale, $from->published_at === null], [$to->locale, $to->published_at === null]);
        }
    }

    public function test_a_condition_holds_through_the_relation(): void
    {
        $bob = $this->account('bob');
        $hers = $this->make('memos', 'Hers');
        $other = $this->make('memos', 'Also hers');
        $his = (string) $this->send('POST', '/api/memos', ['data' => ['title' => 'His']], $bob)->assertCreated()->json('data.documentId');
        $this->change('memos', 'Hers', ['cites' => [$other]])->assertOk();
        $this->assertSame(['Also hers'], $this->linked('memos', 'Hers', 'cites'));

        // Neither side links, nor tells of, a memo the account may not read.
        $links = DB::table('memo_memo_cites_lnk')->count();
        foreach (['cites', 'citedBy'] as $relation) {
            $this->assertContains($this->change('memos', 'Hers', [$relation => ['connect' => [$his]]])->status(), [400, 403], $relation);
        }
        $this->assertSame($links, DB::table('memo_memo_cites_lnk')->count());
        $row = fn (string $id): Memo => Memo::where('document_id', $id)->sole();
        $row($hers)->cites()->attach($row($his)->getKey());
        $row($his)->cites()->attach($row($hers)->getKey());
        $this->assertSame(['Also hers'], $this->linked('memos', 'Hers', 'cites'));
        $this->assertSame([], $this->linked('memos', 'Hers', 'citedBy'));
        $this->assertSame([], $this->send('GET', '/api/memos?filters[cites][title][$eq]=His')->assertOk()->json('data'));
        $this->assertSame([], $this->send('GET', '/api/memos?filters[citedBy][title][$eq]=His')->assertOk()->json('data'));
    }

    public function test_an_archive_carries_the_links_of_each_relation(): void
    {
        foreach (['A', 'B', 'C'] as $title) {
            $this->make('sources', $title);
        }
        $this->change('sources', 'A', ['kin' => [$this->ids['C'], $this->ids['B']], 'peers' => [$this->ids['B']]])->assertOk();
        $this->change('sources', 'B', ['kinOf' => ['connect' => [['documentId' => $this->ids['C'], 'position' => ['start' => true]]]]])->assertOk();
        foreach (['One', 'Two', 'Three'] as $title) {
            $this->make('sections', $title);
        }
        $this->change('sections', 'One', ['children' => [$this->ids['Three'], $this->ids['Two']]])->assertOk();
        $this->change('sections', 'Two', ['follows' => $this->ids['Three']])->assertOk();
        $this->make('tags', 'Red');
        $this->make('posts', 'Post', ['tags' => [$this->ids['Red']]]);
        $file = storage_path('app/self-relations-export');
        try {
            $this->assertSame(0, Artisan::call('strapi:export', ['--file' => $file, '--no-encrypt' => true]), Artisan::output());
            // Strapi's kind of a link from a type to itself, and of no other.
            preg_match_all('/^\{"kind":"([a-z.]+)".*?"left":\{"type":"([^"]+)","field":"([^"]+)"/m', (string) gzdecode((string) file_get_contents("{$file}.tar.gz")), $links, PREG_SET_ORDER);
            $kinds = [];
            foreach ($links as [, $kind, $type, $field]) {
                $kinds["{$type}.{$field}"] = $kind;
            }
            foreach (['source.source.kin', 'source.source.peers', 'section.section.parent', 'section.section.follows'] as $field) {
                $this->assertSame('relation.circular', $kinds["api::{$field}"] ?? null, $field);
            }
            $this->assertSame('relation.basic', $kinds['api::post.post.tags'] ?? null);
            Source::query()->delete();
            $this->assertSame(0, Artisan::call('strapi:import', ['--file' => "{$file}.tar.gz", '--force' => true]), Artisan::output());
        } finally {
            @unlink("{$file}.tar.gz");
        }
        $read = fn (string $title, string $relation): array => Source::where('title', $title)->sole()->{$relation}()->pluck('title')->all();
        $this->assertEqualsCanonicalizing(['C', 'B'], $read('A', 'kin'));
        $this->assertSame(['B'], $read('A', 'peers'));
        $places = DB::table('source_source_kin_lnk')->join('sources as f', 'f.id', '=', 'source_id')->join('sources as t', 't.id', '=', 'inv_source_id')
            ->orderBy('t.title')->orderBy('f.title')->get(['f.title as from', 't.title as to', 'inv_source_ord', 'source_ord'])
            ->map(fn (object $r): array => [$r->from, $r->to, (int) $r->inv_source_ord, (int) $r->source_ord])->all();
        $this->assertSame([['A', 'B', 2, 2], ['C', 'B', 1, 1], ['A', 'C', 1, 1]], $places);
        $this->assertSame(['Three', 'Two'], $this->linked('sections', 'One', 'children'));
        $this->assertSame('Three', Section::where('title', 'Two')->sole()->follows->title);
    }

    /** What the import of an archive says, which can be read once. */
    private function import(string $archive): string
    {
        $status = Artisan::call('strapi:import', ['--file' => $archive, '--force' => true]);
        $output = Artisan::output();
        $this->assertSame(0, $status, $output);

        return $output;
    }

    /**
     * transfer/self-relations-export.tar.gz is Strapi 5.67's own `strapi export` of this model
     * (packages/cli/scripts/self-relations-archive.ts made it): Strapi gives a link from a type to
     * itself a kind of its own.
     */
    public function test_strapis_own_archive_brings_the_links_of_a_type_to_itself(): void
    {
        $archive = base_path('../packages/adapter-filament/src/strapi-api/__fixtures__/transfer/self-relations-export.tar.gz');
        // Twice: the second import first deletes entries that link each other.
        foreach ([1, 2] as $run) {
            $this->assertStringNotContainsString('Not imported: api::', $this->import($archive));
        }
        foreach ([Source::class, Section::class, Story::class] as $model) {
            $this->ids += $model::query()->pluck('document_id', 'title')->all();
        }
        $this->assertSame(['C', 'B'], $this->linked('sources', 'A', 'kin'));
        $this->assertSame(['D', 'A'], $this->linked('sources', 'B', 'kinOf'));
        $this->assertSame(['A', 'C'], $this->linked('sources', 'A', 'peers'));
        $this->assertSame(['Three', 'Two'], $this->linked('sections', 'One', 'children'));
        $this->assertSame('One', Section::where('title', 'Two')->sole()->parent->title);
        $this->assertSame('Three', Section::where('title', 'Two')->sole()->follows->title);
        foreach (['published', 'draft'] as $status) {
            $this->assertSame(['Last', 'Middle'], $this->linked('stories', 'Opening', 'sequels', "&status={$status}"));
            $this->assertSame(['Opening'], $this->linked('stories', 'Last', 'prequels', "&status={$status}"));
        }
        $folder = UploadFolder::where('name', 'Inner')->sole();
        $this->assertSame('Outer', UploadFolder::findOrFail($folder->parent_id)->name);
    }

    public function test_a_link_to_itself_the_import_cannot_keep_is_named(): void
    {
        $archive = (string) gzdecode((string) file_get_contents(base_path('../packages/adapter-filament/src/strapi-api/__fixtures__/transfer/self-relations-export.tar.gz')));
        $file = storage_path('app/self-relations-changed.tar.gz');
        // Each as long as what it replaces, or the archive's sizes would not hold.
        $changes = ['"field":"peers","ref":1' => '"field":"pairs","ref":1', '"field":"kin","ref":4' => '"field":"kin","ref":9'];
        file_put_contents($file, gzencode(str_replace(array_keys($changes), array_values($changes), $archive)));
        try {
            $output = $this->import($file);
        } finally {
            @unlink($file);
        }
        $this->assertStringContainsString('Not imported: api::source.source.pairs', $output);
        $this->assertStringContainsString('Not imported: api::source.source.kin', $output);
        $this->assertSame(2, DB::table('source_source_kin_lnk')->count());
    }
}
