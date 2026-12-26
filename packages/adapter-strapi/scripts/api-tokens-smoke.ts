// Generates Strapi projects, boots them and checks over HTTP what a caller learns past its grants:
// a custom API token on the routes camis serves (issue #115), a filter inside a populate (issues
// #111 and #113), and a role that takes a row whose owner another role's grant assigns (issue #136).
// The unit tests decide the same against the runtime alone; this asks Strapi's own sanitizers.
//
// CI installs the project with npm. Offline, CAMIS_STRAPI_NODE_MODULES names an installed
// node_modules to link instead; CAMIS_SMOKE_PORT is the port to serve on (1337 by default).
// It runs on SQLite, or on the server CAMIS_SMOKE_POSTGRES_URL or CAMIS_SMOKE_MYSQL_URL names, in
// an empty database; the project without roles, whose checks no database decides, on SQLite alone.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { materialize } from "@camis/adapter-kernel";
import type { ContentType, Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../src/generate";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const POSTGRES = process.env.CAMIS_SMOKE_POSTGRES_URL;
const MYSQL = process.env.CAMIS_SMOKE_MYSQL_URL;
const PASSWORD = "Passw0rd!camis";
const SECRET = "TOPSECRET";

const text = (name: string): Field => ({ type: "string", name });
const toOne = (name: string, target: string, inverse?: string): Field => ({
  type: "relation",
  name,
  relationKind: "manyToOne",
  target,
  ...(inverse === undefined ? {} : { inverse }),
});
const type = (name: string, ...fields: Field[]): ContentType => ({
  name,
  kind: "collection",
  fields: [text("title"), ...fields],
});
const user: ContentType = {
  name: "User",
  kind: "collection",
  builtin: "user",
  fields: [text("username"), { type: "email", name: "email" }],
};
const mine = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
} as const;
const assign = { owner: "user.id" } as const;

/** Members own notes, memos and marks; stories, sources and topics are under no condition. */
const newsroom: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      user,
      type("Source"),
      type("Topic"),
      type("Hidden"),
      {
        ...type(
          "Story",
          toOne("source", "Source", "stories"),
          toOne("note", "Note"),
          toOne("writer", "User"),
          toOne("hidden", "Hidden"),
          { type: "component", name: "parts", component: "Part", repeatable: true },
          { type: "dynamicZone", name: "zone", components: ["Part"] },
        ),
        options: { draftPublish: true, localized: true },
      },
      type("Note", toOne("owner", "User")),
      type("Memo", toOne("owner", "User", "memos")),
      type("Mark", toOne("owner", "User"), toOne("story", "Story")),
      { ...type("Home", toOne("topic", "Topic")), kind: "single" },
      {
        ...type("Flyer", toOne("writer", "User"), toOne("hidden", "Hidden")),
        options: { publicApiActions: ["list"] },
      },
    ],
    components: [
      {
        name: "Part",
        fields: [
          text("label"),
          toOne("note", "Note"),
          toOne("by", "User"),
          toOne("hidden", "Hidden"),
        ],
      },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "User", actions: ["read"] },
        { contentType: "Source", actions: ["read"] },
        { contentType: "Topic", actions: ["read"] },
        { contentType: "Story", actions: ["read"] },
        {
          contentType: "Note",
          actions: ["create", "read", "update", "delete"],
          condition: mine,
          assign,
        },
        { contentType: "Memo", actions: ["create", "read"], assign },
        { contentType: "Memo", actions: ["update", "delete"], condition: mine },
        { contentType: "Mark", actions: ["create", "read", "update", "delete"], assign },
        { contentType: "Home", actions: ["read", "update"] },
      ],
    },
    { name: "editor", grants: [{ contentType: "Memo", actions: ["read", "update"] }] },
  ],
};

/**
 * The project's own route to a plugin's action, open to anyone: Strapi hands that action no `auth`
 * at all, where its core controllers make an empty one of it.
 */
