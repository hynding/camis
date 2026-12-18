import { describe, expect, it } from "vitest";
import type { GeneratedFile } from "@camis/adapter-kernel";
import { filamentAdapter } from "../../generate";
import { inverseWritesBundle } from "../__fixtures__/inverse-writes";

const file = (path: string): string =>
  filamentAdapter
    .generate(inverseWritesBundle, { apiStyle: "strapi", projectName: "estates", graphql: true })
    .files.find((f: GeneratedFile) => f.path === path)?.content ?? "";

// A link written from the side that holds no key is an update of each row it moves: StrapiRelations
// checks it as the writer (the REST caller, which GraphQL's mutations run as through the same
// controllers, or the MCP tool's owner) before the write and on the row as written.
describe("a link written from its inverse side", () => {
  it("is linked as the caller on every REST write, so each row it moves is checked", () => {
    for (const model of ["Property", "Event"]) {
      const controller = file(`app/Http/Controllers/Api/Generated/${model}ApiController.php`);
      const writes = controller.match(/StrapiRelations::link\([^)]*\)\)?;/g) ?? [];
      expect(writes.length, model).toBeGreaterThan(0);
      for (const write of writes)
        expect(write).toBe("StrapiRelations::link($m, $links, $request->user());");
    }
  });

  it("checks the rows moved through a relation the other type holds, and only those", () => {
    const relations = file("app/Support/StrapiRelations.php");
    expect(relations).toContain(
      "return ($relation['holder'] ?? 'self') === 'target' && in_array($relation['kind'], ['hasMany', 'hasOne', 'belongsToMany'], true);",
    );
    expect(relations).toContain("throw new StrapiError(403, 'ForbiddenError', 'Forbidden');");
    expect(file("app/Support/StrapiMcpContentManager.php")).toContain(
      "StrapiRelations::link($row, $links, $this->owner);",
    );
  });

  it("is written by GraphQL through the REST controllers", () => {
    expect(file("app/GraphQL/StrapiGraphql.php")).toContain(
      "$response = app($controller)->{$method}($inner, ...$arguments);",
    );
  });

  // A component's item links as the entry's writer does, at any depth of repeatables and zones.
  it("links a component's items as the entry's writer", () => {
    const agenda = file("app/Http/Controllers/Api/Generated/AgendaApiController.php");
    const syncs = agenda.match(/::syncChildren\([^;]*;/g) ?? [];
    expect(syncs.length).toBeGreaterThan(0);
    for (const sync of syncs)
      expect(sync).toBe("::syncChildren($m, $wire['children'], $request->user());");
    expect(file("app/Http/Serializers/AgendaSerializer.php")).toContain(
      "public static function syncChildren(Agenda $m, array $children, ?Authenticatable $writer = null): void",
    );
    const items = file("app/Support/StrapiItems.php");
    expect(items).toContain("StrapiRelations::link($item, $links, $writer);");
    expect(items).toContain("self::sync($item->{$relation}(), $rows, true, $relation, $writer);");
    expect(file("app/Support/StrapiZones.php")).toContain(
      "StrapiItems::write($item, $row, $writer);",
    );
    expect(file("app/Support/StrapiMcpContentManager.php")).toContain(
      "$serializer::syncChildren($row, $wire['children'], $this->owner);",
    );
  });
});
