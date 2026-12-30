import type { EmbedOptions, GeneratedFile } from "@camis/adapter-kernel";
import type { AdminPage, AdminWidget, ContentType, PageAction } from "@camis/ir-schema";
import { actionCode } from "./admin-actions";
import { listCode, listColumnName } from "./admin-lists";
import { emitField } from "./fields";
import { PHP_MARKER } from "./hooks/names";
import { filamentNames, type FilamentNames } from "./names";
import { panelFieldEmit } from "./panel-fields";
import { phpSingleQuoted } from "./php-literal";

const useBlock = (imports: Iterable<string>): string =>
  [...new Set(imports)]
    .sort()
    .map((i) => `use ${i};`)
    .join("\n");

const studly = (name: string): string => name.replace(/^./, (c) => c.toUpperCase());
const kebab = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** Who may open a page or see a widget: the panel's admin roles, embedded (the host signs in). */
const canAccess = (adminRoles: readonly string[] | undefined, kind: "canAccess" | "canView") =>
  adminRoles === undefined
    ? ""
    : `

    public static function ${kind}(): bool
    {
        return in_array(PanelRole::of(Filament::auth()->user()), [${adminRoles.map(phpSingleQuoted).join(", ")}], true);
    }`;
const ACCESS_IMPORTS = ["App\\Filament\\CamisPanel\\PanelRole", "Filament\\Facades\\Filament"];

export const relationManagerClass = (relation: string): string =>
  `${studly(relation)}RelationManager`;

/** The resource members a type's detail view adds: its infolist and its relation lists. */
export const detailMembers = (
  ct: ContentType,
  n: FilamentNames,
): { members: string; imports: string[]; route: string } | undefined => {
  const detail = ct.detail;
  if (detail === undefined) return undefined;
  const ns = `App\\Filament\\Resources\\${n.resourceDir}`;
  const entries = (detail.fields ?? []).map((f) => {
    const format =
      f.format === "badge"
        ? "->badge()"
        : f.format === "dateTime"
          ? "->dateTime()"
          : f.format === "since"
            ? "->since()"
            : "";
    const label = f.label === undefined ? "" : `->label(${phpSingleQuoted(f.label)})`;
    return `            TextEntry::make('${listColumnName(f.path)}')${label}${format},`;
  });
  const managers = (detail.relations ?? []).map((r) => relationManagerClass(r.relation));
  return {
    route: `\n            'view' => View${n.subject}::route('/{record}'),`,
    imports: [
      `${ns}\\Pages\\View${n.subject}`,
      "Filament\\Infolists\\Components\\TextEntry",
      ...managers.map((m) => `${ns}\\RelationManagers\\${m}`),
    ],
    members: `

    public static function infolist(Schema $schema): Schema
    {
        return $schema->components([
${entries.join("\n")}
        ]);
    }${
      managers.length === 0
        ? ""
        : `

    public static function getRelations(): array
    {
        return [
${managers.map((m) => `            ${m}::class,`).join("\n")}
        ];
    }`
    }`,
  };
};