const OPEN_USERS = {
  path: "src/api/open/routes/open.ts",
  content: `export default {
  routes: [
    {
      method: "GET",
      path: "/open-users",
      handler: "plugin::users-permissions.user.find",
      config: { auth: false },
    },
  ],
};
`,
};

/** No role but an admin one and no open route: every request is Strapi's, a custom token's too. */
const boards: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      user,
      type(
        "Secret",
        { type: "media", name: "picture" },
        {
          type: "polymorphicInverse",
          name: "boards",
          target: "Board",
          via: "subjects",
          many: true,
        },
      ),
      type(
        "Board",
        { type: "polymorphicRelation", name: "subjects", many: true },
        { type: "component", name: "parts", component: "Part", repeatable: true },
        { type: "dynamicZone", name: "zone", components: ["Part"] },
        toOne("secret", "Secret"),
      ),
      type("Topic", toOne("board", "Board")),
    ],
    components: [{ name: "Part", fields: [text("label"), toOne("secret", "Secret")] }],
  },
  roles: [{ name: "editor", admin: true, grants: [{ contentType: "Board", actions: ["read"] }] }],
};

interface Answer {
  status: number;
  body: { data?: unknown; jwt?: string; user?: { id: number; documentId: string } } | null;
}

const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<Answer> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await res.text();
  return {
    status: res.status,
    body: answer === "" ? null : (JSON.parse(answer) as Answer["body"]),
  };
};

const failures: string[] = [];
const check = (what: string, ok: boolean, detail: unknown): void => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(`${what}: ${JSON.stringify(detail).slice(0, 1000)}`);
};
const statusIs = (what: string, answer: Answer, status: number): void =>
  check(`${what} is ${status}`, answer.status === status, answer);

const rows = (answer: Answer): Record<string, unknown>[] =>
  Array.isArray(answer.body?.data) ? (answer.body.data as Record<string, unknown>[]) : [];
const entry = (answer: Answer): Record<string, unknown> & { id: number; documentId: string } =>
  (answer.body?.data ?? {}) as { id: number; documentId: string };

/** An entry another request made, or an end to the run: every check after needs it. */
const made = (answer: Answer): ReturnType<typeof entry> => {
  if (answer.status !== 201 && answer.status !== 200)
    throw new Error(`not made: ${JSON.stringify(answer)}`);
  return entry(answer);
};

const administrator = async (): Promise<string> => {
  const admin = await call("POST", "/admin/register-admin", undefined, {
    firstname: "Ada",
    lastname: "Admin",
    email: "admin@example.test",
    password: PASSWORD,
  });
  return (admin.body as { data: { token: string } }).data.token;
};

/** A content API token made as the admin panel makes one: its id, and the key a client sends. */
const apiToken = async (admin: string, kind: string, permissions?: string[]) => {
  const answer = await call("POST", "/admin/api-tokens", admin, {
    name: `${kind} ${Date.now()}`,
    description: "",
    type: kind,
    lifespan: null,
    ...(permissions === undefined ? {} : { permissions }),
  });
  const { id, accessKey } = made(answer) as unknown as { id: number; accessKey: string };
  return { id, key: accessKey };
};

const every = (...names: string[]): string[] =>
  names.flatMap((name) =>
    ["find", "findOne", "create", "update", "delete"].map((a) => `api::${name}.${name}.${a}`),
  );

const account = async (admin: string, name: string, role?: string) => {
  const registered = await call("POST", "/api/auth/local/register", undefined, {
    username: name,
    email: `${name}@example.test`,
    password: PASSWORD,
  });
  const { jwt, user: made } = registered.body ?? {};
  if (jwt === undefined || made === undefined)
    throw new Error(`register ${name}: ${JSON.stringify(registered)}`);
  if (role === undefined) return { jwt, ...made };
  const listed = await call("GET", "/users-permissions/roles", admin);
  const { roles } = listed.body as unknown as { roles: { id: number; type: string }[] };
  const moved = await call(
    "PUT",
    `/content-manager/collection-types/plugin::users-permissions.user/${made.documentId}`,
    admin,
    { role: { connect: [{ id: roles.find((r) => r.type === role)!.id }] } },
  );
  if (moved.status !== 200) throw new Error(`move ${name}: ${JSON.stringify(moved)}`);
  return { jwt, ...made };
};

