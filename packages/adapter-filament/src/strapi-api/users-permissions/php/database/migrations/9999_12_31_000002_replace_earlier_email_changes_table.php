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
 * So the table is made anew, once, and what waits in it goes, never carried over: only its own flow
 * knew which of its links a new password had ended, and one of those would work again. Whatever its
 * shape: one just like the flow's tells nothing of whose links it holds.
 */
return new class extends Migration
{
    public function up(): void
    {
        // Pretending, nothing is to be dropped, and what is created is another migration's to say.
        if (Schema::getConnection()->pretending()) {
            return;
        }
        // camis's own, whose number is the model's to say; the earlier one may be here as well.
        $creates = glob(__DIR__.'/0001_01_02_*_create_email_changes_table.php') ?: [];
        if (count($creates) !== 1) {
            throw new RuntimeException('expected the one migration by which camis creates email_changes, found '.count($creates));
        }
        Schema::dropIfExists('email_changes');
        (require $creates[0])->up();
    }

    public function down(): void
    {
        // What was replaced is gone, and the flow's own table goes with the migration that made it.
    }
};