/** A detail view's page, its header holding the type's actions, and a list per relation. */
export const detailFiles = (
  ct: ContentType,
  types: readonly ContentType[],
  secured: boolean,
  embed: boolean,
): GeneratedFile[] => {
  const detail = ct.detail;
  if (detail === undefined) return [];
  const n = filamentNames(ct);
  const ns = `App\\Filament\\Resources\\${n.resourceDir}`;
  const dir = `app/Filament/Resources/${n.resourceDir}`;
  const header = actionCode(
    ct,
    n,
    secured,
    embed,
    "            ",
    `$this->redirect(${n.resourceClass}::getUrl('index'));`,
  );
  const widgets = detail.widgets ?? [];
  const view = `<?php

declare(strict_types=1);

namespace ${ns}\\Pages;

${useBlock([
  `${ns}\\${n.resourceClass}`,
  "Filament\\Resources\\Pages\\ViewRecord",
  ...header.imports,
  ...widgets.map((w) => `App\\Filament\\Widgets\\${w}`),
])}

class View${n.subject} extends ViewRecord
{
    protected static string $resource = ${n.resourceClass}::class;${
      widgets.length === 0
        ? ""
        : `

    protected function getHeaderWidgets(): array
    {
        return [
${widgets.map((w) => `            ${w}::class,`).join("\n")}
        ];
    }`
    }${
      header.recordActions.length === 0
        ? ""
        : `

    protected function getHeaderActions(): array
    {
        return [
            ${header.recordActions.join(",\n            ")},
        ];
    }`
    }
}
`;
  const managers = (detail.relations ?? []).map((r): GeneratedFile => {
    const target = types.find((t) => t.name === r.target)!;
    const tn = filamentNames(target);
    const ownFields: readonly unknown[] = target.fields.filter(
      (f) => f.type !== "relation" && f.type !== "component",
    );
    const shaped = listCode(
      { ...target, list: { columns: r.columns } },
      (f) =>
        ownFields.some((own) => own === f) ? panelFieldEmit(f, emitField(f), embed) : undefined,
      embed,
      [],
    )!;
    const actions = actionCode(target, tn, secured, embed);
    const cls = relationManagerClass(r.relation);
    return {
      path: `${dir}/RelationManagers/${cls}.php`,
      content: `<?php

declare(strict_types=1);

namespace ${ns}\\RelationManagers;

${useBlock([
  "Filament\\Resources\\RelationManagers\\RelationManager",
  "Filament\\Tables\\Table",
  ...shaped.imports,
  ...actions.imports,
])}

class ${cls} extends RelationManager
{
    protected static string $relationship = '${r.relation}';${
      r.label === undefined
        ? ""
        : `\n\n    protected static ?string $title = ${phpSingleQuoted(r.label)};`
    }

    public function table(Table $table): Table
    {
        return $table->columns([
${shaped.columns.map((c) => `            ${c},`).join("\n")}
        ])${
          actions.recordActions.length === 0
            ? ""
            : `
            ->recordActions([
                ${actions.recordActions.join(",\n                ")},
            ])`
        };
    }
}
`,
    };
  });
  return [{ path: `${dir}/Pages/View${n.subject}.php`, content: view }, ...managers];
};

const pageActionCode = (a: PageAction, embed: boolean, imports: Set<string>): string => {
  imports.add("Filament\\Actions\\Action");
  imports.add(`App\\Filament\\CamisPanel\\Actions\\${a.handler}`);
  imports.add("App\\Filament\\CamisPanel\\PanelActions");
  const schema = (a.input ?? []).map((f) => {
    const emit = panelFieldEmit(f, emitField(f, f.name), embed);
    imports.add(emit.formImport);
    (emit.panelFormImports ?? []).forEach((i) => imports.add(i));
    return emit.formComponent;
  });
  const label = a.label ?? studly(a.name);
  return [
    `Action::make('${a.name}')`,
    `->label(${phpSingleQuoted(label)})`,
    ...(a.color === undefined ? [] : [`->color('${a.color}')`]),
    ...(a.confirm === undefined
      ? []
      : ["->requiresConfirmation()", `->modalDescription(${phpSingleQuoted(a.confirm)})`]),
    ...(schema.length === 0
      ? []
      : [
          `->schema([\n${schema.map((s) => `                    ${s},`).join("\n")}\n                ])`,
        ]),
    `->action(function (array $data): void {\n                    PanelActions::runOnPage(${a.handler}::class, $data, static::canAccess());\n                    $this->refreshData();\n                })`,
  ].join("\n                ");
};

