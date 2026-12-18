// A condition one owning relation deep (issue #99), record.property.ownerId == user.id, driven
// over HTTP on the given dialect: each account lists, counts, reads, changes, moves, creates and
// deletes only the events of properties it owns; an event at another's property, at a property
// nobody owns or at none is denied on every path, and a refused write writes nothing. An event's
// note is written only at the open house (a field rule's when reading the path); a flyer is read
// only at a property nobody owns, so one at none is denied; a task is read under its parent's
// owner, a relation back to its own type. CI's
// adapter-express-boot workflow runs it as a step of its own on every leg:
// `pnpm --filter @camis/adapter-express smoke:relations <dialect>`.
import type { Expression } from "@camis/expr";
import type { IrBundle } from "@camis/permissions";
import type { Dialect } from "../src/dialect";
import { fail, smokeProject, waitForServer } from "./smoke-project";

const ownsProperty: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.property.ownerId" },
  right: { kind: "var", name: "user.id" },
};
const v = (name: string): Expression => ({ kind: "var", name });
const grants = [
  { contentType: "Property", actions: ["create", "read", "update", "delete"] },
  {
    contentType: "Event",
    actions: ["create", "read", "update", "delete"],
    condition: ownsProperty,
    fieldRules: [
      {
        field: "note",
        access: "write",
        when: {
          kind: "eq",
          left: v("record.property.name"),
          right: { kind: "lit", value: "Open House" },
        },
      },
    ],
  },
  { contentType: "Flyer", actions: ["create"] },
  {
    contentType: "Flyer",
    actions: ["read"],
    condition: {
      kind: "eq",
      left: v("record.property.ownerId"),
      right: { kind: "lit", value: null },
    },
  },
  { contentType: "Task", actions: ["create"] },
  {
    contentType: "Task",
    actions: ["read"],
    condition: { kind: "eq", left: v("record.parent.ownerId"), right: v("user.id") },
  },
];

// The dev store signs in one account per role: alice (id 1) and bob (id 2).
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Property",
        kind: "collection",
        fields: [
          { type: "string", name: "name" },
          { type: "integer", name: "ownerId" },
        ],
      },
      {
        name: "Event",
        kind: "collection",
        fields: [
          { type: "string", name: "title" },
          { type: "string", name: "note" },
          { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
        ],
      },
      {
        name: "Flyer",
        kind: "collection",
        fields: [
          { type: "string", name: "title" },
          { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
        ],
      },
      {
        name: "Task",
        kind: "collection",
        fields: [
          { type: "string", name: "title" },
          { type: "integer", name: "ownerId" },
          { type: "relation", name: "parent", relationKind: "manyToOne", target: "Task" },
        ],
      },
    ],
    components: [],
  } as IrBundle["document"],
  roles: [
    { name: "alice", grants },
    { name: "bob", grants },
  ] as IrBundle["roles"],
};

const headers = { "content-type": "application/json" };

