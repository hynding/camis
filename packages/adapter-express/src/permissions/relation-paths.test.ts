import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { expressAdapterFor } from "../generate";

// Issue #99: a condition one owning relation deep, record.<relation>.<field>.
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Property",
        kind: "collection",
        fields: [{ type: "integer", name: "ownerId" }],
      },
      {
        name: "Event",
        kind: "collection",
        fields: [
          { type: "string", name: "title" },
          { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
        ],
      },
    ],
    components: [],
  },
  roles: [
    {
      name: "member",
      grants: [
        { contentType: "Property", actions: ["read"] },
        {
          contentType: "Event",
          actions: ["create", "read", "update", "delete"],
          condition: {
            kind: "eq",
            left: { kind: "var", name: "record.property.ownerId" },
            right: { kind: "var", name: "user.id" },
          },
        },
      ],
    },
  ],
};

const generated = () => expressAdapterFor("sqlite").generate(bundle, { projectName: "estates" });
const file = (path: string): string =>
  generated().files.find((f) => f.path === path)?.content ?? "";

describe("a relation path condition on the Express target", () => {
  it("is enforced, with no gap", () => {
    expect(generated().gaps.gaps.filter((g) => g.feature === "conditionContext")).toEqual([]);
  });

  it("loads each row's related entry before its condition is asked, on every path", () => {
    const related = file("src/permissions/related.ts");
    expect(related).toContain('"record.property.ownerId"');
    const routes = file("src/routes/events.ts");
    expect(routes).toContain(
      'import { withRelated, withRelatedAll } from "../permissions/related";',
    );
    // The list, a read, a create's data, an update's row before and after, and a delete.
    expect(routes.match(/withRelated\(/g)?.length).toBeGreaterThanOrEqual(6);
    // A type whose conditions read no relation path loads nothing.
    expect(file("src/routes/properties.ts")).not.toContain("withRelated");
  });
});
