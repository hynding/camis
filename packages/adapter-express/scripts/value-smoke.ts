// A project of every column kind and a manyToOne relation (issue #128), its schema pushed on the
// given dialect, its unsecured and secured APIs driven over HTTP: a value of the wrong type for its
// column (an object or a boolean for a string, a NUL in a string, a string for a number, an id of
// no row), and the delete of a row another type links to, are each answered as the client's error
// (400, or 409 for the delete) before or instead of a database failure, the same on every database,
// and nothing is written. CI's adapter-express-boot workflow runs it as a step of its own on every
// leg: `pnpm --filter @camis/adapter-express smoke:values <dialect>`.
import type { IrBundle } from "@camis/permissions";
import type { Dialect } from "../src/dialect";
import { fail, smokeProject, waitForServer } from "./smoke-project";

const fields = [
  { type: "string", name: "title" },
  { type: "text", name: "body" },
  { type: "integer", name: "count" },
  { type: "float", name: "ratio" },
  { type: "boolean", name: "open" },
  { type: "enumeration", name: "kind", values: ["a", "b"] },
  { type: "date", name: "day" },
  { type: "json", name: "meta" },
  { type: "json", name: "settings", maxBytes: 32 },
  { type: "string", name: "apiKey", writable: false },
  { type: "string", name: "serial", writable: "create" },
  { type: "relation", name: "author", relationKind: "manyToOne", target: "Author" },
] as const;

const MAY_DAY = "2026-05-01";
const MAY_DAY_TEN = "2026-05-01T10:00:00.000Z";

const bundle = (secured: boolean): IrBundle => ({
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Author",
        kind: "collection",
        fields: [{ type: "string", name: "name" }],
      },
      { name: "Post", kind: "collection", fields: [...fields] },
      // A relation's onDelete (#100): a shelf's boxes go with it (their links too), a lock keeps
      // it, a label is left without it. A box goes with its parent box, so boxes each the other's
      // parent are a cycle of cascades, which the database ends.
      { name: "Shelf", kind: "collection", fields: [{ type: "string", name: "name" }] },
      {
        name: "Box",
        kind: "collection",
        fields: [
          {
            type: "relation",
            name: "shelf",
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "cascade",
          },
          {
            type: "relation",
            name: "parent",
            relationKind: "manyToOne",
            target: "Box",
            onDelete: "cascade",
          },
          { type: "polymorphicRelation", name: "refs", many: true },
        ],
      },
      {
        name: "Lock",
        kind: "collection",
        fields: [
          {
            type: "relation",
            name: "shelf",
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "restrict",
          },
        ],
      },
      {
        name: "Label",
        kind: "collection",
        fields: [
          {
            type: "relation",
            name: "shelf",
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "setNull",
          },
        ],
      },
      // A condition reading a date and a date and time compares them as Ring 1 reads a value:
      // the date as YYYY-MM-DD and the instant as the API serves it, on every database.
      {
        name: "Slot",
        kind: "collection",
        fields: [
          { type: "string", name: "label" },
          { type: "date", name: "day" },
          { type: "dateTime", name: "startsAt" },
        ],
      },
    ],
    components: [],
  } as IrBundle["document"],
  roles: secured
    ? [
        {
          name: "public",
          grants: [
            { contentType: "Author", actions: ["create", "read", "update", "delete"] },
            ...["Shelf", "Box", "Lock", "Label"].map((contentType) => ({
              contentType,
              actions: ["create", "read", "update", "delete"] as const,
            })),
            { contentType: "Post", actions: ["create", "read", "update", "delete"] },
            {
              contentType: "Slot",
              actions: ["create", "read", "update"] as const,
              condition: {
                kind: "and",
                args: [
                  {
                    kind: "eq",
                    left: { kind: "var", name: "record.day" },
                    right: { kind: "lit", value: MAY_DAY },
                  },
                  {
                    kind: "eq",
                    left: { kind: "var", name: "record.startsAt" },
                    right: { kind: "lit", value: MAY_DAY_TEN },
                  },
                ],
              },
            },
          ],
        },
      ]
    : [],
});

