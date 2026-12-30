import { describe, expect, it } from "vitest";
import { irDocument } from "./document";

const base = () => ({
  version: 1,
  components: [],
  contentTypes: [
    { name: "User", kind: "collection", fields: [{ type: "string", name: "name" }] },
    { name: "Follow", kind: "collection", fields: [] },
  ],
});
const codes = (v: unknown): unknown[] => {
  const r = irDocument.safeParse(v);
  return r.success
    ? []
    : r.error.issues.map((i) => ("params" in i ? i.params?.irCode : undefined) ?? i.message);
};

describe("admin pages, widgets and detail views", () => {
  it("takes a detail view, pages with widgets and actions, and widgets", () => {
    const doc = base() as Record<string, unknown> & { contentTypes: Record<string, unknown>[] };
    doc.contentTypes[0]!.detail = {
      fields: [{ path: "name" }],
      relations: [{ relation: "follows", target: "Follow", columns: [{ path: "createdAt" }] }],
    };
    doc.pages = [
      {
        name: "Analytics",
        widgets: ["Totals"],
        poll: 30,
        actions: [{ name: "refresh", handler: "Refresh" }],
      },
    ];
    doc.widgets = [{ name: "Totals", kind: "stats" }];
    expect(codes(doc)).toEqual([]);
  });

  it("refuses a detail relation to an unknown type, a page naming an unknown widget, duplicate names", () => {
    const doc = base() as Record<string, unknown> & { contentTypes: Record<string, unknown>[] };
    doc.contentTypes[0]!.detail = {
      relations: [{ relation: "follows", target: "Nope", columns: [{ path: "id" }] }],
    };
    doc.pages = [{ name: "Analytics", widgets: ["Missing"] }, { name: "Analytics" }];
    doc.widgets = [{ name: "Totals", kind: "table" }];
    const found = codes(doc);
    expect(found).toContain("unknown_detail_target");
    expect(found).toContain("unknown_page_widget");
    expect(found).toContain("duplicate_page");
    expect(found).toContain("table_widget_columns");
  });
});
