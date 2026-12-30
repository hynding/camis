#!/usr/bin/env bash
# A deployment that scaffolds the Laravel app anew on each build (issue #167): two builds made at
# different times by `camis scaffold filament` migrate one database, the one the DB_* variables name,
# in turn; then so does a build after one of before the published migrations had fixed names.
# Usage: DB_CONNECTION=... rescaffold.sh <empty directory>
set -euo pipefail
builds="$1"
cli="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$builds"

fail() { echo "✗ $1" >&2; exit 1; }
artisan() { (cd "$builds/$1" && shift && php artisan "$@"); }
# The value of a PHP expression in an app.
value() { artisan "$1" tinker --execute="echo json_encode($2);" | tail -n 1; }

# With the database's variables set, as a deployment may have them: scaffolding migrates nothing.
build() {
  (cd "$cli" && pnpm exec tsx src/bin.ts scaffold filament "$builds/$1")
  (cd "$cli/../adapter-filament" && pnpm overlay "$builds/$1" --style strapi --bundle email-change)
}

roles='DB::table("roles")->count()'
tokens='Schema::hasTable("personal_access_tokens")'
dated='DB::table("migrations")->where("migration", "like", "2026%")->count()'

build a
[ "$(value a 'count(Schema::getTables(Schema::getCurrentSchemaName()))')" = 0 ] ||
  fail "scaffolding made tables in the database"
# What composer create-project does beside migrating is done.
grep -q '^APP_KEY=base64:' "$builds/a/.env" || fail "the app has no key"
for made in database/database.sqlite bootstrap/cache/packages.php; do
  [ -f "$builds/a/$made" ] || fail "the app has no $made"
done
artisan a migrate --force
artisan a db:seed --class='Database\Seeders\RolePermissionSeeder' --force
kept="$(value a "$roles")"
[ "$kept" -gt 0 ] || fail "the first build seeds no role"
build b
diff -r "$builds/a/database/migrations" "$builds/b/database/migrations" ||
  fail "the migrations of two builds differ"
artisan b migrate --force | tee "$builds/second.log"
grep -q 'Nothing to migrate' "$builds/second.log" || fail "the second build finds something to migrate"

# The same database as an earlier camis left it: the two recorded under the time they were published.
artisan a tinker --execute='
  foreach (["create_personal_access_tokens_table", "create_permission_tables"] as $name) {
      DB::table("migrations")->where("migration", "like", "%_{$name}")->update(["migration" => "2026_01_02_030405_{$name}"]);
  }'
[ "$(value a "$dated")" = 2 ] || fail "the earlier names are not in place"
artisan b migrate --force
[ "$(value b "$roles")" = "$kept" ] || fail "the roles were not kept"
artisan b migrate --force | tee "$builds/third.log"
grep -q 'Nothing to migrate' "$builds/third.log" || fail "a second run finds something to migrate"
# Undoing that deployment takes no table an earlier one made.
artisan b migrate:rollback --force
[ "$(value b "$roles")" = "$kept" ] || fail "undoing the deployment took the roles"
[ "$(value b "$tokens")" = true ] || fail "undoing the deployment took the tokens' table"
artisan b migrate --force
[ "$(value b "$roles")" = "$kept" ] || fail "the roles were not kept"
# Every migration, the published ones included, undoes what it did.
cp "$cli/../adapter-filament/scripts/php/MigrationsRoundTripTest.php" "$builds/b/tests/Feature/"
artisan b test tests/Feature/MigrationsRoundTripTest.php || fail "a rollback leaves another schema than the migration found"
echo "RESCAFFOLD PASS"