const headers = { "content-type": "application/json" };

const WRONG: [string, Record<string, unknown>][] = [
  ["an object for a string", { title: { a: 1 } }],
  ["a boolean for a string", { title: true }],
  ["an array for a text", { body: ["x"] }],
  ["a NUL in a string", { title: "a\u0000b" }],
  ["a string for an integer", { count: "7" }],
  ["a fraction for an integer", { count: 1.5 }],
  ["a string for a float", { ratio: "0.5" }],
  ["a string for a boolean", { open: "yes" }],
  ["a json value over its maxBytes", { settings: { note: "x".repeat(40) } }],
  ["a key the server alone writes", { api_key: "mine" }],
  ["a value outside an enumeration", { kind: "c" }],
  ["a number for a date", { day: 5 }],
  ["a NUL in a json string", { meta: { note: "a\u0000b" } }],
  ["an id of no row", { author_id: 999_999 }],
  ["a string for an id", { author_id: "1" }],
];

const run = async (dialect: Dialect, secured: boolean): Promise<void> => {
  // CAMIS_EXPRESS_PORT moves the two servers' ports off the default where it is taken.
  const port = Number(process.env.CAMIS_EXPRESS_PORT ?? 3230) + (secured ? 1 : 0);
  const project = await smokeProject(
    bundle(secured),
    dialect,
    secured ? "valuessecured" : "values",
    port,
  );
  const root = `http://127.0.0.1:${port}/api`;
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${root}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text === "" ? undefined : (JSON.parse(text) as unknown) };
  };
  const label = secured ? "secured" : "unsecured";
  try {
    project.start();
    await waitForServer(`${root}/authors`);
    const author = await send("POST", "/authors", { name: "Ada" });
    if (author.status !== 201) fail(`${label}: create author → ${author.status}`);
    const authorId = (author.body as { id: number }).id;
    const post = await send("POST", "/posts", {
      title: "hello",
      count: 2,
      open: true,
      kind: "a",
      day: "2026-01-02",
      meta: { note: "ok" },
      serial: "S1",
      author_id: authorId,
    });
    if (post.status !== 201)
      fail(`${label}: create post → ${post.status} ${JSON.stringify(post.body)}`);
    const postId = (post.body as { id: number }).id;

    for (const [what, body] of WRONG) {
      const created = await send("POST", "/posts", body);
      if (created.status !== 400)
        fail(`${label}: create with ${what} → ${created.status} ${JSON.stringify(created.body)}`);
      const patched = await send("PATCH", `/posts/${postId}`, body);
      if (patched.status !== 400)
        fail(`${label}: update with ${what} → ${patched.status} ${JSON.stringify(patched.body)}`);
    }
    // A key given only on create is refused in an update, and the value stays.
    const moved = await send("PATCH", `/posts/${postId}`, { serial: "S2" });
    if (moved.status !== 400)
      fail(
        `${label}: update of a create-only field → ${moved.status} ${JSON.stringify(moved.body)}`,
      );
    const kept = await send("GET", `/posts/${postId}`);
    if ((kept.body as { serial?: unknown }).serial !== "S1")
      fail(`${label}: a refused update changed the serial: ${JSON.stringify(kept.body)}`);
    if ((kept.body as { title?: unknown }).title !== "hello")
      fail(`${label}: a refused update changed the post: ${JSON.stringify(kept.body)}`);
    const listed = await send("GET", "/posts");
    if ((listed.body as unknown[]).length !== 1)
      fail(`${label}: a refused create wrote a post: ${JSON.stringify(listed.body)}`);

    const linked = await send("DELETE", `/authors/${authorId}`);
    if (linked.status !== 409)
      fail(`${label}: delete of a linked author → ${linked.status} ${JSON.stringify(linked.body)}`);
    if ((await send("GET", `/authors/${authorId}`)).status !== 200)
      fail(`${label}: the refused delete removed the author`);

    // Once no row links to it, the author is deleted.
    if ((await send("PATCH", `/posts/${postId}`, { author_id: null })).status !== 200)
      fail(`${label}: unlinking the author failed`);
    // A secured delete answers the deleted id, an unsecured one nothing.
    const deleted = await send("DELETE", `/authors/${authorId}`);
    if (deleted.status !== (secured ? 200 : 204))
      fail(`${label}: delete of an unlinked author → ${deleted.status}`);
    const shelf = (await send("POST", "/shelfs", { name: "S" })).body as { id: number };
    const box = (
      await send("POST", "/boxes", { shelf_id: shelf.id, refs: [{ type: "Shelf", id: shelf.id }] })
    ).body as { id: number };
    const lock = (await send("POST", "/locks", { shelf_id: shelf.id })).body as { id: number };
    const tag = (await send("POST", "/labels", { shelf_id: shelf.id })).body as { id: number };
    const locked = await send("DELETE", `/shelfs/${shelf.id}`);
    if (locked.status !== 409) fail(`${label}: delete of a locked shelf → ${locked.status}`);
    if ((await send("GET", `/boxes/${box.id}`)).status !== 200)
      fail(`${label}: the refused delete removed the box`);
    if ((await send("DELETE", `/locks/${lock.id}`)).status >= 300)
      fail(`${label}: delete of the lock failed`);
    const emptied = await send("DELETE", `/shelfs/${shelf.id}`);
    if (emptied.status >= 300)
      fail(
        `${label}: delete of an unlocked shelf → ${emptied.status} ${JSON.stringify(emptied.body)}`,
      );
    if ((await send("GET", `/boxes/${box.id}`)).status !== 404)
      fail(`${label}: the cascade left the box`);
    const left = (await send("GET", `/labels/${tag.id}`)).body as { shelf_id?: unknown };
    if (left.shelf_id !== null)
      fail(`${label}: the label still names the shelf: ${JSON.stringify(left)}`);
    const outer = (await send("POST", "/boxes", {})).body as { id: number };
    const inner = (await send("POST", "/boxes", { parent_id: outer.id })).body as { id: number };
    const apart = (await send("POST", "/boxes", {})).body as { id: number };
    if ((await send("PATCH", `/boxes/${outer.id}`, { parent_id: inner.id })).status !== 200)
      fail(`${label}: closing the cycle of boxes failed`);
    const cycle = await send("DELETE", `/boxes/${outer.id}`);
    if (cycle.status >= 300)
      fail(`${label}: delete in a cycle of boxes → ${cycle.status} ${JSON.stringify(cycle.body)}`);
    if ((await send("GET", `/boxes/${inner.id}`)).status !== 404)
      fail(`${label}: the cascade round the cycle left the inner box`);
    if ((await send("GET", `/boxes/${apart.id}`)).status !== 200)
      fail(`${label}: the cascade round the cycle took a box outside it`);
    if (secured) {
      const slot = await send("POST", "/slots", {
        label: "a",
        day: MAY_DAY,
        starts_at: MAY_DAY_TEN,
      });
      if (slot.status !== 201)
        fail(`${label}: a slot on its day → ${slot.status} ${JSON.stringify(slot.body)}`);
      const slotId = (slot.body as { id: number }).id;
      if ((await send("GET", `/slots/${slotId}`)).status !== 200)
        fail(`${label}: the slot on its day is not read`);
      const relabelled = await send("PATCH", `/slots/${slotId}`, { label: "b" });
      if (relabelled.status !== 200)
        fail(
          `${label}: relabelling the slot → ${relabelled.status} ${JSON.stringify(relabelled.body)}`,
        );
      const moved = await send("PATCH", `/slots/${slotId}`, { day: "2026-05-02" });
      if (moved.status !== 403) fail(`${label}: moving the slot off its day → ${moved.status}`);
      const other = await send("POST", "/slots", {
        label: "c",
        day: "2026-05-02",
        starts_at: MAY_DAY_TEN,
      });
      if (other.status !== 403) fail(`${label}: a slot on another day → ${other.status}`);
    }
    console.log(`value smoke (${dialect}, ${label}): OK`);
  } finally {
    await project.stop();
  }
};

const dialect = (process.argv[2] ?? "sqlite") as Dialect;
await run(dialect, false);
await run(dialect, true);
