import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { onDeleteBundle } from "./strapi-api/__fixtures__/on-delete";

// #100: a relation's onDelete. The foreign key states it, and the linked entry's model applies
// restrict and cascade itself (GuardsDependents) so a refused delete answers 409 on every path, and
// a cascade deletes each dependent through its own model, its files and links with it.
const generate = (bundle: IrBundle, options: Record<string, unknown> = {}) =>
  filamentAdapter.generate(bundle, { projectName: "estates", apiStyle: "strapi", ...options });
const content = (files: { path: string; content: string }[], path: string) =>
  files.find((f) => f.path === path)?.content ?? "";
const migrations = (files: { path: string; content: string }[]) =>
  files
    .filter((f) => f.path.startsWith("database/migrations/"))
    .map((f) => f.content)
    .join("\n");

describe("onDelete on the Filament target", () => {
  for (const apiStyle of ["strapi", "laravel"] as const) {
    const { files, gaps } = generate(onDeleteBundle, { apiStyle });

    it(`states it on each foreign key (${apiStyle} API style)`, () => {
      const all = migrations(files);
      for (const clause of ["cascadeOnDelete", "restrictOnDelete", "nullOnDelete"])
        expect(all).toContain(
          `$table->foreignId('property_id')->nullable()->constrained('properties')->${clause}();`,
        );
    });

    it(`has the linked entry's model refuse or cascade its delete (${apiStyle} API style)`, () => {
      const property = content(files, "app/Models/Property.php");
      expect(property).toContain("use GuardsDependents;");
      expect(property).toContain(
        "    protected static function dependents(): array\n    {\n        return [\n            [\\App\\Models\\Event::class, 'property_id', 'cascade'],\n            [\\App\\Models\\Contract::class, 'property_id', 'restrict'],\n        ];\n    }",
      );
      expect(content(files, "app/Models/Concerns/GuardsDependents.php")).toContain(
        "trait GuardsDependents",
      );
      // A contract goes with the event it names.
      expect(content(files, "app/Models/Event.php")).toContain(
        "            [\\App\\Models\\Contract::class, 'event_id', 'cascade'],",
      );
      expect(content(files, "app/Models/Visit.php")).not.toContain("GuardsDependents");
      expect(gaps.gaps.filter((g) => g.feature === "onDelete")).toEqual([]);
    });

    // A cascade back to the type itself, or round through another type, is a cycle the trait
    // walks once (OnDeleteTest deletes both).
    it(`guards each type of a cycle of cascades (${apiStyle} API style)`, () => {
      expect(content(files, "app/Models/Task.php")).toContain(
        "            [\\App\\Models\\Task::class, 'parent_id', 'cascade'],\n            [\\App\\Models\\Milestone::class, 'task_id', 'cascade'],",
      );
      expect(content(files, "app/Models/Milestone.php")).toContain(
        "            [\\App\\Models\\Task::class, 'milestone_id', 'cascade'],",
      );
    });
  }

  // The built-in user's model is the app's own, which camis does not generate: it would neither
  // refuse an account's delete with 409 nor delete a dependent through its model (#100).
  it("is an error on a relation to the built-in user that restricts or cascades, on both API styles", () => {
    const toUser = (apiStyle: "strapi" | "laravel") =>
      generate(
        {
          ...onDeleteBundle,
          document: {
            ...onDeleteBundle.document,
            contentTypes: [
              ...onDeleteBundle.document.contentTypes,
              {
                name: "Note",
                kind: "collection",
                fields: (["restrict", "cascade", "setNull"] as const).map((onDelete) => ({
                  type: "relation" as const,
                  name: `by${onDelete}`,
                  relationKind: "manyToOne" as const,
                  target: "User",
                  onDelete,
                })),
              },
            ],
          },
        },
        { apiStyle },
      ).gaps.gaps.filter((g) => g.feature === "onDelete");
    for (const apiStyle of ["strapi", "laravel"] as const)
      expect(toUser(apiStyle)).toEqual(
        (["restrict", "cascade"] as const).map((onDelete) => ({
          feature: "onDelete",
          location: { contentType: "Note", field: `by${onDelete}` },
          severity: "error",
          message: `"by${onDelete}" states onDelete: ${onDelete} on the built-in user, whose model is the app's own (app/Models/User.php), which camis does not generate: an account's delete would neither be refused with 409 nor delete its dependents through their models (state setNull, or delete them first in a hook)`,
        })),
      );
  });

  // A migration that already ran is not run again: a database an earlier build made keeps the
  // constraint its foreign key had, so the build says how to change it.
  it("tells a project how to change the foreign key a database already has", () => {
    const notices = generate(onDeleteBundle).notices ?? [];
    expect(notices).toContain(
      "\"Event.property\" states onDelete: cascade, which a new database's foreign key states; a database an earlier build migrated keeps the constraint events.property_id had: add a migration of your own under protected/database/migrations that drops it and adds it again, $table->dropForeign(['property_id']); $table->foreign('property_id')->references('id')->on('properties')->cascadeOnDelete();",
    );
    expect(notices.filter((n) => n.includes("states onDelete"))).toHaveLength(8);
  });

  it("leaves a project that states none as it was", () => {
    const plain = generate({
      ...onDeleteBundle,
      document: {
        ...onDeleteBundle.document,
        contentTypes: onDeleteBundle.document.contentTypes.map((ct) => ({
          ...ct,
          fields: ct.fields.map((f) => (f.type === "relation" ? { ...f, onDelete: undefined } : f)),
        })),
      },
    }).files;
    expect(content(plain, "app/Models/Concerns/GuardsDependents.php")).toBe("");
    expect(migrations(plain)).toContain(
      "$table->foreignId('property_id')->nullable()->constrained('properties');",
    );
  });

  it("is an error where a delete of a row is not the delete of its entry, or on Strapi's storage", () => {
    const versioned = generate({
      ...onDeleteBundle,
      document: {
        ...onDeleteBundle.document,
        contentTypes: onDeleteBundle.document.contentTypes.map((ct) =>
          ct.name === "Property" ? { ...ct, options: { draftPublish: true } } : ct,
        ),
      },
    }).gaps.gaps.filter((g) => g.feature === "onDelete");
    expect(versioned.map((g) => [g.severity, g.location.contentType, g.location.field])).toEqual([
      ["error", "Event", "property"],
      ["error", "Contract", "property"],
    ]);
    const storage = generate(onDeleteBundle, { storageLayout: "strapi" }).gaps.gaps.filter(
      (g) => g.feature === "onDelete",
    );
    expect(storage.map((g) => [g.severity, g.location.contentType, g.location.field])).toEqual([
      ["error", "Event", "property"],
      ["error", "Contract", "property"],
      ["error", "Contract", "event"],
      ["error", "Task", "parent"],
      ["error", "Milestone", "task"],
      ["error", "Task", "milestone"],
      ["error", "Book", "shelf"],
    ]);
  });
});