const run = async (dialect: Dialect): Promise<void> => {
  const port = Number(process.env.CAMIS_EXPRESS_PORT ?? 3240);
  const project = await smokeProject(bundle, dialect, "relations", port);
  const base = `http://127.0.0.1:${port}`;
  const login = async (email: string): Promise<string> => {
    const res = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: "dev" }),
    });
    if (res.status !== 200) fail(`login ${email} → ${res.status}`);
    return ((await res.json()) as { token: string }).token;
  };
  const as = (token: string) => async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: { ...headers, authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      range: res.headers.get("content-range"),
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
    };
  };
  const id = (r: { body: unknown }): number => (r.body as { id: number }).id;
  const titles = (r: { body: unknown }): string[] =>
    (r.body as { title: string }[]).map((e) => e.title).sort();
  try {
    project.start();
    await waitForServer(`${base}/api/properties`);
    const alice = as(await login("alice@example.com"));
    const bob = as(await login("bob@example.com"));

    const mine = id(await alice("POST", "/properties", { name: "Alice House", owner_id: 1 }));
    const theirs = id(await bob("POST", "/properties", { name: "Bob House", owner_id: 2 }));
    const nobodys = id(await alice("POST", "/properties", { name: "Empty", owner_id: null }));
    const made = await alice("POST", "/events", { title: "alice day", property_id: mine });
    if (made.status !== 201) fail(`create at an owned property → ${made.status}`);
    const aliceEvent = id(made);
    const bobEvent = id(await bob("POST", "/events", { title: "bob day", property_id: theirs }));

    // Creates at another's property, at a property nobody owns and at none are refused.
    for (const body of [
      { title: "planted", property_id: theirs },
      { title: "planted", property_id: nobodys },
      { title: "planted" },
    ]) {
      const refused = await alice("POST", "/events", body);
      if (refused.status !== 403) fail(`create ${JSON.stringify(body)} → ${refused.status}`);
    }

    // A list holds and counts only the caller's events.
    const listed = await alice("GET", "/events");
    if (JSON.stringify(titles(listed)) !== JSON.stringify(["alice day"]))
      fail(`alice lists ${JSON.stringify(listed.body)}`);
    if (!listed.range?.endsWith("/1")) fail(`alice's list counts ${listed.range}`);
    if (JSON.stringify(titles(await bob("GET", "/events"))) !== JSON.stringify(["bob day"]))
      fail("bob lists another's events");

    // Another's event is not found, changed, moved to the caller's property nor deleted.
    if ((await alice("GET", `/events/${bobEvent}`)).status !== 404) fail("alice reads bob's event");
    for (const body of [{ title: "taken" }, { property_id: mine }]) {
      const r = await alice("PATCH", `/events/${bobEvent}`, body);
      if (r.status !== 404)
        fail(`alice updates bob's event with ${JSON.stringify(body)} → ${r.status}`);
    }
    if ((await alice("DELETE", `/events/${bobEvent}`)).status !== 404)
      fail("alice deletes bob's event");
    const kept = await bob("GET", `/events/${bobEvent}`);
    if ((kept.body as { title?: string; property_id?: number }).title !== "bob day")
      fail(`bob's event changed: ${JSON.stringify(kept.body)}`);

    // The caller's event moved away from its property is refused and left as it was.
    for (const to of [theirs, nobodys, null]) {
      const r = await alice("PATCH", `/events/${aliceEvent}`, { title: "moved", property_id: to });
      if (r.status !== 403) fail(`moving alice's event to ${to} → ${r.status}`);
    }
    const still = await alice("GET", `/events/${aliceEvent}`);
    if ((still.body as { title?: string }).title !== "alice day")
      fail(`a refused move changed the event: ${JSON.stringify(still.body)}`);

    // A property changing hands takes its events with it.
    if ((await bob("PATCH", `/properties/${theirs}`, { owner_id: 1 })).status !== 200)
      fail("bob gives his property away");
    if (
      JSON.stringify(titles(await alice("GET", "/events"))) !==
      JSON.stringify(["alice day", "bob day"])
    )
      fail("alice does not list the events of the property she now owns");
    if ((await bob("GET", `/events/${bobEvent}`)).status !== 404) fail("bob still reads the event");

    // An update of the caller's own event, checked again on the entry as written, is kept.
    const renamed = await alice("PATCH", `/events/${aliceEvent}`, { title: "alice renamed" });
    if (renamed.status !== 200) fail(`alice renames her event → ${renamed.status}`);
    if ((renamed.body as { title?: string }).title !== "alice renamed")
      fail(`the rename was not kept: ${JSON.stringify(renamed.body)}`);

    // A field rule's when reads the path too: the note is written only at the open house.
    const openHouse = id(await alice("POST", "/properties", { name: "Open House", owner_id: 1 }));
    const atOpen = id(
      await alice("POST", "/events", { title: "open", note: "first", property_id: openHouse }),
    );
    const noted = await alice("PATCH", `/events/${atOpen}`, { note: "second" });
    if ((noted.body as { note?: string }).note !== "second")
      fail(`the note at the open house was not written: ${JSON.stringify(noted.body)}`);
    const created = (await alice("GET", `/events/${atOpen}`)).body as { note?: string };
    if (created.note !== "second") fail(`the note reads ${JSON.stringify(created)}`);
    const stripped = await alice("PATCH", `/events/${aliceEvent}`, { note: "planted" });
    if ((stripped.body as { note?: string | null }).note === "planted")
      fail("a note was written away from the open house");

    // A path equal to null holds where the relation holds an entry whose value is null, never
    // where it holds none.
    const atNobody = id(
      await alice("POST", "/flyers", { title: "nobody's", property_id: nobodys }),
    );
    const atNone = id(await alice("POST", "/flyers", { title: "none's" }));
    if (JSON.stringify(titles(await alice("GET", "/flyers"))) !== JSON.stringify(["nobody's"]))
      fail("a flyer at no property is listed");
    if ((await alice("GET", `/flyers/${atNone}`)).status !== 404)
      fail("a flyer at no property is read");
    if ((await alice("GET", `/flyers/${atNobody}`)).status !== 200)
      fail("a flyer at nobody's property is not read");

    // A path back to the same type reads the parent's row, not the task's own.
    const bobRoot = id(await bob("POST", "/tasks", { title: "bob root", owner_id: 2 }));
    const aliceRoot = id(await alice("POST", "/tasks", { title: "alice root", owner_id: 1 }));
    const aliceUnderBob = id(
      await alice("POST", "/tasks", { title: "alice under bob", owner_id: 1, parent_id: bobRoot }),
    );
    await bob("POST", "/tasks", { title: "bob under alice", owner_id: 2, parent_id: aliceRoot });
    if (
      JSON.stringify(titles(await alice("GET", "/tasks"))) !== JSON.stringify(["bob under alice"])
    )
      fail("alice lists tasks whose parent she does not own");
    if ((await alice("GET", `/tasks/${aliceUnderBob}`)).status !== 404)
      fail("alice reads her task under bob's");

    if ((await alice("DELETE", `/events/${aliceEvent}`)).status !== 200)
      fail("alice deletes her event");
    console.log(`relation smoke (${dialect}): OK`);
  } finally {
    await project.stop();
  }
};

await run((process.argv[2] ?? "sqlite") as Dialect);
