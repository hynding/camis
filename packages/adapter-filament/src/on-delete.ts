import type { GeneratedFile, StorageLayout } from "@camis/adapter-kernel";
import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import { filamentNames, snakeColumn } from "./names";
import { runtimePhp } from "./runtime-php";

export const GUARDS_DEPENDENTS_PATH = "app/Models/Concerns/GuardsDependents.php";
const GUARDS_DEPENDENTS = "App\\Models\\Concerns\\GuardsDependents";

/** A relation into a type whose delete it restricts or cascades: the dependent's model and key. */
interface Dependent {
  model: string;
  column: string;
  onDelete: "restrict" | "cascade";
  location: { contentType: string; field: string };
}

/** The relations stating restrict or cascade, by the type they link to. */
const dependentsByTarget = (doc: IrDocument): Map<string, Dependent[]> => {
  const out = new Map<string, Dependent[]>();
  for (const ct of doc.contentTypes)
    for (const f of ct.fields) {
      if (f.type !== "relation" || (f.onDelete !== "restrict" && f.onDelete !== "cascade"))
        continue;
      const list = out.get(f.target) ?? [];
      list.push({
        model: filamentNames(ct).model,
        column: `${snakeColumn(f.name)}_id`,
        onDelete: f.onDelete,
        location: { contentType: ct.name, field: f.name },
      });
      out.set(f.target, list);
    }
  return out;
};

const builtinUser = (doc: IrDocument, type: string): boolean =>
  doc.contentTypes.some((ct) => ct.name === type && ct.builtin === "user");

/**
 * The relations whose restrict or cascade the Filament target cannot honour: one to the built-in
 * user, whose model the app owns (on Laravel's storage layout); on Strapi's storage
 * layout links are rows of a link table, and where the linked type keeps a row per version or locale
 * (`removable`) a row is deleted whenever a draft is published or discarded, which is no delete of
 * the entry.
 */
export const onDeleteGaps = (
  doc: IrDocument,
  storage: StorageLayout,
  removable: (type: string) => boolean,
): CapabilityGap[] =>
  [...dependentsByTarget(doc)].flatMap(([target, dependents]) =>
    storage === "laravel" && builtinUser(doc, target)
      ? dependents.map(
          (d): CapabilityGap => ({
            feature: "onDelete",
            location: d.location,
            severity: "error",
            message: `"${d.location.field}" states onDelete: ${d.onDelete} on the built-in user, whose model is the app's own (app/Models/User.php), which camis does not generate: an account's delete would neither be refused with 409 nor delete its dependents through their models (state setNull, or delete them first in a hook)`,
          }),
        )
      : storage === "strapi" || removable(target)
        ? dependents.map(
            (d): CapabilityGap => ({
              feature: "onDelete",
              location: d.location,
              severity: "error",
              message:
                storage === "strapi"
                  ? `"${d.location.field}" states onDelete: ${d.onDelete}, which Strapi's storage layout, linking entries through a link table, cannot apply`
                  : `"${d.location.field}" states onDelete: ${d.onDelete}, but "${target}" keeps a row per version or locale, deleted on publishing or discarding a draft, so a row's delete is not its entry's`,
            }),
          )
        : [],
  );

/** The trait and `dependents()` the linked type's model takes, if any relation restricts or cascades it. */
export const guardedModel = (
  doc: IrDocument,
  type: string,
): { trait: string; member: string } | undefined => {
  const dependents = dependentsByTarget(doc).get(type);
  if (dependents === undefined) return undefined;
  const rows = dependents
    .map((d) => `            [\\App\\Models\\${d.model}::class, '${d.column}', '${d.onDelete}'],`)
    .join("\n");
  return {
    trait: GUARDS_DEPENDENTS,
    member: `    protected static function dependents(): array\n    {\n        return [\n${rows}\n        ];\n    }`,
  };
};

export const guardsDependentsFiles = (doc: IrDocument): GeneratedFile[] =>
  dependentsByTarget(doc).size === 0
    ? []
    : [
        {
          path: GUARDS_DEPENDENTS_PATH,
          content: runtimePhp(new URL(`./php/${GUARDS_DEPENDENTS_PATH}`, import.meta.url)),
        },
      ];

/**
 * What a project whose database an earlier build migrated does for each relation stating onDelete:
 * the create-table migration that states it has run already, so its foreign key keeps the
 * constraint it had until a migration of the project's own changes it (Laravel's storage layout,
 * where camis writes the migrations).
 */
export const onDeleteNotices = (doc: IrDocument, storage: StorageLayout): string[] =>
  storage !== "laravel"
    ? []
    : doc.contentTypes.flatMap((ct) =>
        ct.fields.flatMap((f) => {
          const clause = f.type === "relation" ? foreignKeyOnDelete(f.onDelete) : undefined;
          if (f.type !== "relation" || clause === undefined) return [];
          const target = doc.contentTypes.find((t) => t.name === f.target);
          if (target === undefined) return [];
          const column = `${snakeColumn(f.name)}_id`;
          const table = filamentNames(ct).table;
          return [
            `"${ct.name}.${f.name}" states onDelete: ${f.onDelete}, which a new database's foreign key states; a database an earlier build migrated keeps the constraint ${table}.${column} had: add a migration of your own under protected/database/migrations that drops it and adds it again, $table->dropForeign(['${column}']); $table->foreign('${column}')->references('id')->on('${filamentNames(target).table}')${clause};`,
          ];
        }),
      );

/** The foreign key's own clause for a relation's onDelete, if it states one. */
export const foreignKeyOnDelete = (onDelete: string | undefined): string | undefined =>
  onDelete === "restrict"
    ? "->restrictOnDelete()"
    : onDelete === "cascade"
      ? "->cascadeOnDelete()"
      : onDelete === "setNull"
        ? "->nullOnDelete()"
        : undefined;
