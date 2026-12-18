import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Expression } from "@camis/expr";
import { evaluate } from "@camis/expr-ts";
import type { GeneratedFile } from "@camis/adapter-kernel";
import { filamentAdapter } from "../../generate";
import { runtimePhp } from "../../runtime-php";
import {
  ownsEventProperty,
  ownsParentTask,
  relationConditionsBundle,
} from "../__fixtures__/relation-conditions";
import { renderEloquent, renderSql, toWhereNode, whereContext } from "./query-ast";

const types = relationConditionsBundle.document.contentTypes;
const event = types.find((c) => c.name === "Event")!;
const v = (name: string): Expression => ({ kind: "var", name });
const lit = (value: string | number | null): Expression => ({ kind: "lit", value });
const titled: Expression = { kind: "eq", left: v("record.title"), right: lit("open day") };

const generated = () => {
  const result = filamentAdapter.generate(relationConditionsBundle, {
    apiStyle: "strapi",
    projectName: "estates",
  });
  const file = (path: string): string =>
    result.files.find((f: GeneratedFile) => f.path === path)?.content ?? "";
  return { result, file };
};

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

// Issue #99: a condition one owning relation deep, record.<relation>.<field>.
describe("a relation path condition on the Filament target", () => {
  it("is enforced, with no gap, where the target reads the related row", () => {
    const { result } = generated();
    expect(result.gaps.gaps.filter((g) => g.feature === "conditionContext")).toEqual([]);
    expect(result.gaps.gaps.filter((g) => g.feature === "listScopeFallback")).toEqual([]);
  });

  it("binds the path in the policy only where the relation holds an entry, read fresh", () => {
    const policy = generated().file("app/Policies/EventPolicy.php");
    expect(policy).toContain(
      "            ...(($viaProperty = $record->property()->first()) === null ? [] : ['record.property.ownerId' => $viaProperty->owner_id]),",
    );
  });

  it("checks a create's condition on the entry it made, before the write commits", () => {
    const { file } = generated();
    const policy = file("app/Policies/EventPolicy.php");
    expect(policy).toContain("public function store(User|AdminUser $user, Event $record): bool");
    const controller = file("app/Http/Controllers/Api/Generated/EventApiController.php");
    const store = controller.slice(controller.indexOf("public function store"));
    expect(store.slice(0, store.indexOf("return response()"))).toContain(
      "$this->authorize('store', $m);",
    );
    // The property's own create holds under a condition too, met by the owner it assigns.
    const property = file("app/Http/Controllers/Api/Generated/PropertyApiController.php");
    expect(file("app/Policies/PropertyPolicy.php")).toContain("public function store(");
    expect(property).toContain("$this->authorize('store', $m);");
  });

  // An admin role's condition holds in the admin panel too: its create and edit pages check the
  // entry as written, inside their transaction, and keep nothing of a refused write.
  it("checks the admin's create and edit on the entry as written, in a transaction", () => {
    const { file } = generated();
    for (const [page, hook, ability] of [
      ["CreateEvent", "afterCreate", "store"],
      ["EditEvent", "afterSave", "update"],
    ] as const) {
      const php = file(`app/Filament/Resources/Events/Pages/${page}.php`);
      expect(php).toContain("protected ?bool $hasDatabaseTransactions = true;");
      expect(php).toContain(`protected function ${hook}(): void`);
      expect(php).toContain(
        `if (Gate::forUser(Filament::auth()->user())->denies('${ability}', $this->getRecord())) {`,
      );
      expect(php).toContain("$this->halt(true);");
    }
    // A type no condition holds writes as before.
    expect(file("app/Filament/Resources/Tasks/Pages/CreateTask.php")).not.toContain("afterCreate");
  });

  // An admin picker offers, and its validation accepts, the entries the role reads (the related
  // model's forAdmin scope, as the Content Manager lists them) and those the record already links,
  // labelled by a placeholder where the role cannot read them; a search finds only the first.
  it("scopes an admin relation picker and its filter to the entries the role reads", () => {
    const { file } = generated();
    const form = file("app/Filament/Resources/Bookings/Schemas/BookingForm.php");
    expect(form).toContain(
      "Select::make('event_id')->relationship(name: 'event', titleAttribute: 'title', modifyQueryUsing: fn ($query, $search, $record) => \\App\\Support\\AdminPickable::query($query, $search, $record, 'event'))->getOptionLabelFromRecordUsing(fn (\\Illuminate\\Database\\Eloquent\\Model $record) => \\App\\Support\\AdminPickable::label($record, 'title'))",
    );
    expect(file("app/Filament/Resources/Bookings/Schemas/BookingsTable.php")).toContain(
      "IsRelatedToOperator::make()->titleAttribute('title')->modifyRelationshipQueryUsing(fn ($query) => $query->forAdmin(\\Filament\\Facades\\Filament::auth()->user()))",
    );
    // A type every admin role reading it reads outright is offered whole, as before.
    expect(file("app/Filament/Resources/Events/Schemas/EventForm.php")).toContain(
      "Select::make('property_id')->relationship(name: 'property', titleAttribute: 'name'),",
    );
  });

  it("keeps each kind of admin picker's held links: to-many, inverse, component and zone", () => {
    const { file } = generated();
    const held = (relation: string): string =>
      `modifyQueryUsing: fn ($query, $search, $record) => \\App\\Support\\AdminPickable::query($query, $search, $record, '${relation}')`;
    const agenda = file("app/Filament/Resources/Agendas/Schemas/AgendaForm.php");
    for (const relation of ["events", "event", "leadEvent"])
      expect(agenda).toContain(held(relation));
    expect(agenda).toContain(
      "Select::make('event_id')->options(fn (?\\Illuminate\\Database\\Eloquent\\Model $record, Select $component) => \\App\\Support\\AdminPickable::options(\\App\\Models\\Event::query(), \\App\\Support\\AdminPickable::zoneHeld($record, AgendaSerializer::ZONES['blocks'], 'blocks', 'shared.slot', $component->getStatePath()), 'title'))->searchable()",
    );
    const property = file("app/Filament/Resources/Properties/Schemas/PropertyForm.php");
    expect(property).toContain(
      `Select::make('events')->multiple()->relationship(name: 'events', titleAttribute: 'title', ${held("events")})->getOptionLabelFromRecordUsing(`,
    );
    expect(file("app/Support/AdminPickable.php")).toBe(
      runtimePhp(new URL("./php/app/Support/AdminPickable.php", import.meta.url)),
    );
    // A type every admin role reads outright is offered as before, and needs no AdminPickable.
    const open = filamentAdapter.generate(
      {
        ...relationConditionsBundle,
        roles: relationConditionsBundle.roles.filter((r) => r.admin !== true),
      },
      { apiStyle: "strapi", projectName: "estates" },
    );
    expect(open.files.some((f) => f.path === "app/Support/AdminPickable.php")).toBe(false);
  });

  // Moving a row through the inverse picker is an update of that row: InverseLinks checks it before
  // and after the write, and the holder's pages write in a transaction so nothing else is kept.
  it("writes an inverse picker's holder in a transaction, the rows it moves checked", () => {
    const { file } = generated();
    for (const page of ["CreateProperty", "EditProperty"]) {
      expect(file(`app/Filament/Resources/Properties/Pages/${page}.php`)).toContain(
        "protected ?bool $hasDatabaseTransactions = true;",
      );
    }
    expect(file("app/Support/InverseLinks.php")).toContain("if ($gate->denies('update', $row)) {");
  });

  it("checks a create's condition on the written row inside its transaction on Strapi's storage too", () => {
    const result = filamentAdapter.generate(relationConditionsBundle, {
      apiStyle: "strapi",
      storageLayout: "strapi",
      projectName: "estates",
    });
    const controller =
      result.files.find(
        (f) => f.path === "app/Http/Controllers/Api/Generated/EventApiController.php",
      )?.content ?? "";
    expect(controller).toContain(
      "            StrapiComponents::apply($m, Event::COMPONENT_MAP, $wire);\n            $this->authorize('store', $m);\n        });",
    );
  });

  it("checks an update's condition again on the entry as written, so it cannot be moved away", () => {
    const controller = generated().file(
      "app/Http/Controllers/Api/Generated/EventApiController.php",
    );
    const update = controller.slice(controller.indexOf("public function update"));
    const body = update.slice(0, update.indexOf("public function", 10));
    const written = body.indexOf("StrapiRelations::link($m, $links, $request->user());");
    expect(written).toBeGreaterThan(-1);
    expect(body.indexOf("$this->authorize('update', $m);", written)).toBeGreaterThan(written);
  });

  it("checks a versioned entry's update again on the draft as written", () => {
    const controller = generated().file(
      "app/Http/Controllers/Api/Generated/ViewingApiController.php",
    );
    const update = controller.slice(controller.indexOf("public function update"));
    const body = update.slice(0, update.indexOf("public function", 10));
    const written = body.indexOf("StrapiRelations::link($m, $links, $request->user());");
    expect(written).toBeGreaterThan(-1);
    expect(body.indexOf("$this->authorize('update', $m);", written)).toBeGreaterThan(written);
  });

  it("lists through whereHas, exactly, so a page counts only the caller's rows", () => {
    const model = generated().file("app/Models/Event.php");
    expect(model).toContain(
      "$q->whereHas('property', function ($q) use ($user) { $q->where($q->qualifyColumn('owner_id'), '=', $user->id); });",
    );
  });
});

