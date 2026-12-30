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

  it("takes widgets on a detail view that are about its entry, and chart widgets", () => {
    const doc = base() as Record<string, unknown> & { contentTypes: Record<string, unknown>[] };
    doc.contentTypes[0]!.detail = { widgets: ["UserCounts", "UserNotices"] };
    doc.pages = [{ name: "Analytics", widgets: ["Views"] }];
    doc.widgets = [
      { name: "UserCounts", kind: "stats", record: true },
      { name: "UserNotices", kind: "table", record: true, columns: [{ key: "a", label: "A" }] },
      {
        name: "Views",
        kind: "chart",
        chart: "line",
        filters: [
          { value: "7", label: "Last 7 days" },
          { value: "30", label: "Last 30 days" },
        ],
      },
    ];
    expect(codes(doc)).toEqual([]);
  });

  it("refuses a detail widget that is unknown or not about an entry, an entry's widget elsewhere, a chart without its kind", () => {
    const doc = base() as Record<string, unknown> & { contentTypes: Record<string, unknown>[] };
    doc.contentTypes[0]!.detail = { widgets: ["Missing", "Totals"] };
    doc.pages = [{ name: "Analytics", widgets: ["UserCounts"] }];
    doc.widgets = [
      { name: "Totals", kind: "stats" },
      { name: "UserCounts", kind: "stats", record: true, dashboard: true },
      { name: "Views", kind: "chart" },
      { name: "UserViews", kind: "chart", chart: "bar", record: true },
    ];
    const found = codes(doc);
    expect(found).toContain("unknown_detail_widget");
    expect(found).toContain("detail_widget_not_record");
    expect(found.filter((c) => c === "record_widget_placement")).toHaveLength(2);
    expect(found).toContain("chart_widget_type");
    expect(found).toContain("record_chart_widget");
  });
});