/** The same request with a right and a wrong guess answers alike: neither tells which it was. */
const tellsNothing = async (
  who: string,
  path: string,
  token?: string,
  right: string = SECRET,
  wrong = "nothing",
): Promise<void> => {
  const [a, b] = [
    await call("GET", path.replace("@", right), token),
    await call("GET", path.replace("@", wrong), token),
  ];
  const said =
    JSON.stringify(a.body).replaceAll(right, "") === JSON.stringify(b.body).replaceAll(wrong, "");
  check(`${who} learns nothing by ${path}`, a.status < 500 && a.status === b.status && said, [
    a,
    b,
  ]);
};

const newsroomChecks = async (): Promise<void> => {
  const admin = await administrator();
  const full = (await apiToken(admin, "full-access")).key;
  const add = async (path: string, data: object, token = full) =>
    made(await call("POST", path, token, { data }));
  const anna = await account(admin, "anna");
  const boris = await account(admin, "boris");
  const source = await add("/api/sources", { title: "wire" });
  const topic = await add("/api/topics", { title: "markets" });
  const hidden = await add("/api/hiddens", { title: SECRET });
  const note = await add("/api/notes", { title: SECRET }, anna.jwt);
  const memo = await add("/api/memos", { title: "memo" }, anna.jwt);
  const part = { label: "p", note: note.id, by: anna.id, hidden: hidden.id };
  const story = await add("/api/stories", {
    title: "first",
    source: source.id,
    note: note.id,
    writer: anna.id,
    hidden: hidden.id,
    parts: [part],
    zone: [{ __component: "shared.part", ...part }],
  });

  // A machine client: its scopes, no more (issue #115).
  const ingester = (await apiToken(admin, "custom", every("story", "source"))).key;
  const ingested = await call("POST", "/api/stories?populate=source", ingester, {
    data: { title: "ingested", source: source.documentId },
  });
  statusIs("a custom token's create of a type it holds", ingested, 201);
  const path = `/api/stories/${entry(ingested).documentId}`;
  statusIs(
    "its update",
    await call("PUT", path, ingester, { data: { title: "again", parts: [{ label: "x" }] } }),
    200,
  );
  statusIs("its delete", await call("DELETE", path, ingester), 204);
  const inverse = await call("GET", "/api/sources?populate=stories", ingester);
  check(
    "it reads a relation it holds both ends of",
    (rows(inverse)[0]?.stories as unknown[] | undefined)?.length === 1,
    inverse,
  );
  const reader = (await apiToken(admin, "custom", ["api::story.story.find"])).key;
  statusIs(
    "a create by a token holding find alone",
    await call("POST", "/api/stories", reader, { data: { title: "no" } }),
    403,
  );
  statusIs("its list of another type", await call("GET", "/api/sources", reader), 403);
  const populated = await call("GET", "/api/stories?populate=*", reader);
  check(
    "its populate shows no entry of a type it does not hold",
    populated.status === 200 &&
      rows(populated).length === 1 &&
      ["source", "note", "hidden", "writer"].every((key) => rows(populated)[0]![key] === undefined),
    populated,
  );

  // What a role holds under a condition is no token's, whatever its scopes.
  const wide = (
    await apiToken(admin, "custom", [
      ...every("story", "source", "topic", "note", "memo", "mark"),
      "api::home.home.find",
      "api::home.home.update",
      "plugin::users-permissions.user.find",
      "plugin::upload.content-api.find",
    ])
  ).key;
  for (const [method, target] of [
    ["GET", "/api/notes"],
    ["GET", `/api/notes/${note.documentId}`],
    ["POST", "/api/notes"],
    ["PUT", `/api/notes/${note.documentId}`],
    ["DELETE", `/api/notes/${note.documentId}`],
    ["PUT", `/api/memos/${memo.documentId}`],
    ["DELETE", `/api/memos/${memo.documentId}`],
    ["GET", "/api/upload/files"],
  ] as const)
    statusIs(
      `a custom token's ${method} ${target}`,
      await call(
        method,
        target,
        wide,
        method === "PUT" || method === "POST" ? { data: { title: "x" } } : undefined,
      ),
      403,
    );
  check(
    "its list of memos, read freely, shows them",
    rows(await call("GET", "/api/memos", wide)).length === 1,
    memo,
  );
  for (const query of [
    "populate=*",
    "populate=note",
    "populate[0]=note",
    "populate[note][populate]=*",
    "populate[note][fields][0]=title",
    "populate=parts.note",
    "populate[parts][populate]=*",
    "populate[zone][on][shared.part][populate]=*",
    "populate[localizations][populate]=*",
    "populate[source][populate][stories][populate]=note",
    "populate=source.stories.note",
    "status=draft&populate=note",
  ]) {
    const r = await call("GET", `/api/stories?${query}`, wide);
    check(
      `it sees no conditioned entry through a story (${query})`,
      r.status === 200 && rows(r).length === 1 && !JSON.stringify(r.body).includes(SECRET),
      r,
    );
  }
  for (const query of [
    "filters[note][title]=@",
    "filters[$or][0][note][title][$startsWith]=@",
    "filters[$not][note][title]=@",
    "filters[parts][note][title]=@",
    "filters[source][stories][note][title]=@",
    "populate[parts][filters][note][title]=@",
    "populate[source][populate][stories][filters][note][title]=@",
    "populate[zone][on][shared.part][filters][note][title]=@",
  ])
    await tellsNothing("it", `/api/stories?${query}`, wide);
  statusIs("its sort through one", await call("GET", "/api/stories?sort=note.title", wide), 400);
  for (const [what, data] of [
    ["linking one", { note: note.documentId }],
    ["linking one in a component", { parts: [{ label: "q", note: { connect: [note.id] } }] }],
    ["linking one that does not exist", { note: "abcdefghijklmnopqrstuvwx" }],
  ] as const)
    statusIs(
      `its write ${what}`,
      await call("PUT", `/api/stories/${story.documentId}`, wide, { data }),
      403,
    );
  const answered = await call(
    "PUT",
    `/api/stories/${story.documentId}?populate[note]=true&populate[parts][populate]=note`,
    wide,
    { data: { title: "second" } },
  );
  check(
    "a write's answer shows none either",
    answered.status === 200 && !JSON.stringify(answered.body).includes(SECRET),
    answered,
  );

  // An assigned field is no token's to write.
  const unowned = await call("POST", "/api/marks", wide, { data: { title: "m", owner: anna.id } });
  const unownedMark = await call(
    "GET",
    `/api/marks/${entry(unowned).documentId}?populate=owner`,
    full,
  );
  check("a mark a token makes names no owner", entry(unownedMark).owner === null, unownedMark);
  const mark = await add("/api/marks", { title: "anna's" }, anna.jwt);
  await call("PUT", `/api/marks/${mark.documentId}`, wide, { data: { owner: boris.id } });
  const kept = await call("GET", `/api/marks/${mark.documentId}?populate=owner`, full);
  check(
    "a token's update leaves the owner as it was",
    (entry(kept).owner as { username?: string } | null)?.username === "anna",
    kept,
  );
  const home = await call("PUT", "/api/home?populate=topic", wide, {
    data: { title: "home", topic: topic.documentId },
  });
  check(
    "it writes a single type that reaches nothing conditioned",
    home.status === 200 && (entry(home).topic as { title?: string } | null)?.title === "markets",
    home,
  );

  // Filters inside a populate, for a role that reads stories and users (issue #113).
  for (const query of [
    "populate[writer][filters][role][type][$eq]=@",
    "populate[writer][filters][$or][0][role][type]=@",
    "populate[writer][filters][$not][role][type]=@",
    "populate[writer][sort]=role.@",
    "populate[parts][populate][by][filters][role][type]=@",
    "populate[parts][filters][by][role][type]=@",
    "populate[zone][on][shared.part][filters][by][role][type]=@",
    "populate[localizations][filters][writer][role][type]=@",
  ])
    await tellsNothing("a member", `/api/stories?${query}`, boris.jwt, "authenticated", "editor");
  for (const query of [
    "stories?populate[parts][filters][hidden][title]=@",
    "stories?populate[zone][on][shared.part][filters][hidden][title]=@",
    "sources?populate[stories][filters][hidden][title][$startsWith]=@",
    "marks?populate[story][filters][hidden][title]=@",
  ])
    await tellsNothing("a member", `/api/${query}`, boris.jwt);
  const allowed = await call(
    "GET",
    "/api/stories?populate[writer][filters][username]=anna",
    boris.jwt,
  );
  check(
    "a member still filters a populate by what it may find",
    (rows(allowed)[0]?.writer as { username?: string } | null)?.username === "anna",
    allowed,
  );

  // The same on routes open to anyone, Strapi's own and a plugin's action the project opened.
  await add("/api/flyers", { title: "f", writer: anna.id, hidden: hidden.id });
  for (const query of [
    "filters[writer][role][type]=@",
    "sort=writer.role.@",
    "populate[writer][filters][role][type]=@",
    "populate[writer][sort]=role.@",
  ])
    await tellsNothing("anyone", `/api/flyers?${query}`, undefined, "authenticated", "editor");
  for (const query of ["filters[hidden][title]=@", "populate[writer][filters][memos][title]=@"])
    statusIs(
      `anyone's /api/flyers?${query}, through a type no one may find`,
      await call("GET", `/api/flyers?${query}`),
      400,
    );
  check(
    "anyone lists the flyers",
    rows(await call("GET", "/api/flyers?filters[title]=f")).length === 1,
    null,
  );
  for (const query of [
    "populate[memos][filters][owner][role][type]=x",
    "populate[memos][filters][owner][username]=anna",
    "populate[role][filters][permissions][action]=x",
  ])
    statusIs(
      `anyone's /api/open-users?${query}`,
      await call("GET", `/api/open-users?${query}`),
      400,
    );
  statusIs(
    "a filter Strapi checks for no one there",
    await call("GET", "/api/open-users?filters[memos][title]=memo"),
    200,
  );

  // The owner from the user's side of the relation, by whoever may write a user (issue #136).
  const people = (
    await apiToken(admin, "custom", [
      ...every("memo"),
      "plugin::users-permissions.user.find",
      "plugin::users-permissions.user.create",
      "plugin::users-permissions.user.update",
    ])
  ).key;
  const ownerOfMemo = async (): Promise<unknown> =>
    (
      entry(await call("GET", `/api/memos/${memo.documentId}?populate=owner`, full)).owner as {
        username?: string;
      } | null
    )?.username;
  for (const [who, key] of [
    ["a custom token", people],
    ["a full-access token", full],
  ] as const) {
    for (const memos of [
      [memo.id],
      memo.documentId,
      { connect: [{ documentId: memo.documentId }] },
      { set: [memo.id] },
    ]) {
      const moved = await call("PUT", `/api/users/${boris.id}`, key, { memos });
      check(
        `${who} moves no memo by its new owner's memos (${JSON.stringify(memos).replaceAll(memo.documentId, "…")})`,
        moved.status === 200 && (await ownerOfMemo()) === "anna",
        moved,
      );
    }
    for (const memos of [{ disconnect: [memo.id] }, []]) {
      const freed = await call("PUT", `/api/users/${anna.id}`, key, { memos });
      check(
        `${who} takes none from its owner (${JSON.stringify(memos)})`,
        freed.status === 200 && (await ownerOfMemo()) === "anna",
        freed,
      );
    }
    const name = `made${who.length}`;
    const created = await call("POST", "/api/users", key, {
      username: name,
      email: `${name}@example.test`,
      password: PASSWORD,
      role: 1,
      memos: [memo.id],
    });
    check(
      `${who} makes no user who has it`,
      created.status === 201 && (await ownerOfMemo()) === "anna",
      created,
    );
  }

  // A role with update over every memo and no assign (issue #136).
  const editor = await account(admin, "editor", "editor");
  const take = await call("PUT", `/api/memos/${memo.documentId}`, editor.jwt, {
    data: { title: "edited", owner: editor.id },
  });
  check(
    "an editor edits a member's memo",
    take.status === 200 && entry(take).title === "edited",
    take,
  );
  const users = await call("GET", "/api/users", editor.jwt);
  statusIs("an editor's GET /api/users", users, 403);
  statusIs(
    "the editor's delete of its own account",
    await call("DELETE", "/api/users/me", editor.jwt, { password: PASSWORD }),
    200,
  );
  const left = await call("GET", `/api/memos/${memo.documentId}?populate=owner`, full);
  check(
    "the memo is still the member's, and there",
    (entry(left).owner as { username?: string } | null)?.username === "anna",
    left,
  );
  await call("DELETE", "/api/users/me", anna.jwt, { password: PASSWORD });
  statusIs(
    "the memo of a member who left",
    await call("GET", `/api/memos/${memo.documentId}`, full),
    404,
  );
};

