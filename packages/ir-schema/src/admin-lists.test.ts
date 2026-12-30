import { describe, expect, it } from "vitest";
import { irDocument } from "./document";

const doc = (list: unknown) => ({
  version: 1,
  components: [],
  contentTypes: [
    {
      name: "Test",
      kind: "collection",
      fields: [
        { type: "string", name: "title" },
        { type: "enumeration", name: "visibility", values: ["private", "public"] },
      ],
      options: { softDelete: true },
      list,
    },
  ],
});
const codes = (v: unknown): unknown[] => {
  const r = irDocument.safeParse(v);
  return r.success
    ? []
    : r.error.issues.map((i) => ("params" in i ? i.params?.irCode : undefined) ?? i.message);
};

const publicOnly = {
  kind: "eq",
  left: { kind: "var", name: "record.visibility" },
  right: { kind: "lit", value: "public" },
};

describe("a content type's admin list", () => {
  it("takes columns (a field, a relation's field, a count), a sort, a scope, filters and a page size", () => {
    expect(
      codes(
        doc({
          columns: [
            { path: "title", searchable: true, sortable: true },
            { path: "author.name", label: "Author", searchable: true },
            { count: "questions", label: "Questions" },
            { path: "createdAt", format: "since" },
          ],
          sort: { by: "createdAt", direction: "desc" },
          scope: publicOnly,
          filters: [
            { name: "visibility", field: "visibility" },
            { name: "trashed", kind: "trashed" },
            { name: "live", label: "Live", query: "LiveTests" },
            { name: "target", label: "Target", query: "TestTarget", options: { course: "Course" } },
          ],
          perPage: 20,
          readOnly: true,
        }),
      ),
    ).toEqual([]);
  });

  it("refuses a path of more than one relation, and a column that is both or neither", () => {
    expect(codes(doc({ columns: [{ path: "author.school.name" }] }))).toContain("list_path_depth");
    expect(codes(doc({ columns: [{ path: "title", count: "questions" }] })).length).toBeGreaterThan(
      0,
    );
    expect(codes(doc({ columns: [{ label: "x" }] })).length).toBeGreaterThan(0);
  });

  it("refuses a filter on a field the type lacks, two filters of one name, and trashed without soft delete", () => {
    expect(codes(doc({ filters: [{ name: "kind", field: "kind" }] }))).toContain(
      "unknown_list_filter_field",
    );
    expect(
      codes(
        doc({
          filters: [
            { name: "a", kind: "trashed" },
            { name: "a", query: "A" },
          ],
        }),
      ),
    ).toContain("duplicate_list_filter");
    const hard = doc({ filters: [{ name: "trashed", kind: "trashed" }] });
    delete (hard.contentTypes[0] as { options?: unknown }).options;
    expect(codes(hard)).toContain("trashed_filter_without_soft_delete");
  });
});
