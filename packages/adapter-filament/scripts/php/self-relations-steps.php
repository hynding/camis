<?php

declare(strict_types=1);

// The links of one step of scripts/self-relations-steps.sh, read through the models, and the rows
// the next one has to keep.

use App\Models\Source;
use App\Models\Tag;
use Illuminate\Support\Facades\Schema;

$step = (string) getenv('SELF_RELATIONS_STEP');
$synced = getenv('SELF_RELATIONS_WAY') === 'schema-sync';
$same = function (mixed $expected, mixed $actual, string $what) use ($step): void {
    if ($expected !== $actual) {
        fwrite(STDERR, "{$step}, {$what}: expected ".json_encode($expected).', got '.json_encode($actual)."\n");
        exit(1);
    }
};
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
