<?php

declare(strict_types=1);

// The links of one step of scripts/self-relations-steps.sh, read through the models, and the rows
// the next one has to keep.

use App\Models\Album;
use App\Models\Source;
use App\Models\Tag;
use App\Models\Track;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

$step = (string) getenv('SELF_RELATIONS_STEP');
$synced = getenv('SELF_RELATIONS_WAY') === 'schema-sync';
$same = function (mixed $expected, mixed $actual, string $what) use ($step): void {
    if ($expected !== $actual) {
        fwrite(STDERR, "{$step}, {$what}: expected ".json_encode($expected).', got '.json_encode($actual)."\n");
        exit(1);
    }
};
if ($step === 'dropped') {
    $same(['red'], Tag::query()->pluck('title')->all(), 'the tags');
    foreach (['albums', 'tracks', 'sources', 'source_source_relatives_lnk', 'source_tag'] as $table) {
        $same(false, Schema::hasTable($table), "the table {$table}");
    }
    $same(false, Schema::hasColumn('tags', 'track_id'), "the tags' one-to-one column");
    echo "STEP OK {$step}\n";

    return;
}
$links = fn (string $relation): array => Source::query()->orderBy('title')->get()
    ->mapWithKeys(fn (Source $source): array => [$source->title => $source->{$relation}()->pluck('title')->sort()->values()->all()])
    ->filter()->all();
$source = fn (string $title): Source => Source::query()->where('title', $title)->sole();

if ($step === 'first') {
    foreach (['A', 'B', 'C'] as $title) {
        Source::create(['title' => $title]);
    }
    $source('A')->kin()->attach([$source('B')->getKey(), $source('C')->getKey()]);
    $source('B')->kin()->attach($source('C')->getKey());
}
if ($step === 'inserted') {
    $same([], $links('echoes'), 'a new relation is empty');
    $source('C')->echoes()->attach($source('A')->getKey());
    $source('B')->tags()->attach(Tag::create(['title' => 'red'])->getKey());
}
if ($step === 'renamed') {
    $same([], $links('relatives'), 'a renamed relation is empty');
    // `migrate` leaves the table of the name it had; the sync drops it, as a renamed field's column.
    $same(! $synced, Schema::hasTable('source_source_kin_lnk'), 'the table of its old name');
    $source('A')->relatives()->attach($source('B')->getKey());
} elseif ($step === 'preceded') {
    $same(['A' => ['B']], $links('relatives'), 'relatives');
    $source('A')->tags()->attach(Tag::sole()->getKey());
    $album = Album::create(['title' => 'album']);
    $track = Track::create(['title' => 'track', 'album_id' => $album->getKey()]);
    $album->update(['opener_id' => $track->getKey()]);
    Tag::sole()->update(['track_id' => $track->getKey()]);
    // A table recorded under two numbers, as `migrate` leaves one it was told of twice, goes once.
    DB::table('migrations')->insert(['migration' => '0001_01_02_000098_create_sources_table', 'batch' => 1]);
} else {
    $same(['A' => ['B', 'C'], 'B' => ['C']], $links('kin'), 'kin');
    $same(['B' => ['A'], 'C' => ['A', 'B']], $links('kinOf'), 'kinOf');
}
if ($step === 'inserted' || $step === 'swapped') {
    $same(['C' => ['A']], $links('echoes'), 'echoes');
    $same(['B' => ['red']], $links('tags'), 'tags');
}
if ($step === 'removed') {
    $same(! $synced, Schema::hasTable('source_source_echoes_lnk'), "the removed relation's table");
}
echo "STEP OK {$step}\n";
