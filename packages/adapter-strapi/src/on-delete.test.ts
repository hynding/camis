import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// A relation's onDelete (#100). Strapi keeps every relation in a link table whose rows go with
// either entry, so deleting the linked entry leaves its dependents unlinked: setNull is what Strapi
// does already. It has no attribute to refuse that delete or to delete the dependents with it, and
// a document service middleware doing so was judged unsound to generate unverified (a version's
// row is deleted on publishing and discarding drafts too), so restrict and cascade are errors.
describe("a relation's onDelete, on Strapi", () => {
  const result = strapiAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          { name: "Shelf", kind: "collection", fields: [{ type: "string", name: "name" }] },
          {
            name: "Box",
            kind: "collection",
            fields: [
              {
                type: "relation",
                name: "shelf",
                relationKind: "manyToOne",
                target: "Shelf",
                onDelete: "cascade",
              },
              {
                type: "relation",
                name: "lock",
                relationKind: "manyToOne",
                target: "Shelf",
                onDelete: "restrict",
              },
              {
                type: "relation",
                name: "label",
                relationKind: "manyToOne",
                target: "Shelf",
                onDelete: "setNull",
              },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    },
    { projectName: "shelves" },
  );

  it("keeps the relation a plain attribute in its schema", () => {
    const schema = JSON.parse(
      result.files.find((f) => f.path === "src/api/box/content-types/box/schema.json")!.content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.label).toEqual({
      type: "relation",
      relation: "manyToOne",
      target: "api::shelf.shelf",
    });
  });

  it("reports restrict and cascade as errors and setNull not at all", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "onDelete");
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "error",
        { contentType: "Box", field: "shelf" },
        '"shelf" states onDelete: cascade, which Strapi cannot apply: it keeps relations in link tables, so deleting the linked entry only unlinks it',
      ],
      [
        "error",
        { contentType: "Box", field: "lock" },
        '"lock" states onDelete: restrict, which Strapi cannot apply: it keeps relations in link tables, so deleting the linked entry only unlinks it',
      ],
    ]);
  });
});
