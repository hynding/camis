import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { embedBundle, embedOptions } from "./__fixtures__/embed";

/** The admin's public-test list: author, question count, newest first, filters, no editing. */
export const withList = (): IrBundle => {
  const bundle = structuredClone(embedBundle);
  const test = bundle.document.contentTypes[1] as unknown as Record<string, unknown>;
  test.options = { softDelete: true };
  test.list = {
    columns: [
      { path: "title", searchable: true, sortable: true },
      { path: "author.name", label: "Author", searchable: true },
      { count: "questions", label: "Questions" },
      { path: "visibility", format: "badge" },
      { path: "createdAt", label: "Created", format: "since", sortable: true },
    ],
    sort: { by: "createdAt", direction: "desc" },
    scope: {
      kind: "eq",
      left: { kind: "var", name: "record.visibility" },
      right: { kind: "lit", value: "public" },
    },
    filters: [
      { name: "visibility", field: "visibility" },
      { name: "trashed", kind: "trashed" },
      { name: "recent", label: "This week", query: "RecentTests" },
      { name: "kind", label: "Kind", query: "TestKind", options: { quiz: "Quiz", exam: "Exam" } },
    ],
    perPage: 20,
    readOnly: true,
  };
  return bundle;
};

describe("a shaped admin list in an embedded panel", () => {
  const result = filamentAdapter.generate(withList(), embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
  const table = content("app/Filament/Resources/Tests/Schemas/TestsTable.php");
  const resource = content("app/Filament/Resources/Tests/TestResource.php");

  it("lists the columns it names, a relation's field and a count among them", async () => {
    expect(table).toContain("TextColumn::make('author.name')->label('Author')->searchable()");
    expect(table).toContain(
      "TextColumn::make('questions_count')->label('Questions')->counts('questions')",
    );
    expect(table).toContain(
      "TextColumn::make('created_at')->label('Created')->since()->sortable()",
    );
    expect(table).toContain("->defaultSort('created_at', 'desc')");
    expect(table).toContain("->defaultPaginationPageOption(20)");
    await expect(table).toMatchFileSnapshot("./__golden__/embed/ShapedTestsTable.php");
  });

  it("filters by a field's values, by the trashed, and through seeded query hooks", async () => {
    expect(table).toContain(
      "SelectFilter::make('visibility')->options(['private' => 'private', 'public' => 'public'])",
    );
    expect(table).toContain("TrashedFilter::make('trashed')");
    expect(table).toContain("Filter::make('recent')->label('This week')->toggle()");
    expect(table).toContain(
      "SelectFilter::make('kind')->label('Kind')->options(['quiz' => 'Quiz', 'exam' => 'Exam'])",
    );
    const hook = result.files.find(
      (f) => f.path === "app/Filament/CamisPanel/Filters/RecentTests.php",
    );
    expect(hook?.mode).toBe("seed");
    await expect(hook!.content).toMatchFileSnapshot("./__golden__/embed/RecentTests.php");
  });

  it("lists, and opens, only the rows its scope holds", async () => {
    expect(resource).toContain("->where('visibility', 'public')");
    await expect(resource).toMatchFileSnapshot("./__golden__/embed/ShapedTestResource.php");
  });

  it("offers no create or edit page on a read-only list", () => {
    expect(resource).not.toContain("'create' =>");
    expect(resource).not.toContain("'edit' =>");
    expect(result.files.some((f) => f.path.endsWith("Pages/CreateTest.php"))).toBe(false);
    expect(result.files.some((f) => f.path.endsWith("Pages/EditTest.php"))).toBe(false);
  });

  it("reports no gap", () => {
    expect(result.gaps.gaps).toEqual([]);
  });
});

describe("a shaped admin list in an app of camis's own", () => {
  it("reports a relation path or count over a relation the IR does not declare", () => {
    const r = filamentAdapter.generate(withList(), { projectName: "classroom" });
    expect(r.gaps.gaps.filter((g) => g.feature === "listPath").map((g) => g.message)).toEqual([
      expect.stringContaining("questions"),
    ]);
  });

  it("refuses a scope that is no query", () => {
    const bundle = withList();
    (bundle.document.contentTypes[1] as unknown as { list: { scope: unknown } }).list.scope = {
      kind: "gt",
      left: { kind: "var", name: "record.title" },
      right: { kind: "lit", value: "a" },
    };
    const r = filamentAdapter.generate(bundle, embedOptions);
    expect(r.gaps.gaps.map((g) => [g.feature, g.severity])).toContainEqual(["listScope", "error"]);
  });
});
