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

/**
 * The same app's people: the users-permissions Users list shows their role and when they were
 * deactivated (columns the app's own migration adds, which the users do not hold), filters by
 * them, offers Deactivate (never on yourself or an admin) and opens a person's detail view.
 */
const people = (): IrBundle =>
  ({
    document: {
      version: 1,
      contentTypes: [
        {
          name: "User",
          kind: "collection",
          builtin: "user",
          fields: [
            { type: "string", name: "username" },
            { type: "email", name: "email" },
            { type: "enumeration", name: "role", values: ["teacher", "admin"] },
            { type: "dateTime", name: "deactivatedAt" },
          ],
          list: {
            columns: [
              { path: "username", searchable: true, sortable: true },
              { path: "email", searchable: true },
              { path: "role", format: "badge" },
              { path: "deactivatedAt", label: "Deactivated", format: "since" },
            ],
            sort: { by: "username", direction: "asc" },
            filters: [
              { name: "role", field: "role" },
              { name: "deactivated", label: "Deactivated", query: "DeactivatedUsers" },
            ],
          },
          actions: [
            {
              name: "deactivate",
              label: "Deactivate",
              color: "danger",
              confirm: "They can no longer sign in.",
              allowWhen: {
                kind: "and",
                args: [
                  { kind: "ne", left: v("record.id"), right: v("user.id") },
                  { kind: "ne", left: v("record.role"), right: lit("admin") },
                ],
              },
              handler: "DeactivateUser",
            },
          ],
          detail: {
            fields: [{ path: "username" }, { path: "role", format: "badge" }],
            relations: [
              {
                relation: "articles",
                target: "Article",
                label: "Articles",
                columns: [{ path: "title" }],
              },
            ],
            widgets: ["UserNumbers"],
          },
        },
        {
          name: "Article",
          kind: "collection",
          fields: [
            { type: "string", name: "title", required: true },
            { type: "relation", name: "author", relationKind: "manyToOne", target: "User" },
          ],
        },
      ],
      components: [],
      widgets: [{ name: "UserNumbers", kind: "stats", title: "Numbers", record: true }],
    },
    roles: [
      {
        name: "Editor",
        admin: true,
        grants: [
          { contentType: "User", actions: ["read", "update"] },
          { contentType: "Article", actions: ["read"] },
        ],
      },
    ],
  }) as unknown as IrBundle;

describe("the admin shaping of the users-permissions Users list", () => {
  const result = filamentAdapter.generate(people(), { projectName: "blog", apiStyle: "strapi" });
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
  const resource = content("app/Filament/Resources/Users/UserResource.php");

  it("lists people as the IR's list says, columns the app keeps among them", async () => {
    expect(resource).toContain("TextColumn::make('role')");
    expect(resource).toContain("TextColumn::make('deactivated_at')->label('Deactivated')->since()");
    expect(resource).toContain("->defaultSort('username', 'asc')");
    expect(resource).toContain("Filter::make('deactivated')");
    await expect(resource).toMatchFileSnapshot("./__golden__/content-manager/UserResource.php");
  });

  it("offers the type's actions behind the user policy, its condition on the app's own column", () => {
    expect(resource).toContain("Action::make('deactivate')");
    expect(resource).toContain(
      "->authorize(fn (User $record): bool => Gate::allows('deactivateAction', $record))",
    );
    const policy = content("app/Policies/UserPolicy.php");
    expect(policy).toContain("public function deactivateAction(");
    expect(policy).toContain("'record.role' => $record->role");
  });

  it("opens a person's detail view with its widgets and related lists", () => {
    expect(resource).toContain("'view' => ViewUser::route('/{record}')");
    expect(resource).toContain("ArticlesRelationManager::class");
    const view = content("app/Filament/Resources/Users/Pages/ViewUser.php");
    expect(view).toContain("Action::make('deactivate')");
    expect(view).toContain("UserNumbers::class");
    expect(
      content("app/Filament/Resources/Users/RelationManagers/ArticlesRelationManager.php"),
    ).toContain("protected static string $relationship = 'articles';");
  });

  it("keeps the app's own columns out of the users' schema and API", () => {
    expect(result.gaps.gaps).toContainEqual(
      expect.objectContaining({
        feature: "builtinUserField",
        location: { contentType: "User", field: "role" },
      }),
    );
    expect(content("app/Http/Serializers/UserSerializer.php")).not.toContain("deactivated");
  });
});