/** A custom token scoped to one type, where no rule narrows anything (issue #111). */
const boardChecks = async (): Promise<void> => {
  const admin = await administrator();
  const full = (await apiToken(admin, "full-access")).key;
  const add = async (path: string, data: object) => made(await call("POST", path, full, { data }));
  const secret = await add("/api/secrets", { title: SECRET });
  const subject = { id: secret.id, __type: "api::secret.secret" };
  const part = { label: "p", secret: secret.id };
  const board = await add("/api/boards", {
    title: "b",
    subjects: { connect: [subject] },
    secret: secret.id,
    parts: [part],
    zone: [{ __component: "shared.part", ...part }],
  });
  await add("/api/topics", { title: "t", board: board.id });
  const seen = await call("GET", "/api/boards?populate=subjects", full);
  check(
    "a full-access token sees the board's subject",
    JSON.stringify(seen.body).includes(SECRET),
    seen,
  );
  const { id, key } = await apiToken(admin, "custom", every("board", "topic"));
  const shown = await call("GET", `/admin/api-tokens/${id}`, admin);
  check(
    "the admin panel shows a token again, by config/admin.ts's encryption key",
    (entry(shown) as { accessKey?: string }).accessKey === key,
    { status: shown.status },
  );
  for (const query of [
    "populate=*",
    "populate=subjects",
    "populate[0]=subjects&populate[1]=parts",
    "populate[subjects]=true",
    "populate[subjects][populate]=*",
    "populate[subjects][on][api::secret.secret]=true",
    "populate[subjects][on][api::secret.secret][fields][0]=title",
    "populate[subjects][on][api::secret.secret][populate]=*",
    "populate[parts][populate]=*",
    "populate[zone][on][shared.part][populate]=*",
    "populate=secret",
  ]) {
    for (const base of [`/api/boards?${query}`, `/api/boards/${board.documentId}?${query}`]) {
      const r = await call("GET", base, key);
      check(
        `a token scoped to boards reads no secret (${base})`,
        [200, 400].includes(r.status) && !JSON.stringify(r.body).includes(SECRET),
        r,
      );
    }
    const written = await call("PUT", `/api/boards/${board.documentId}?${query}`, key, {
      data: { title: "b" },
    });
    check(
      `nor in a write's answer (${query})`,
      [200, 400].includes(written.status) && !JSON.stringify(written.body).includes(SECRET),
      written,
    );
  }
  for (const query of [
    "boards?populate[parts][filters][secret][title]=@",
    "boards?populate[parts][filters][$or][0][secret][title]=@",
    "boards?populate[zone][on][shared.part][filters][secret][title]=@",
    "topics?populate[board][filters][secret][title]=@",
    "topics?populate[board][filters][parts][secret][title]=@",
    "topics?populate[board][populate][parts][filters][secret][title]=@",
  ])
    await tellsNothing("a token scoped to boards", `/api/${query}`, key);
};

