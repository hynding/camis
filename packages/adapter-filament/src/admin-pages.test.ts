import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { embedOptions } from "./__fixtures__/embed";
import { withActions } from "./__fixtures__/panel";

/** A user's detail view with its follows (removable), an analytics page, dashboard widgets. */
const withPages = (): IrBundle => {
  const bundle = withActions();
  const doc = bundle.document as unknown as Record<string, unknown[]> & {
    contentTypes: Record<string, unknown>[];
  };
  doc.contentTypes.push({
    name: "Follow",
    kind: "collection",
    fields: [
      { type: "relation", name: "follower", relationKind: "manyToOne", target: "User" },
      { type: "relation", name: "followed", relationKind: "manyToOne", target: "User" },
    ],
    list: { hidden: true },
    actions: [
      {
        name: "remove",
        label: "Remove",
        requires: "delete",
        confirm: "Remove this follow?",
        handler: "RemoveFollow",
      },
    ],
  });
  doc.contentTypes[0]!.detail = {
    fields: [
      { path: "name" },
      { path: "email" },
      { path: "createdAt", label: "Joined", format: "since" },
    ],
    relations: [
      {
        relation: "follows",
        target: "Follow",
        label: "Follows",
        columns: [
          { path: "followed.name", label: "Follows" },
          { path: "createdAt", format: "since" },
        ],
      },
    ],
    widgets: ["UserCounts", "UserNotices"],
  };
  doc.pages = [
    {
      name: "Analytics",
      title: "Analytics",
      icon: "heroicon-o-chart-bar",
      widgets: ["SiteTotals", "Views"],
    },
    {
      name: "SeededCourses",
      title: "Seeded courses",
      poll: 30,
      actions: [
        {
          name: "seed",
          label: "Seed a course",
          input: [
            { type: "string", name: "course", required: true },
            { type: "email", name: "teacher", required: true },
          ],
          confirm: "Seed this course for this teacher?",
          handler: "SeedCourse",
        },
      ],
    },
  ];
  doc.widgets = [
    { name: "SiteTotals", kind: "stats", poll: 60 },
    {
      name: "RecentUsers",
      kind: "table",
      title: "Recent users",
      columns: [
        { key: "name", label: "Name" },
        { key: "joined", label: "Joined" },
      ],
      dashboard: true,
    },
    { name: "UserCounts", kind: "stats", title: "Activity", record: true },
    {
      name: "UserNotices",
      kind: "table",
      title: "Notifications",
      record: true,
      columns: [{ key: "type", label: "Type" }],
    },
    {
      name: "Views",
      kind: "chart",
      chart: "line",
      title: "Page views",
      filters: [
        { value: "7", label: "Last 7 days" },
        { value: "30", label: "Last 30 days" },
      ],
    },
  ];
  bundle.roles[0]!.grants.push({ contentType: "Follow", actions: ["read", "delete"] });
  return bundle;
};