describe("toWhereNode over a relation path", () => {
  const ctx = whereContext(event, "laravel", false, types);

  it("compiles to a whereHas on the relation, its column the related query's own", () => {
    const node = toWhereNode(ownsEventProperty, ctx);
    expect(node).toEqual({
      kind: "has",
      relation: "property",
      join: { table: "properties", owner: "events", column: "property_id" },
      node: { kind: "eq", column: "owner_id", value: { kind: "userId" } },
    });
    expect(renderEloquent(node!, "$q", "$user")).toBe(
      "$q->whereHas('property', function ($q) use ($user) { $q->where($q->qualifyColumn('owner_id'), '=', $user->id); });",
    );
  });

  it("is null without the document's types, and before another part of an or", () => {
    expect(toWhereNode(ownsEventProperty, whereContext(event))).toBeNull();
    expect(toWhereNode({ kind: "or", args: [ownsEventProperty, titled] }, ctx)).toBeNull();
    expect(toWhereNode({ kind: "or", args: [titled, ownsEventProperty] }, ctx)).not.toBeNull();
  });

  // Three events: at alice's property, at bob's, at a property nobody owns, and one at none.
  const properties = [
    { id: 1, owner_id: 7 },
    { id: 2, owner_id: 8 },
    { id: 3, owner_id: null },
  ];
  const events = [
    { id: 1, title: "open day", property_id: 1 },
    { id: 2, title: "open day", property_id: 2 },
    { id: 3, title: "viewing", property_id: 3 },
    { id: 4, title: "open day", property_id: null },
  ];
  const ALICE = 7;
  const dataOf = (e: (typeof events)[number]) => {
    const p = properties.find((x) => x.id === e.property_id);
    return {
      "record.title": e.title,
      "record.propertyId": e.property_id,
      "user.id": ALICE,
      ...(p === undefined ? {} : { "record.property.ownerId": p.owner_id }),
    };
  };
  const cases: { name: string; expr: Expression }[] = [
    { name: "owns the property", expr: ownsEventProperty },
    {
      name: "property owned by nobody",
      expr: { kind: "eq", left: v("record.property.ownerId"), right: lit(null) },
    },
    { name: "titled and owned", expr: { kind: "and", args: [titled, ownsEventProperty] } },
    { name: "titled or owned", expr: { kind: "or", args: [titled, ownsEventProperty] } },
  ];

  it.skipIf(!hasPhp())("selects exactly the rows the Ring 1 evaluator accepts, on SQLite", () => {
    const dir = mkdtempSync(join(tmpdir(), "relation-conf-"));
    try {
      for (const c of cases) {
        const node = toWhereNode(c.expr, ctx);
        expect(node, c.name).not.toBeNull();
        const expected = events
          .filter((e) => {
            const r = evaluate(c.expr, dataOf(e));
            return r.ok && r.value === true;
          })
          .map((e) => e.id);
        const sql = (x: number | null): string => (x === null ? "NULL" : String(x));
        const inserts = [
          ...properties.map((p) => `INSERT INTO properties VALUES (${p.id}, ${sql(p.owner_id)});`),
          ...events.map(
            (e) => `INSERT INTO events VALUES (${e.id}, '${e.title}', ${sql(e.property_id)});`,
          ),
        ].join(" ");
        const php = `<?php $db = new PDO('sqlite::memory:'); $db->exec("CREATE TABLE properties (id INTEGER, owner_id INTEGER); CREATE TABLE events (id INTEGER, title TEXT, property_id INTEGER); ${inserts}"); echo json_encode(array_map('intval', $db->query("SELECT id FROM events WHERE ${renderSql(node!, ALICE)} ORDER BY id")->fetchAll(PDO::FETCH_COLUMN)));`;
        const file = join(dir, "q.php");
        writeFileSync(file, php);
        const got = JSON.parse(execFileSync("php", [file], { encoding: "utf8" })) as number[];
        expect(got, c.name).toEqual(expected);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A relation path back to the type itself (Task.parent → Task): Laravel aliases the related
// table inside the relation's subquery, so a column named by the table's own name would read the
// outer row, the task itself, and list what the policy denies. The column is the alias's.
describe("a relation path to the type itself", () => {
  const task = types.find((c) => c.name === "Task")!;

  it("names the target's column through the relation's own query, on both storage layouts", () => {
    const laravel = toWhereNode(ownsParentTask, whereContext(task, "laravel", false, types));
    expect(renderEloquent(laravel!, "$q", "$user")).toBe(
      "$q->whereHas('parent', function ($q) use ($user) { $q->where($q->qualifyColumn('owner_id'), '=', $user->id); });",
    );
    const strapi = renderEloquent(
      toWhereNode(ownsParentTask, whereContext(task, "strapi", false, types))!,
      "$q",
      "$user",
    );
    expect(strapi).toContain("$q->qualifyColumn('id')");
    expect(strapi).not.toContain("'tasks.id'");
  });

  it("lists through the relation's own query in the generated model", () => {
    expect(generated().file("app/Models/Task.php")).toContain(
      "$q->whereHas('parent', function ($q) use ($user) { $q->where($q->qualifyColumn('owner_id'), '=', $user->id); });",
    );
  });

  // Alice's task under Bob's, Bob's under Alice's, a root and one under a parent nobody owns.
  const tasks = [
    { id: 1, owner_id: 7, parent_id: null },
    { id: 2, owner_id: 8, parent_id: null },
    { id: 3, owner_id: 7, parent_id: 2 },
    { id: 4, owner_id: 8, parent_id: 1 },
    { id: 5, owner_id: 7, parent_id: 6 },
    { id: 6, owner_id: null, parent_id: null },
  ];
  const ALICE = 7;

  it.skipIf(!hasPhp())("selects exactly the rows the Ring 1 evaluator accepts, on SQLite", () => {
    const node = toWhereNode(ownsParentTask, whereContext(task, "laravel", false, types));
    const expected = tasks
      .filter((t) => {
        const parent = tasks.find((x) => x.id === t.parent_id);
        const r = evaluate(ownsParentTask, {
          "user.id": ALICE,
          ...(parent === undefined ? {} : { "record.parent.ownerId": parent.owner_id }),
        });
        return r.ok && r.value === true;
      })
      .map((t) => t.id);
    expect(expected).toEqual([4]);
    const dir = mkdtempSync(join(tmpdir(), "self-relation-"));
    try {
      const sql = (x: number | null): string => (x === null ? "NULL" : String(x));
      const inserts = tasks
        .map((t) => `INSERT INTO tasks VALUES (${t.id}, ${sql(t.owner_id)}, ${sql(t.parent_id)});`)
        .join(" ");
      const php = `<?php $db = new PDO('sqlite::memory:'); $db->exec("CREATE TABLE tasks (id INTEGER, owner_id INTEGER, parent_id INTEGER); ${inserts}"); echo json_encode(array_map('intval', $db->query("SELECT id FROM tasks WHERE ${renderSql(node!, ALICE)} ORDER BY id")->fetchAll(PDO::FETCH_COLUMN)));`;
      const file = join(dir, "q.php");
      writeFileSync(file, php);
      expect(JSON.parse(execFileSync("php", [file], { encoding: "utf8" }))).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The Laravel API style lists a type's rows unscoped and creates without a record to check, so a
// read or create condition there is reported rather than silently left out, whatever it reads.
describe("a condition the Laravel API style does not enforce", () => {
  it("is reported for each role reading or creating under one", () => {
    const { gaps } = filamentAdapter.generate(relationConditionsBundle, { projectName: "estates" });
    const reported = gaps.gaps
      .filter((g) => g.feature === "laravelApiCondition")
      .map((g) => [g.location.contentType, g.location.rule, g.severity]);
    expect(reported).toEqual([
      ["Event", "authenticated", "error"],
      ["Event", "authenticated", "error"],
      ["Property", "authenticated", "error"],
      ["Task", "authenticated", "error"],
      ["Viewing", "authenticated", "error"],
      ["Viewing", "authenticated", "error"],
    ]);
    expect(gaps.gaps.find((g) => g.feature === "laravelApiCondition")?.message).toBe(
      'role "authenticated" creates "Event" under a condition, which the Laravel API style does not check (it creates without an entry to check it on); use apiStyle "strapi"',
    );
  });
});
