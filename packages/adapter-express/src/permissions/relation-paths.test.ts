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

// A polymorphic link into a type whose condition reads a relation path was checked on the linked
// row alone, so the path was unbound and the link always hidden: the link reads load it too.
describe("a polymorphic link into a type checked through a relation path", () => {
  const withLinks: IrBundle = {
    document: {
      ...bundle.document,
      contentTypes: [
        ...bundle.document.contentTypes,
        {
          name: "Note",
          kind: "collection",
          fields: [
            { type: "polymorphicRelation", name: "subject", many: false },
            { type: "polymorphicRelation", name: "mentions", many: true },
          ],
        },
      ],
    },
    roles: bundle.roles.map((role) => ({
      ...role,
      grants: [...role.grants, { contentType: "Note", actions: ["create", "read", "update"] }],
    })),
  };
  const morphs = () =>
    expressAdapterFor("sqlite")
      .generate(withLinks, { projectName: "estates" })
      .files.find((f) => f.path === "src/morphs.ts")?.content ?? "";

  it("loads a linked entry's relation paths before asking whether the caller may read it", () => {
    expect(morphs()).toContain(
      'import { withRelated, withRelatedAll } from "./permissions/related";',
    );
    expect(morphs()).toContain(
      "return row !== undefined && allowed(link.type, await withRelated(executor, link.type, row));",
    );
    expect(morphs()).toContain(
      "(await withRelatedAll(executor, inverse.owner, await inverse.read(executor, id))).filter(",
    );
  });

  it("leaves a project without relation paths as it was", () => {
    const plain = expressAdapterFor("sqlite")
      .generate({ ...withLinks, roles: [] }, { projectName: "estates" })
      .files.find((f) => f.path === "src/morphs.ts")?.content;
    expect(plain).not.toContain("withRelated");
  });
});