/** The database's own connection, where the generated configuration takes SQLite alone. */
const useDatabase = (dir: string, url: string): void => {
  const { hostname, port, username, password, pathname } = new URL(url);
  const client = POSTGRES === undefined ? "mysql" : "postgres";
  const connection = {
    host: hostname,
    port: Number(port),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: pathname.slice(1),
    // MySQL 8 signs in with a key that mysql2 fetches over a connection without TLS only when told.
    ...(client === "mysql" ? { allowPublicKeyRetrieval: true } : {}),
  };
  writeFileSync(
    join(dir, "config", "database.ts"),
    `export default { connection: ${JSON.stringify({ client, connection })} };\n`,
  );
};

const pollUntilUp = async (proc: ChildProcess, timeoutMs: number): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs && proc.exitCode === null) {
    try {
      if ((await fetch(`${BASE}/_health`)).status === 204) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Strapi did not answer GET /_health");
};

const step = (command: string, args: string[], cwd: string): void => {
  const { status } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} ended with code ${status}`);
};

const booted = async (
  name: string,
  bundle: IrBundle,
  database: string | undefined,
  added: readonly { path: string; content: string }[],
  checks: () => Promise<void>,
): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), `camis-${name}-`));
  try {
    const result = strapiAdapter.generate(bundle, { projectName: name });
    const errors = result.gaps.gaps.filter((g) => g.severity === "error");
    if (errors.length > 0) throw new Error(`${name} has error gaps: ${JSON.stringify(errors)}`);
    await materialize(result, dir);
    for (const { path, content } of added) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    if (database !== undefined) useDatabase(dir, database);
    const linked = process.env.CAMIS_STRAPI_NODE_MODULES;
    if (linked !== undefined) symlinkSync(linked, join(dir, "node_modules"));
    else {
      // The server's driver, which the generated project does not depend on.
      const driver = database === undefined ? [] : [POSTGRES === undefined ? "mysql2@^3" : "pg@^8"];
      step("npm", ["install", "--no-audit", "--no-fund", ...driver], dir);
    }
    // The server's TypeScript alone, without the admin panel's build: the API is what is checked.
    step(join(dir, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"], dir);
    const proc = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
      cwd: dir,
      stdio: "inherit",
      detached: true,
      env: { ...process.env, NODE_ENV: "production", PORT, STRAPI_TELEMETRY_DISABLED: "true" },
    });
    try {
      await pollUntilUp(proc, 180_000);
      await checks();
    } finally {
      await stopProcessGroup(proc);
    }
  } catch (error) {
    failures.push(`${name}: ${String(error)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

await booted("newsroom", newsroom, POSTGRES ?? MYSQL, [OPEN_USERS], newsroomChecks);
if (POSTGRES === undefined && MYSQL === undefined)
  await booted("boards", boards, undefined, [], boardChecks);
if (failures.length > 0) {
  console.error(`API TOKENS SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("API TOKENS SMOKE PASS");