describe("detail views, pages and widgets in an embedded panel", () => {
  const result = filamentAdapter.generate(withPages(), embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
  const seed = (p: string) => result.files.find((f) => f.path === p && f.mode === "seed");

  it("opens an entry on a read-only detail view with its own actions in the header", async () => {
    const resource = content("app/Filament/Resources/Users/UserResource.php");
    expect(resource).toContain("'view' => ViewUser::route('/{record}')");
    expect(resource).toContain("TextEntry::make('created_at')->label('Joined')->since()");
    expect(resource).toContain("FollowsRelationManager::class");
    const view = content("app/Filament/Resources/Users/Pages/ViewUser.php");
    expect(view).toContain("Action::make('deactivate')");
    await expect(view).toMatchFileSnapshot("./__golden__/embed/ViewUser.php");
  });

  it("goes back to the list once a delete action on the detail view has removed its entry", () => {
    const view = content("app/Filament/Resources/Users/Pages/ViewUser.php");
    expect(view).toContain(
      "if (PanelActions::run(DeleteAccount::class, $record, $data, 'deleteAccountAction')) {",
    );
    expect(view).toContain("$this->redirect(UserResource::getUrl('index'));");
  });

  it("lists a relation's entries under it, with the related type's own actions", async () => {
    const manager = content(
      "app/Filament/Resources/Users/RelationManagers/FollowsRelationManager.php",
    );
    expect(manager).toContain("protected static string $relationship = 'follows';");
    expect(manager).toContain("TextColumn::make('followed.name')->label('Follows')");
    expect(manager).toContain("Action::make('remove')");
    await expect(manager).toMatchFileSnapshot("./__golden__/embed/FollowsRelationManager.php");
  });

  it("keeps a hidden type's resource out of the menu", () => {
    expect(content("app/Filament/Resources/Follows/FollowResource.php")).toContain(
      "protected static bool $shouldRegisterNavigation = false;",
    );
  });

  it("writes a page, its seeded data hook and view, and polls where it says", async () => {
    const page = content("app/Filament/Pages/SeededCourses.php");
    expect(page).toContain("protected string $view = 'filament.pages.seeded-courses';");
    expect(page).toContain("Action::make('seed')");
    // What the page shows is gathered again once its action has run, not at the next poll.
    expect(page).toContain(
      "PanelActions::runOnPage(SeedCourse::class, $data, static::canAccess());\n                    $this->refreshData();",
    );
    await expect(page).toMatchFileSnapshot("./__golden__/embed/SeededCourses.php");
    expect(seed("app/Filament/CamisPanel/Pages/SeededCoursesData.php")).toBeDefined();
    expect(seed("app/Filament/CamisPanel/Actions/SeedCourse.php")?.content).toContain("PageAction");
    const view = seed("resources/views/filament/pages/seeded-courses.blade.php");
    expect(view?.content).toContain("wire:poll.30s");
  });

  it("shows a page's widgets above it", () => {
    expect(content("app/Filament/Pages/Analytics.php")).toContain("SiteTotals::class");
  });

  it("writes stats and table widgets fed by seeded hooks, on the dashboard where they say", async () => {
    const stats = content("app/Filament/Widgets/SiteTotals.php");
    expect(stats).toContain("extends StatsOverviewWidget");
    expect(stats).toContain("protected ?string $pollingInterval = '60s';");
    await expect(stats).toMatchFileSnapshot("./__golden__/embed/SiteTotals.php");
    const table = content("app/Filament/Widgets/RecentUsers.php");
    expect(table).toContain("->records(fn (): array => app(RecentUsersData::class)->rows())");
    expect(table).toContain("protected static bool $isDiscovered = true;");
    expect(stats).toContain("protected static bool $isDiscovered = false;");
    expect(seed("app/Filament/CamisPanel/Widgets/SiteTotalsData.php")).toBeDefined();
  });

  it("lets only the panel's admins open a page, and discovers pages and widgets", async () => {
    expect(content("app/Filament/Pages/Analytics.php")).toContain(
      "public static function canAccess(): bool",
    );
    const provider = content("app/Providers/Filament/PanelPanelProvider.php");
    expect(provider).toContain(
      "->discoverPages(in: app_path('Filament/Pages'), for: 'App\\\\Filament\\\\Pages')",
    );
    expect(provider).toContain(
      "->discoverWidgets(in: app_path('Filament/Widgets'), for: 'App\\\\Filament\\\\Widgets')",
    );
    expect(provider).toContain("Dashboard::class");
  });

  it("reports no gap", () => {
    expect(result.gaps.gaps).toEqual([]);
  });

  it("shows an entry's widgets on its detail view, each fed that entry", async () => {
    const view = content("app/Filament/Resources/Users/Pages/ViewUser.php");
    expect(view).toContain("protected function getHeaderWidgets(): array");
    expect(view).toContain("UserCounts::class");
    expect(view).toContain("UserNotices::class");
    const counts = content("app/Filament/Widgets/UserCounts.php");
    expect(counts).toContain("public ?Model $record = null;");
    expect(counts).toContain("app(UserCountsData::class)->stats($this->record)");
    await expect(counts).toMatchFileSnapshot("./__golden__/embed/UserCounts.php");
    const notices = content("app/Filament/Widgets/UserNotices.php");
    expect(notices).toContain("app(UserNoticesData::class)->rows($this->record)");
    expect(seed("app/Filament/CamisPanel/Widgets/UserCountsData.php")?.content).toContain(
      "implements RecordStatsData",
    );
    expect(seed("app/Filament/CamisPanel/Widgets/UserNoticesData.php")?.content).toContain(
      "public function rows(Model $record): array",
    );
    expect(content("app/Filament/CamisPanel/Contracts/RecordRowsData.php")).toContain(
      "public function rows(Model $record): array;",
    );
  });

  it("draws a chart widget from a seeded hook, with its filters", async () => {
    const chart = content("app/Filament/Widgets/Views.php");
    expect(chart).toContain("extends ChartWidget");
    expect(chart).toContain("return 'line';");
    expect(chart).toContain("app(ViewsData::class)->chart($this->filter)");
    expect(chart).toContain("'7' => 'Last 7 days'");
    await expect(chart).toMatchFileSnapshot("./__golden__/embed/Views.php");
    expect(seed("app/Filament/CamisPanel/Widgets/ViewsData.php")?.content).toContain(
      "public function chart(?string $filter): array",
    );
    expect(content("app/Filament/CamisPanel/Contracts/ChartData.php")).toContain("datasets");
  });
});
