import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";

const v = (name: string) => ({ kind: "var", name });
const lit = (value: unknown) => ({ kind: "lit", value });

/**
 * An app of camis's own in the Strapi API style whose admin moderates articles: Unpublish on the
 * rows (one at a time or selected), an article's detail view with its comments and their own
 * Remove, a filter of the project's own, and a list shape the Content Manager lays out itself.
 */
const moderated = (): IrBundle =>
  ({
    document: {
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            { type: "string", name: "title", required: true },
            { type: "enumeration", name: "visibility", values: ["private", "public"] },
          ],
          list: {
            columns: [
              { path: "title" },
              { path: "visibility", format: "badge" },
              { count: "comments", label: "Comments" },
            ],
            sort: { by: "title", direction: "asc" },
            filters: [{ name: "recent", label: "This week", query: "RecentArticles" }],
          },
          actions: [
            {
              name: "unpublish",
              label: "Unpublish",
              bulk: true,
              color: "warning",
              allowWhen: { kind: "eq", left: v("record.visibility"), right: lit("public") },
              handler: "UnpublishArticle",
            },
          ],
          detail: {
            fields: [{ path: "title" }, { path: "visibility", format: "badge" }],
            relations: [
              {
                relation: "comments",
                target: "Comment",
                label: "Comments",
                columns: [{ path: "body" }, { path: "createdAt", format: "since" }],
              },
            ],
            widgets: ["ArticleNumbers"],
          },
        },
        {
          name: "Comment",
          kind: "collection",
          fields: [
            { type: "text", name: "body", required: true },
            {
              type: "relation",
              name: "article",
              relationKind: "manyToOne",
              target: "Article",
              inverse: "comments",
            },
          ],
          list: { hidden: true },
          actions: [
            {
              name: "remove",
              label: "Remove",
              requires: "delete",
              confirm: "The comment is gone for good.",
              handler: "RemoveComment",
            },
          ],
        },
      ],
      components: [],
      widgets: [{ name: "ArticleNumbers", kind: "stats", title: "Numbers", record: true }],
    },
    roles: [
      {
        name: "Editor",
        admin: true,
        grants: [
          { contentType: "Article", actions: ["read", "update", "delete"] },
          { contentType: "Comment", actions: ["read", "delete"] },
        ],
      },
    ],
  }) as unknown as IrBundle;

describe("admin actions, detail views and filters in the Content Manager", () => {
  const result = filamentAdapter.generate(moderated(), { projectName: "blog", apiStyle: "strapi" });
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
  const table = content("app/Filament/Resources/Articles/Schemas/ArticlesTable.php");

  it("offers the type's actions on its rows beside Strapi's own, behind their policy methods", async () => {
    expect(table).toContain("Action::make('duplicate')");
    expect(table).toContain("Action::make('unpublish')");
    expect(table).toContain(
      "->authorize(fn (Article $record): bool => Gate::allows('unpublishAction', $record))",
    );
    expect(table).toContain("DeleteAction::make()");
    await expect(table).toMatchFileSnapshot("./__golden__/content-manager/ArticlesTable.php");
  });

  it("puts a bulk action in the bulk group, each selected entry checked", () => {
    expect(table).toContain("DeleteBulkAction::make()");
    expect(table).toContain("BulkAction::make('unpublish')");
    expect(table).toContain("->authorizeIndividualRecords('unpublishAction')");
  });

  it("adds the project's own filters to the Content Manager's", () => {
    expect(table).toContain("Filter::make('recent')");
    expect(table).toContain("RecentArticles");
  });

  it("opens an entry on its detail view, with its actions, widgets and related lists", async () => {
    const resource = content("app/Filament/Resources/Articles/ArticleResource.php");
    expect(resource).toContain("'view' => ViewArticle::route('/{record}')");
    expect(resource).toContain("CommentsRelationManager::class");
    expect(table).toContain("ViewAction::make()");
    const view = content("app/Filament/Resources/Articles/Pages/ViewArticle.php");
    expect(view).toContain("Action::make('unpublish')");
    expect(view).toContain("ArticleNumbers::class");
    await expect(view).toMatchFileSnapshot("./__golden__/content-manager/ViewArticle.php");
    const manager = content(
      "app/Filament/Resources/Articles/RelationManagers/CommentsRelationManager.php",
    );
    expect(manager).toContain("Action::make('remove')");
  });

  it("keeps a hidden list out of the menu", () => {
    expect(content("app/Filament/Resources/Comments/CommentResource.php")).toContain(
      "protected static bool $shouldRegisterNavigation = false;",
    );
  });

  it("counts a relation another type declares the inverse of", () => {
    expect(result.gaps.gaps.filter((g) => g.feature === "listPath")).toEqual([]);
  });

  it("reports the list's columns and order as the Content Manager's view configuration's", () => {
    expect(result.gaps.gaps).toContainEqual(
      expect.objectContaining({
        feature: "contentManagerList",
        location: { contentType: "Article" },
        severity: "downgrade",
      }),
    );
  });
});
