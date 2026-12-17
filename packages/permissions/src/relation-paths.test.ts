import { describe, expect, it } from "vitest";
import type { Expression } from "@camis/expr";
import type { ContentType } from "@camis/ir-schema";
import {
  conditionHops,
  MAX_RELATION_HOPS,
  relationHops,
  relationPathVariables,
} from "./relation-paths";

const user = {
  name: "User",
  kind: "collection",
  builtin: "user",
  fields: [{ type: "email", name: "email" }],
} as ContentType;
const property: ContentType = {
  name: "Property",
  kind: "collection",
  fields: [
    { type: "string", name: "name" },
    { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
    { type: "relation", name: "tenants", relationKind: "manyToMany", target: "User" },
  ],
} as ContentType;
const event: ContentType = {
  name: "Event",
  kind: "collection",
  fields: [
    { type: "string", name: "title" },
    { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
    { type: "relation", name: "venue", relationKind: "oneToOne", target: "Property" },
    { type: "relation", name: "guests", relationKind: "oneToMany", target: "User" },
  ],
} as ContentType;
const types = [user, property, event];

describe("relationPathVariables", () => {
  it("names record.<relation>.<variable> for each record variable of an owning relation's target", () => {
    const paths = relationPathVariables(event, types);
    expect([...paths.keys()].sort()).toEqual([
      "record.property.name",
      "record.property.ownerId",
      "record.venue.name",
      "record.venue.ownerId",
    ]);
    expect(paths.get("record.property.ownerId")).toEqual({
      relation: "property",
      target: "Property",
      variable: "record.ownerId",
      read: { field: "owner", relation: true, type: "integer" },
    });
  });
  it("follows no to-many relation and no relation of the target: one hop at most", () => {
    const paths = relationPathVariables(event, types);
    expect([...paths.keys()].some((k) => k.startsWith("record.guests."))).toBe(false);
    expect([...paths.keys()].some((k) => k.split(".").length > 3)).toBe(false);
    expect(MAX_RELATION_HOPS).toBe(1);
  });
  it("has none for a relation whose target is not declared", () => {
    expect(relationPathVariables(event, [event]).size).toBe(0);
  });
});

describe("relationHops", () => {
  it("counts the relations a record variable crosses", () => {
    expect(relationHops("record.title")).toBe(0);
    expect(relationHops("record.property.ownerId")).toBe(1);
    expect(relationHops("record.property.owner.email")).toBe(2);
    expect(relationHops("user.id")).toBe(0);
  });
  it("is what a condition reads at most", () => {
    const condition: Expression = {
      kind: "eq",
      left: { kind: "var", name: "record.property.ownerId" },
      right: { kind: "var", name: "user.id" },
    };
    expect(conditionHops(condition)).toBe(1);
  });
});