const pageClass = (
  p: AdminPage,
  adminRoles: readonly string[] | undefined,
  embed: boolean,
): string => {
  const imports = new Set<string>([
    "Filament\\Pages\\Page",
    "BackedEnum",
    `App\\Filament\\CamisPanel\\Pages\\${p.name}Data`,
    ...(adminRoles === undefined ? [] : ACCESS_IMPORTS),
    ...(p.widgets ?? []).map((w) => `App\\Filament\\Widgets\\${w}`),
  ]);
  const actions = (p.actions ?? []).map((a) => pageActionCode(a, embed, imports));
  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\Pages;

${useBlock(imports)}

class ${p.name} extends Page
{
    protected string $view = 'filament.pages.${kebab(p.name)}';

    protected static ?string $title = ${phpSingleQuoted(p.title ?? p.name)};

    protected static string | BackedEnum | null $navigationIcon = ${phpSingleQuoted(p.icon ?? "heroicon-o-document-text")};

    /** @var array<string, mixed> What ${p.name}Data gives, for the view. */
    public array $data = [];

    /** @var array<string, mixed> The query string the page was opened with, kept for each poll. */
    public array $query = [];

    public function mount(): void
    {
        $this->query = request()->query();
        $this->refreshData();
    }

    public function refreshData(): void
    {
        $this->data = app(${p.name}Data::class)->data($this->query);
    }${canAccess(adminRoles, "canAccess")}${
      (p.widgets ?? []).length === 0
        ? ""
        : `

    protected function getHeaderWidgets(): array
    {
        return [
${(p.widgets ?? []).map((w) => `            ${w}::class,`).join("\n")}
        ];
    }`
    }${
      actions.length === 0
        ? ""
        : `

    protected function getHeaderActions(): array
    {
        return [
            ${actions.join(",\n            ")},
        ];
    }`
    }
}
`;
};

const pageView = (p: AdminPage): string => `<x-filament-panels::page>
    <div${p.poll === undefined ? "" : ` wire:poll.${p.poll}s="refreshData"`}>
        {{-- Hand-written view of ${p.name}: $data holds what ${p.name}Data returns. camis seeds this once. --}}
    </div>
</x-filament-panels::page>
`;

const dataStub = (
  ns: string,
  cls: string,
  contract: string,
  method: string,
  doc: string,
): string => `<?php

declare(strict_types=1);

namespace ${ns};

use App\\Filament\\CamisPanel\\Contracts\\${contract};${method.includes("Model $record") ? "\nuse Illuminate\\Database\\Eloquent\\Model;" : ""}

// Ring 2 ${doc} — hand-written. camis seeds this once and never overwrites it.
final class ${cls} implements ${contract}
{
    ${method}
    {
        // TODO: gather what "${cls}" shows.
        return ${contract === "ChartData" ? "['labels' => [], 'datasets' => []]" : "[]"};
    }
}
`;

/** The contract a widget's hook implements, and the method it calls on it. */
const widgetHook = (
  w: AdminWidget,
): { contract: string; method: string; call: string; params: string } => {
  const record = w.record === true;
  if (w.kind === "chart")
    return {
      contract: "ChartData",
      method: "chart",
      call: "$this->filter",
      params: "?string $filter",
    };
  const method = w.kind === "stats" ? "stats" : "rows";
  const contract = `${record ? "Record" : ""}${w.kind === "stats" ? "StatsData" : "RowsData"}`;
  return {
    contract,
    method,
    call: record ? "$this->record" : "",
    params: record ? "Model $record" : "",
  };
};

const widgetClass = (w: AdminWidget, adminRoles: readonly string[] | undefined): string => {
  const data = `App\\Filament\\CamisPanel\\Widgets\\${w.name}Data`;
  const access = canAccess(adminRoles, "canView");
  const hook = widgetHook(w);
  const fetch = `app(${w.name}Data::class)->${hook.method}(${hook.call})`;
  const discovered = `    protected static bool $isDiscovered = ${w.dashboard === true ? "true" : "false"};`;
  const record =
    w.record === true
      ? `

    public ?Model $record = null;`
      : "";
  const recordImport = w.record === true ? ["Illuminate\\Database\\Eloquent\\Model"] : [];
  const accessImports = adminRoles === undefined ? [] : ACCESS_IMPORTS;
  const heading =
    w.title === undefined
      ? ""
      : `\n\n    protected ?string $heading = ${phpSingleQuoted(w.title)};`;
  const header = (imports: string[]) => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\Widgets;

${useBlock([data, ...imports, ...recordImport, ...accessImports])}
`;
  if (w.kind === "stats") {
    return `${header(["Filament\\Widgets\\StatsOverviewWidget", "Filament\\Widgets\\StatsOverviewWidget\\Stat"])}
class ${w.name} extends StatsOverviewWidget
{
${discovered}${record}

    protected ?string $pollingInterval = ${w.poll === undefined ? "null" : `'${w.poll}s'`};${heading}${access}

    protected function getStats(): array
    {
        return array_map(
            fn (array $stat): Stat => Stat::make($stat['label'], $stat['value'])->description($stat['description'] ?? null),
            ${fetch},
        );
    }
}
`;
  }
  if (w.kind === "chart") {
    const filters = w.filters ?? [];
    return `${header(["Filament\\Widgets\\ChartWidget"])}
class ${w.name} extends ChartWidget
{
${discovered}

    protected int | string | array $columnSpan = 'full';

    protected ?string $pollingInterval = ${w.poll === undefined ? "null" : `'${w.poll}s'`};${heading}${
      filters.length === 0
        ? ""
        : `

    public ?string $filter = ${phpSingleQuoted(filters[0]!.value)};`
    }${access}

    protected function getType(): string
    {
        return '${w.chart ?? "line"}';
    }${
      filters.length === 0
        ? ""
        : `

    protected function getFilters(): ?array
    {
        return [
${filters.map((f) => `            ${phpSingleQuoted(f.value)} => ${phpSingleQuoted(f.label)},`).join("\n")}
        ];
    }`
    }

    protected function getData(): array
    {
        return ${fetch};
    }
}
`;
  }
  return `${header([
    "Filament\\Tables\\Columns\\TextColumn",
    "Filament\\Tables\\Table",
    "Filament\\Widgets\\TableWidget",
  ])}
class ${w.name} extends TableWidget
{
${discovered}${record}

    protected int | string | array $columnSpan = 'full';${access}

    public function table(Table $table): Table
    {
        return $table
            ->heading(${phpSingleQuoted(w.title ?? w.name)})
            ->records(fn (): array => ${fetch})
            ->columns([
${(w.columns ?? []).map((c) => `                TextColumn::make(${phpSingleQuoted(c.key)})->label(${phpSingleQuoted(c.label)}),`).join("\n")}
            ])${w.poll === undefined ? "" : `\n            ->poll('${w.poll}s')`};
    }
}
`;
};

