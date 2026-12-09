<?php

declare(strict_types=1);

// camis:schema-sync on the served database (the strapi-api job's matrix: sqlite, mysql, pgsql), where
// the feature tests' in-memory SQLite cannot reach: a dropped column comes back with its foreign key,
// an undeclared column and its index go, a column whose declared type changed is changed (and one
// changed to another group, text to number, converted value by value), an
// abandoned table goes, a renumbered migration is recorded under its new name, and the rows stay.
// Run inside the app:
//   php artisan tinker --execute='require "../packages/adapter-filament/scripts/php/schema-sync-check.php";'

use App\Models\Author;
use App\Models\Post;
use App\Models\Tag;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

$fail = function (string $message): never {
    fwrite(STDERR, "schema sync: {$message}\n");
    exit(1);
};

$tag = Tag::create(['label' => 'kept']);
$author = Author::create(['name' => 'Ann']);
$post = Post::create(['title' => 'kept', 'views' => 3, 'author_id' => $author->id]);

Schema::table('posts', function ($table): void {
    $table->dropForeign(['author_id']);
});
Schema::table('posts', function ($table): void {
    $table->dropColumn(['author_id']);
});
// As if posts.views had been a short text when the database was last synced.
Schema::table('posts', function ($table): void {
    $table->string('views')->nullable()->change();
});
$many = Post::create(['title' => 'many', 'views' => 'many']);
$rounded = Post::create(['title' => 'rounded', 'views' => '7.6']);
Schema::table('tags', function ($table): void {
    $table->string('obsolete')->nullable()->index();
});
// As if tags.label had been a long text when the database was last synced.
Schema::table('tags', function ($table): void {
    $table->text('label')->nullable()->change();
});
$types = \App\Support\CamisSchemaSync::columnTypesPath(DB::connection());
@mkdir(dirname($types), 0777, true);
file_put_contents($types, json_encode(['tags' => ['label' => 'text'], 'posts' => ['views' => 'string(255)']]));
Schema::create('widgets', function ($table): void {
    $table->id();
});
DB::table('migrations')->insert(['migration' => '0001_01_02_000099_create_widgets_table', 'batch' => 1]);
DB::table('migrations')->where('migration', 'like', '%_create_tags_table')->update(['migration' => '0001_01_02_000077_create_tags_table']);

// As if a type with a link were added after the link-order migration ran: its link table is new,
// and the order columns for it are declared by that already-recorded migration.
$linkOrder = glob(database_path('migrations/*_add_link_order_columns.php'))[0] ?? null;
$linkTable = null;
$orderColumn = null;
if ($linkOrder !== null
    && preg_match("/Schema::table\\('([a-z0-9_]+)'.*?->double\\('([a-z0-9_]+)'\\)/s", (string) file_get_contents($linkOrder), $match) === 1) {
    [, $linkTable, $orderColumn] = $match;
    Schema::disableForeignKeyConstraints();
    Schema::drop($linkTable);
    Schema::enableForeignKeyConstraints();
}

if (Artisan::call('camis:schema-sync', ['--force' => true]) !== 0) {
    $fail(Artisan::output());
}

if (! Schema::hasColumn('posts', 'author_id')) {
    $fail('posts.author_id was not added back');
}
if (! in_array(Schema::getColumnType('posts', 'views'), ['integer', 'int', 'int4'], true)) {
    $fail('posts.views was not converted to a number: '.Schema::getColumnType('posts', 'views'));
}
$views = DB::table('posts')->whereIn('id', [$post->id, $many->id, $rounded->id])->orderBy('id')->pluck('views')->map(fn ($v) => $v === null ? null : (int) $v)->all();
if ($views !== [3, null, 8]) {
    $fail('posts.views did not keep the values a number holds: '.json_encode($views));
}
if (DB::connection()->getDriverName() !== 'sqlite'
    && ! collect(Schema::getForeignKeys('posts'))->contains(fn (array $key): bool => $key['columns'] === ['author_id'])) {
    $fail('posts.author_id came back without its foreign key');
}
if (Schema::hasColumn('tags', 'obsolete')) {
    $fail('tags.obsolete was not dropped');
}
if (! in_array(Schema::getColumnType('tags', 'label'), ['varchar', 'character varying'], true)) {
    $fail('tags.label kept its old type: '.Schema::getColumnType('tags', 'label'));
}
if ($linkTable !== null && ! Schema::hasColumn($linkTable, $orderColumn)) {
    $fail("{$linkTable} was created without {$orderColumn}, which the recorded link-order migration declares");
}
if (Schema::hasTable('widgets')) {
    $fail('the abandoned widgets table was not dropped');
}
if (Tag::query()->find($tag->id)?->label !== 'kept' || Post::query()->find($post->id)?->title !== 'kept') {
    $fail('rows were lost');
}
$files = array_map(fn (string $path): string => basename($path, '.php'), glob(database_path('migrations/0001_01_0[23]_*.php')) ?: []);
$recorded = DB::table('migrations')->where('migration', 'like', '0001_01_0%')->where('migration', 'not like', '0001_01_01_%')->pluck('migration')->all();
sort($files);
sort($recorded);
if ($files !== $recorded) {
    $fail('the migrations table does not list the generated migrations: '.json_encode(array_values(array_diff($files, $recorded))).' missing, '.json_encode(array_values(array_diff($recorded, $files))).' stale');
}
echo "SCHEMA SYNC OK\n";
