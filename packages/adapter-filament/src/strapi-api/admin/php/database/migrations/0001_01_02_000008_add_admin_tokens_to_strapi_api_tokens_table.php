<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Strapi 5's admin tokens share the API tokens' table: a kind tells them apart (a token made before
 * this is a content API token), an admin account owns each, and each keeps the permissions it was
 * given. An account's tokens go with it, as Strapi deletes them.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('strapi_api_tokens', function (Blueprint $table): void {
            $table->string('kind', 16)->default('content-api');
            $table->foreignId('admin_user_owner_id')->nullable()->constrained('admin_users')->cascadeOnDelete();
            $table->json('admin_permissions')->nullable();
        });
    }

    public function down(): void
    {
        // Each only if there: a run cut off may have dropped it.
        if (Schema::hasColumn('strapi_api_tokens', 'kind')) {
            // Without its kind an admin token would pass for a read-only one of the content API.
            DB::table('strapi_api_tokens')->where('kind', 'admin')->delete();
        }
        if (array_filter(Schema::getForeignKeys('strapi_api_tokens'), fn (array $key): bool => $key['columns'] === ['admin_user_owner_id']) !== []) {
            Schema::table('strapi_api_tokens', fn (Blueprint $table) => $table->dropForeign(['admin_user_owner_id']));
        }
        $columns = array_values(array_intersect(['admin_user_owner_id', 'kind', 'admin_permissions'], Schema::getColumnListing('strapi_api_tokens')));
        if ($columns !== []) {
            Schema::table('strapi_api_tokens', fn (Blueprint $table) => $table->dropColumn($columns));
        }
    }
};