const contract = (name: string, body: string, doc: string): GeneratedFile => ({
  path: `app/Filament/CamisPanel/Contracts/${name}.php`,
  content: `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel\\Contracts;
${body.includes("Authenticatable") ? "\nuse Illuminate\\Contracts\\Auth\\Authenticatable;\n" : ""}${body.includes("Model $record") ? "\nuse Illuminate\\Database\\Eloquent\\Model;\n" : ""}
/** ${doc} */
interface ${name}
{
    ${body}
}
`,
});

/** The document's pages and widgets, their contracts, and their seeded hooks and views. */
export const pageFiles = (
  pages: readonly AdminPage[],
  widgets: readonly AdminWidget[],
  embed: EmbedOptions | undefined,
  adminRoles: readonly string[],
): GeneratedFile[] => {
  const roles = embed === undefined ? undefined : adminRoles;
  const files: GeneratedFile[] = [];
  if (pages.length > 0)
    files.push(
      contract(
        "PageData",
        "/** @param  array<string, mixed>  $query  @return array<string, mixed> */\n    public function data(array $query): array;",
        "What an admin page shows: gathered once it opens, and each time it polls.",
      ),
    );
  if (pages.some((p) => (p.actions ?? []).length > 0))
    files.push(
      contract(
        "PageAction",
        "/** @param  array<string, mixed>  $input */\n    public function handle(array $input, Authenticatable $user): ?string;",
        "What a page's button does, on no entry. Return the notice to show; throw ActionRefused to refuse.",
      ),
    );
  const hooks = new Set(widgets.map((w) => widgetHook(w).contract));
  if (hooks.has("RecordStatsData"))
    files.push(
      contract(
        "RecordStatsData",
        "/** @return list<array{label: string, value: string|int|float, description?: string}> */\n    public function stats(Model $record): array;",
        "The numbers a stats widget shows about one entry, on its detail view.",
      ),
    );
  if (hooks.has("RecordRowsData"))
    files.push(
      contract(
        "RecordRowsData",
        "/** @return array<int|string, array<string, mixed>> */\n    public function rows(Model $record): array;",
        "The rows a table widget lists about one entry, on its detail view, each by its columns' keys.",
      ),
    );
  if (hooks.has("ChartData"))
    files.push(
      contract(
        "ChartData",
        "/** @return array{labels: list<string>, datasets: list<array{label: string, data: list<int|float>}>} */\n    public function chart(?string $filter): array;",
        "The series a chart widget draws, for the filter picked (null when it has none).",
      ),
    );
  if (hooks.has("StatsData"))
    files.push(
      contract(
        "StatsData",
        "/** @return list<array{label: string, value: string|int|float, description?: string}> */\n    public function stats(): array;",
        "The numbers a stats widget shows.",
      ),
    );
  if (hooks.has("RowsData"))
    files.push(
      contract(
        "RowsData",
        "/** @return array<int|string, array<string, mixed>> */\n    public function rows(): array;",
        "The rows a table widget lists, each by its columns' keys.",
      ),
    );
  for (const p of pages) {
    files.push({
      path: `app/Filament/Pages/${p.name}.php`,
      content: pageClass(p, roles, embed !== undefined),
    });
    files.push({
      path: `resources/views/filament/pages/${kebab(p.name)}.blade.php`,
      content: pageView(p),
      mode: "seed",
    });
    files.push({
      path: `app/Filament/CamisPanel/Pages/${p.name}Data.php`,
      content: dataStub(
        "App\\Filament\\CamisPanel\\Pages",
        `${p.name}Data`,
        "PageData",
        "public function data(array $query): array",
        "page data",
      ),
      mode: "seed",
    });
    for (const a of p.actions ?? [])
      files.push({
        path: `app/Filament/CamisPanel/Actions/${a.handler}.php`,
        content: `<?php

declare(strict_types=1);

namespace App\\Filament\\CamisPanel\\Actions;

use App\\Filament\\CamisPanel\\Contracts\\PageAction;
use Illuminate\\Contracts\\Auth\\Authenticatable;

// Ring 2 page action — hand-written. camis seeds this once and never overwrites it.
final class ${a.handler} implements PageAction
{
    public function handle(array $input, Authenticatable $user): ?string
    {
        // TODO: implement "${a.label ?? a.name}" on the ${p.name} page.
        return null;
    }
}
`,
        mode: "seed",
      });
  }
  for (const w of widgets) {
    files.push({ path: `app/Filament/Widgets/${w.name}.php`, content: widgetClass(w, roles) });
    files.push({
      path: `app/Filament/CamisPanel/Widgets/${w.name}Data.php`,
      content: dataStub(
        "App\\Filament\\CamisPanel\\Widgets",
        `${w.name}Data`,
        widgetHook(w).contract,
        `public function ${widgetHook(w).method}(${widgetHook(w).params}): array`,
        "widget data",
      ),
      mode: "seed",
    });
  }
  return files;
};
