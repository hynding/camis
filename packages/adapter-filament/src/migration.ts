import type { ContentType } from "@camis/ir-schema";
import { emitField, type FieldEmit } from "./fields";
import { constrainedTo, indexName } from "./identifiers";
import { filamentNames } from "./names";
import type { ForeignKeyColumn, PivotTable } from "./relations";

export const migrationFilename = (ct: ContentType, ordinal: number): string => {
  const table = filamentNames(ct).table;
  return `database/migrations/0001_01_02_${String(ordinal).padStart(6, "0")}_create_${table}_table.php`;
};

export const foreignKeysMigrationFilename = (ct: ContentType, ordinal: number): string =>
  `database/migrations/0001_01_02_${String(ordinal).padStart(6, "0")}_add_${filamentNames(ct).table}_foreign_keys.php`;

/**
 * The migration of the table of a type's relation to itself. It takes no number among the others,
 * so one more such relation, or one fewer, changes no other migration's name.
 */
export const ownPivotMigrationFilename = (pivot: PivotTable): string =>
  `database/migrations/0001_01_03_000002_create_${pivot.table}_table.php`;

export const pivotMigrationFilename = (pivot: PivotTable, ordinal: number): string =>
  `database/migrations/0001_01_02_${String(ordinal).padStart(6, "0")}_create_${pivot.table}_table.php`;

/** A datetime column, `$table->dateTime('x')` or `$table->timestamp('x')`, with millisecond precision. */
export const withMilliseconds = (column: string): string =>
  column.replace(/^(\$table->(?:dateTime|timestamp)\('[^']+')\)/, "$1, 3)");

export const emitMigration = (
  ct: ContentType,
  fkColumns: string[] = [],
  extraEmits: FieldEmit[] = [],
  options: {
    documentId?: boolean;
    draftPublish?: boolean;
    localized?: boolean;
    /** Strapi's createdBy and updatedBy: the users who made and last changed the row. */
    creatorFields?: boolean;
    /** Strapi keeps milliseconds in every datetime column, its own timestamps included. */
    milliseconds?: boolean;
    /** The row a delete keeps, stamped deleted_at (SoftDeletes on the model). */
    softDelete?: boolean;
  } = {},
): string => {
  const names = filamentNames(ct);
  // Strapi 5 addresses a document by documentId, so the Strapi API style needs the column. A
  // draft-and-publish document has two rows, its draft and its published version, and a localized
  // one a row per locale, all sharing it.
  const manyRows = options.draftPublish === true || options.localized === true;
  const documentIdCol = options.documentId
    ? `\n            $table->string('document_id', 24)->${manyRows ? "index" : "unique"}();`
    : "";
  // A document's rows can carry the same values, so a unique field cannot be unique per row (a
  // reported gap).
  const milliseconds = options.milliseconds === true;
  const migration = (e: FieldEmit): string => {
    const column = manyRows ? e.migration.replace("->unique()", "") : e.migration;
    return milliseconds ? withMilliseconds(column) : column;
  };
  const fieldCols = [
    ...ct.fields
      .filter((f) => f.type !== "relation" && f.type !== "component")
      .map((f) => emitField(f)),
    ...extraEmits,
  ].map((e) => `            ${migration(e)};`);
  const publishedAtCol = [
    ...(options.draftPublish
      ? [`            $table->timestamp('published_at'${milliseconds ? ", 3" : ""})->nullable();`]
      : []),
    ...(options.localized ? ["            $table->string('locale', 16)->index();"] : []),
  ];
  const fkCols = [
    ...fkColumns,
    ...(options.creatorFields === true
      ? [
          "$table->foreignId('created_by_id')->nullable()->constrained('admin_users')->nullOnDelete()",
          "$table->foreignId('updated_by_id')->nullable()->constrained('admin_users')->nullOnDelete()",
        ]
      : []),
  ].map((c) => `            ${c};`);
  const columns = [...fieldCols, ...fkCols, ...publishedAtCol].join("\n");
  return `<?php

declare(strict_types=1);

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('${names.table}', function (Blueprint $table): void {
            $table->id();${documentIdCol}
${columns}
            $table->timestamps(${milliseconds ? "3" : ""});${
              options.softDelete === true
                ? `\n            $table->softDeletes(${milliseconds ? "precision: 3" : ""});`
                : ""
            }
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('${names.table}');
    }
};
`;
};

export const emitPivotMigration = (pivot: PivotTable): string => `<?php

declare(strict_types=1);

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('${pivot.table}', function (Blueprint $table): void {
            $table->foreignId('${pivot.leftFk}')${constrainedTo(pivot.table, pivot.leftFk, pivot.leftTable)}->cascadeOnDelete();
            $table->foreignId('${pivot.rightFk}')${constrainedTo(pivot.table, pivot.rightFk, pivot.rightTable)}->cascadeOnDelete();${(pivot.orders ?? []).map((order) => `\n            $table->double('${order}')->nullable();`).join("")}
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('${pivot.table}');
    }
};
`;

/** Constrains keys a create-table migration declared bare, once the tables they point at exist. */
export const emitForeignKeysMigration = (ct: ContentType, keys: ForeignKeyColumn[]): string => {
  const table = filamentNames(ct).table;
  const named = (k: ForeignKeyColumn): string => {
    const name = indexName(table, [k.column], "foreign");
    return name === null ? "" : `, '${name}'`;
  };
  const add = keys.map(
    (k) =>
      `            $table->foreign('${k.column}'${named(k)})->references('id')->on('${k.table}')${k.onDelete};`,
  );
  const drop = keys.map((k) => {
    const name = indexName(table, [k.column], "foreign");
    return `            $table->dropForeign(${name === null ? `['${k.column}']` : `'${name}'`});`;
  });
  return `<?php

declare(strict_types=1);

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('${table}', function (Blueprint $table): void {
${add.join("\n")}
        });
    }

    public function down(): void
    {
        Schema::table('${table}', function (Blueprint $table): void {
${drop.join("\n")}
        });
    }
};
`;
};
