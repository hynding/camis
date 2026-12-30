<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Schema;

/*
 * A table email_changes that was there before the project asked for accounts.emailChange (#167): one
 * of the project's own flow, say. The migration that creates the flow's has the earlier one's name
 * and never runs, or finds the table there and passes over it. On another table an ask is refused by
 * a column no write gives, or an account's deletion by a change that waits.
 *
 * So the table is made anew, once. With the flow's own columns the rows are links that wait, good for
 * minutes, and go with it: only the flow that mailed them knew which of them a new password had
 * ended, and one of those would work again. A table of other columns may hold anything, so with a row
 * in it this refuses, before it changes anything, until the project has emptied it.
 */
return new class extends Migration
{
    private const TABLE = 'email_changes';

    /** The columns the flow's table has, by name. */
    private const COLUMNS = ['created_at', 'created_by_id', 'document_id', 'expires_at', 'id', 'new_email', 'owner_id', 'token_hash', 'updated_at', 'updated_by_id'];

    public function up(): void
    {
        // camis's own, whose number is the model's to say; the earlier one may be here as well.
        $creates = glob(__DIR__.'/0001_01_02_*_create_email_changes_table.php') ?: [];
        if (count($creates) !== 1) {
            throw new RuntimeException('expected the one migration by which camis creates email_changes, found '.count($creates));
        }
        $this->refuseRowsOfAnother();
        Schema::dropIfExists(self::TABLE);
        (require $creates[0])->up();
    }

    public function down(): void
    {
        // Nothing: the table replaced, and what it held, cannot be brought back.
    }

    private function refuseRowsOfAnother(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }
        $columns = Schema::getColumnListing(self::TABLE);
        sort($columns);
        $foreign = array_diff($columns, self::COLUMNS);
        $missing = array_diff(self::COLUMNS, $columns);
        $rows = Schema::getConnection()->table(self::TABLE)->count();
        if ($rows === 0 || ($foreign === [] && $missing === [])) {
            return;
        }
        $differs = implode(', and ', array_filter([
            $foreign === [] ? '' : 'has '.implode(', ', $foreign).', which the flow does not',
            $missing === [] ? '' : 'lacks '.implode(', ', $missing),
        ]));
        $table = Schema::getConnection()->getTablePrefix().self::TABLE;
        throw new RuntimeException("The table {$table} is not of accounts.emailChange, and holds rows: {$rows}; it {$differs}. The flow needs a table of this name, so this one is to be dropped and made again; nothing of it has been changed yet. Copy the rows you want to keep to a table of another name, empty this one (DELETE FROM {$table};) and run the same command again.");
    }
};
