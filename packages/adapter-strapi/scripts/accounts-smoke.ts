// Generates a Strapi project, boots it once with the default tokens and once with refresh tokens,
// and checks over HTTP what phase 117 (#159) says of accounts: every credential change ends every
// session, no sign-in or refresh racing one outlives it, the project's settings reach
// users-permissions, its hooks on accounts run, a failed query's values reach neither its log nor
// its answers, no account is given an address that reads as another, and sign-ins to one name are
// limited. The unit tests (src/runtime/accounts.test.ts) hold each interleaving still;
// this runs many at once, against Strapi's own controllers and session manager.
//
// CI installs the project with npm, on SQLite. Offline, CAMIS_STRAPI_NODE_MODULES names an
// installed node_modules to link instead; CAMIS_SMOKE_PORT is the port to serve on (1337 by
// default), and CAMIS_SMOKE_POSTGRES_URL a PostgreSQL database to run on (its tables are dropped;
// node_modules must hold pg).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "@camis/adapter-kernel";
import type { Hook, HookTrigger } from "@camis/ir-schema";
import { strapiAdapter } from "../src/generate";
import { ownershipBundle } from "../src/__fixtures__/ownership";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const HOOKS_PORT = Number(PORT) + 1;
const POSTGRES = process.env.CAMIS_SMOKE_POSTGRES_URL;
const LOG = "strapi.log";
const OLD = "Passw0rd!camis";
const NEW = "An0ther!camis";

interface Answer {
  status: number;
  body: unknown;
  cookies: string[];
}
interface Session {
  jwt?: string;
  refreshToken?: string;
  user?: { id: number; documentId: string; email: string; username: string };
}
/** The part of knex the checks use: the project's own, over its database. */
interface Knex {
  raw(sql: string, bindings?: unknown[]): Promise<unknown>;
  destroy(): Promise<void>;
}

const failures: string[] = [];
const check = (what: string, ok: boolean, detail?: unknown): void => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(`${what}: ${JSON.stringify(detail)}`);
};

const call = async (
  method: string,
  path: string,
  data?: unknown,
  token?: string,
  cookie?: string,
): Promise<Answer> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie === undefined ? {} : { cookie: `${COOKIE_NAME}=${cookie}`, ...COOKIES }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await res.text();
  const body = text === "" ? null : (JSON.parse(text) as unknown);
  return { status: res.status, body, cookies: res.headers.getSetCookie() };
};

/** The refresh cookie, by a name of the project's own. */
const COOKIE_NAME = "site_session";
/** Asks for the refresh token as a cookie, which a logout then clears. */
const COOKIES = { "x-strapi-refresh-cookie": "httpOnly" };

const session = (answer: Answer): Session => (answer.body ?? {}) as Session;
const accepted = async (jwt: string): Promise<boolean> =>
  (await call("GET", "/api/users/me", undefined, jwt)).status === 200;
const signIn = (identifier: string, password: string): Promise<Answer> =>
  call("POST", "/api/auth/local", { identifier, password });
const changePassword = (jwt: string, currentPassword: string, password: string): Promise<Answer> =>
  call(
    "POST",
    "/api/auth/change-password",
    { currentPassword, password, passwordConfirmation: password },
    jwt,
  );

let seq = 0;
const register = async (name: string): Promise<Required<Pick<Session, "jwt" | "user">>> => {
  const username = `${name}${++seq}`;
  const answer = await call("POST", "/api/auth/local/register", {
    username,
    email: `${username}@example.test`,
    password: OLD,
  });
  const { jwt, user } = session(answer);
  if (jwt === undefined || user === undefined)
    throw new Error(`register ${username}: ${JSON.stringify(answer)}`);
  return { jwt, user };
};

/** Every way an account's credentials change, and the password it then has. */
const changes = (
  db: Knex,
  admin: string,
): [string, (account: Required<Pick<Session, "jwt" | "user">>) => Promise<Answer>][] => [
  ["the owner's change of password", ({ jwt }) => changePassword(jwt, OLD, NEW)],
  [
    "a reset by code",
    async ({ user }) => {
      const code = `code-${user.id}`;
      await db.raw("UPDATE up_users SET reset_password_token = ? WHERE id = ?", [code, user.id]);
      return call("POST", "/api/auth/reset-password", {
        code,
        password: NEW,
        passwordConfirmation: NEW,
      });
    },
  ],
  [
    "PUT /api/users/:id with a password",
    ({ jwt, user }) => call("PUT", `/api/users/${user.id}`, { password: NEW }, jwt),
  ],
  [
    "PUT /api/users/:id with another address",
    ({ jwt, user }) => call("PUT", `/api/users/${user.id}`, { email: `moved.${user.email}` }, jwt),
  ],
  [
    "the Content Manager's edit",
    ({ user }) =>
      call(
        "PUT",
        `/content-manager/collection-types/plugin::users-permissions.user/${user.documentId}`,
        { password: NEW },
        admin,
      ),
  ],
];

const endsSessions = async (db: Knex, admin: string): Promise<void> => {
  for (const [what, change] of changes(db, admin)) {
    const account = await register("ada");
    const other = await register("grace");
    const second = session(await signIn(account.user.email, OLD));
    const live = (await accepted(account.jwt)) && (await accepted(second.jwt!));
    const changed = await change(account);
    check(`${what} answers 200`, changed.status === 200, changed);
    const left = [await accepted(account.jwt), await accepted(second.jwt!)];
    check(`${what} ends every session`, live && !left.includes(true), { live, left });
    check(`${what} leaves another account's`, await accepted(other.jwt));
    const own = session(changed).jwt;
    if (own !== undefined) check(`${what} answers with a session that holds`, await accepted(own));
    if (second.refreshToken !== undefined) {
      const refreshed = await call("POST", "/api/auth/refresh", {
        refreshToken: second.refreshToken,
      });
      check(`${what} ends the refresh tokens`, refreshed.status === 401, refreshed);
    }
  }
};

/**
 * The session routes of refresh tokens (Strapi 5.51): an account lists and ends its own sessions
 * and no other's, a session ended there is refused at once, and a logout ends the session it is
 * sent with, or every one when asked.
 */
const listsOwnSessions = async (db: Knex, refreshes: boolean): Promise<void> => {
  const account = await register("lister");
  const list = async (jwt: string): Promise<{ status: number; ids: string[]; text: string }> => {
    const answer = await call("GET", "/api/auth/sessions", undefined, jwt);
    const data = (answer.body as { data?: { id: string }[] | null }).data ?? [];
    return {
      status: answer.status,
      ids: data.map(({ id }) => id),
      text: JSON.stringify(answer.body),
    };
  };
  if (!refreshes) {
    check("no session is listed for a default token", (await list(account.jwt)).status === 404);
    return;
  }
  const again = async () => session(await signIn(account.user.email, OLD)) as Required<Session>;
  const [first] = (await list(account.jwt)).ids;
  const second = await again();
  const other = await register("stranger");
  const mine = await list(second.jwt);
  check("an account lists its own sessions, and no other's", mine.ids.length === 2, mine);
  check("the list holds no token", !/eyJ/.test(mine.text), mine);
  const guessed = await call("DELETE", `/api/auth/sessions/${first}`, undefined, other.jwt);
  check("another account cannot end one", guessed.status === 404, guessed);
  check("nor does its try", await accepted(account.jwt));
  const guest = await call("DELETE", `/api/auth/sessions/${first}`);
  check("nor can a guest", guest.status === 403 || guest.status === 401, guest);
  const ended = await call("DELETE", `/api/auth/sessions/${first}`, undefined, second.jwt);
  check("an account ends one of its sessions", ended.status === 200, ended);
  check("the session ended is refused at once", !(await accepted(account.jwt)));
  check("the one that ended it lives", await accepted(second.jwt));

  const third = await again();
  await call("POST", "/api/auth/logout", {}, second.jwt);
  check("a logout ends the session it is sent with", !(await accepted(second.jwt)));
  check("and leaves the account's others", await accepted(third.jwt));
  const fourth = await again();
  await call("POST", "/api/auth/logout", { scope: "all" }, fourth.jwt);
  check("a logout of all ends each", !(await accepted(third.jwt)) && !(await accepted(fourth.jwt)));
  await signsOutBoth(again);
  await failsWhole(db);
  await endsSignIns(again);
};

/** A logout the database refuses says so: no session it left alive is answered as ended. */
const failsWhole = async (db: Knex): Promise<void> => {
  const refusing =
    POSTGRES === undefined
      ? [
          "CREATE TRIGGER refuse BEFORE DELETE ON strapi_sessions BEGIN SELECT RAISE(ABORT, 'away'); END",
        ]
      : [
          "CREATE FUNCTION refuse() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'away'; END $$ LANGUAGE plpgsql",
          "CREATE TRIGGER refuse BEFORE DELETE ON strapi_sessions FOR EACH ROW EXECUTE FUNCTION refuse()",
        ];
  const allowing =
    POSTGRES === undefined ? "DROP TRIGGER refuse" : "DROP FUNCTION refuse() CASCADE";
  for (const [what, body] of [
    ["a logout", {}],
    ["a logout of all", { scope: "all" }],
    ["a logout of a device", { deviceId: "phone" }],
  ] as const) {
    const { user } = await register("failing");
    const phone = { identifier: user.email, password: OLD, deviceId: "phone" };
    const { jwt, refreshToken } = session(
      await call("POST", "/api/auth/local", phone),
    ) as Required<Session>;
    const logout = () => call("POST", "/api/auth/logout", body, jwt, refreshToken);
    for (const sql of refusing) await db.raw(sql);
    const failed = await logout();
    await db.raw(allowing);
    const lives = await accepted(jwt);
    check(
      `${what} the database refuses answers an error, its cookie kept`,
      failed.status >= 500 && failed.cookies.length === 0 && lives,
      { failed, lives },
    );
    const ended = await logout();
    check(
      `${what} sent again ends the session`,
      ended.status === 200 && ended.cookies.length > 0 && !(await accepted(jwt)),
      ended,
    );
  }
};

/** A logout sent with another sign-in's cookie, as of another tab: neither sign-in is left. */
const signsOutBoth = async (again: () => Promise<Required<Session>>): Promise<void> => {
  const stranger = await register("cookie");
  const theirs = async () => session(await signIn(stranger.user.email, OLD)) as Required<Session>;
  const refresh = (refreshToken: string) => call("POST", "/api/auth/refresh", { refreshToken });
  const forge = (token: string) => `${token.slice(0, -6)}AAAAAA`;
  const kept = await again();
  for (const [whose, other] of [
    ["the account's own", again],
    ["another account's", theirs],
  ] as const) {
    const [by, named] = [await again(), await other()];
    const { status } = await call("POST", "/api/auth/logout", {}, by.jwt, named.refreshToken);
    const left = [await accepted(by.jwt), await accepted(named.jwt)];
    check(`a logout with ${whose} cookie ends both`, status === 200 && !left.includes(true), left);

    const outcomes = { refreshed: 0, refused: 0, outlived: 0, failed: 0 };
    for (let round = 0; round < 40; round += 1) {
      const [owner, raced] = [await again(), await other()];
      const [refreshed, ended] = await Promise.all([
        new Promise((done) => setTimeout(done, round % 20)).then(() => refresh(raced.refreshToken)),
        call("POST", "/api/auth/logout", {}, owner.jwt, raced.refreshToken),
      ]);
      if (ended.status !== 200 || refreshed.status >= 500) outcomes.failed += 1;
      if (await accepted(owner.jwt)) outcomes.outlived += 1;
      if (refreshed.status !== 200) outcomes.refused += 1;
      else {
        outcomes.refreshed += 1;
        // A token spent before the logout read it proves nothing of another account's.
        if (whose === "the account's own" && (await accepted(session(refreshed).jwt!)))
          outcomes.outlived += 1;
      }
    }
    console.log(`     refreshes racing a logout with ${whose} cookie: ${JSON.stringify(outcomes)}`);
    check(
      `no session outlives a logout with ${whose} cookie`,
      outcomes.outlived === 0 && outcomes.failed === 0,
      outcomes,
    );
  }
  const [by, named] = [await again(), await theirs()];
  await call("POST", "/api/auth/logout", {}, by.jwt, forge(named.refreshToken));
  const left = [await accepted(by.jwt), await accepted(named.jwt)];
  check("a forged cookie ends no other account's session", !left[0] && left[1] === true, left);
  check("nor does any of them end the account's others", await accepted(kept.jwt));
};

/** A session ended or signed out of ends its sign-in: the tokens before and after each refresh. */
const endsSignIns = async (again: () => Promise<Required<Session>>): Promise<void> => {
  const refresh = (refreshToken: string) => call("POST", "/api/auth/refresh", { refreshToken });
  const revoke = (jwt: string, by: string) => {
    const { sessionId } = JSON.parse(
      Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8"),
    ) as { sessionId: string };
    return call("DELETE", `/api/auth/sessions/${sessionId}`, undefined, by);
  };
  const owner = await again();
  const ways: [string, (before: string, after: string) => Promise<Answer>][] = [
    ["a session listed before a refresh, ended", (before) => revoke(before, owner.jwt)],
    ["a refreshed session, ended", (_, later) => revoke(later, owner.jwt)],
    ["a logout with a refreshed token", (_, later) => call("POST", "/api/auth/logout", {}, later)],
    [
      "a logout with the token before a refresh",
      (before) => call("POST", "/api/auth/logout", {}, before),
    ],
  ];
  for (const [what, end] of ways) {
    const before = await again();
    const later = session(await refresh(before.refreshToken)) as Required<Session>;
    const live = (await accepted(before.jwt)) && (await accepted(later.jwt));
    const { status } = await end(before.jwt, later.jwt);
    const left = [await accepted(before.jwt), await accepted(later.jwt)];
    const renewed = (await refresh(later.refreshToken)).status;
    const ended = live && status === 200 && !left.includes(true) && renewed === 401;
    check(`${what}, ends the whole sign-in`, ended, { live, status, left, renewed });
  }

  const outcomes = { refreshed: 0, refused: 0, outlived: 0, failed: 0 };
  for (let round = 0; round < 60; round += 1) {
    const { jwt, refreshToken } = await again();
    const [refreshed, ended] = await Promise.all([
      new Promise((done) => setTimeout(done, round % 30)).then(() => refresh(refreshToken)),
      revoke(jwt, owner.jwt),
    ]);
    if (ended.status !== 200 || refreshed.status >= 500) outcomes.failed += 1;
    if (refreshed.status !== 200) {
      outcomes.refused += 1;
      continue;
    }
    outcomes.refreshed += 1;
    if (await accepted(session(refreshed).jwt!)) outcomes.outlived += 1;
  }
  console.log(`     refreshes racing the end of their session: ${JSON.stringify(outcomes)}`);
  check(
    "no refresh outlives the session it races the end of",
    outcomes.outlived === 0 && outcomes.failed === 0,
    outcomes,
  );
  check("the sign-in that ended them lives", await accepted(owner.jwt));
  const odd = await call("DELETE", "/api/auth/sessions/%00", undefined, owner.jwt);
  check("an id no session can have is not found", odd.status === 404, odd);
};

const EVENTS = ["entry.create", "entry.update", "entry.delete"];
const USER_UID = "plugin::users-permissions.user";

/** The webhooks a project has: one of every entry, one of the accounts by name. */
const addWebhooks = async (db: Knex): Promise<void> => {
  // Written before the server starts, which reads them once; its admin takes no local address.
  const hook = (name: string, events: string[], byType: Record<string, string[]>) => ({
    name,
    url: `http://127.0.0.1:${HOOKS_PORT}/${name}`,
    headers: "{}",
    events: JSON.stringify(events),
    content_type_events: JSON.stringify(byType),
    enabled: true,
  });
  await db("strapi_webhooks").insert([
    hook("all", EVENTS, {}),
    hook("accounts", [], { [USER_UID]: EVENTS }),
  ]);
};

/**
 * What each webhook is told of an account: what its owner or a guest does, the one that names
 * accounts alone, without what others wrote to it; an administrator's edit, both.
 */
const tellsWebhooks = async (db: Knex, admin: string): Promise<void> => {
  const told: { to: string; body: string }[] = [];
  const receiver = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      told.push({ to: req.url!.slice(1), body: Buffer.concat(parts).toString("utf8") });
      res.end();
    });
  });
  await new Promise<void>((done) => receiver.listen(HOOKS_PORT, "127.0.0.1", done));
  const during = async (work: () => Promise<Answer>) => {
    // What earlier checks wrote is still being sent.
    await new Promise((done) => setTimeout(done, 700));
    told.length = 0;
    const { status } = await work();
    await new Promise((done) => setTimeout(done, 700));
    return { status, told: told.filter(({ body }) => body.includes(`"uid":"${USER_UID}"`)) };
  };
  try {
    const account = await register("hooked");
    const { user, jwt } = account;
    const note = await call(
      "POST",
      "/content-manager/collection-types/api::note.note",
      { title: "a private note", owner: { connect: [{ documentId: user.documentId }] } },
      admin,
    );
    check("an administrator writes a note of the account's", note.status === 201, note);
    const cases: [string, () => Promise<Answer>][] = [
      [
        "a registration",
        () =>
          call("POST", "/api/auth/local/register", {
            username: "hooked-too",
            email: "hooked-too@example.test",
            password: OLD,
          }),
      ],
      [
        "a guest's forgotten password",
        () => call("POST", "/api/auth/forgot-password", { email: user.email }),
      ],
      [
        "PUT /api/users/:id",
        () => call("PUT", `/api/users/${user.id}`, { username: "renamed" }, jwt),
      ],
      ["a change of password", () => changePassword(jwt, OLD, NEW)],
      [
        "a change in a transaction of the project's own",
        () => call("POST", `/api/own-code/${user.id}`, {}),
      ],
    ];
    for (const [what, work] of cases) {
      const sent = await during(work);
      // Without a provider that sends, the mail fails once the account is written.
      const written = sent.status === 200 || what.includes("forgotten");
      check(
        `${what} is told to a webhook that names accounts, and to no other`,
        written && sent.told.map(({ to }) => to).join() === "accounts",
        sent,
      );
      const secret = /private note|"password"|resetPasswordToken|confirmationToken/;
      check(`${what} is told without a secret`, !sent.told.some(({ body }) => secret.test(body)));
    }
    const edited = await during(() =>
      call(
        "PUT",
        `/content-manager/collection-types/${USER_UID}/${user.documentId}`,
        { confirmed: true },
        admin,
      ),
    );
    check(
      "the Content Manager's edit of an account is told to both",
      edited.told
        .map(({ to }) => to)
        .sort()
        .join() === "accounts,all",
      edited,
    );
  } finally {
    receiver.close();
    await db("strapi_webhooks").delete();
  }
};

/** Sign-ins with the old password, and refreshes, sent all around the change. */
const race = async (db: Knex, admin: string, rounds: number): Promise<void> => {
  const outcomes = { before: 0, refused: 0, refreshed: 0, outlived: [] as string[] };
  const all = changes(db, admin);
  for (let round = 0; round < rounds; round += 1) {
    const [what, change] = all[round % all.length]!;
    // The change of address keeps the password: a later sign-in with it is no race.
    if (what.includes("address")) continue;
    const account = await register("racer");
    const { refreshToken } = session(await signIn(account.user.email, OLD));
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const racing: { answer: Answer; refresh: boolean }[] = [];
    let changing = true;
    // Six callers, each sending its next request once answered, until a little after the change.
    const callers = Array.from({ length: 6 }, async (_, caller) => {
      const refresh = refreshToken !== undefined && caller % 3 === 0;
      await wait(caller * 15);
      for (let last = false; !last; ) {
        last = !changing;
        const answer = refresh
          ? await call("POST", "/api/auth/refresh", { refreshToken })
          : await signIn(account.user.email, OLD);
        racing.push({ answer, refresh });
      }
    });
    await wait(60);
    const changed = await change(account);
    changing = false;
    await Promise.all(callers);
    if (changed.status !== 200)
      check(`the change racing sign-ins answers 200 (${what})`, false, changed);
    for (const { answer, refresh } of racing) {
      const { jwt, refreshToken: next } = session(answer);
      if (answer.status !== 200) {
        outcomes.refused += 1;
        continue;
      }
      if (refresh) outcomes.refreshed += 1;
      else outcomes.before += 1;
      if (await accepted(jwt!)) outcomes.outlived.push(`${what}: an access token`);
      if (
        next !== undefined &&
        (await call("POST", "/api/auth/refresh", { refreshToken: next })).status === 200
      )
        outcomes.outlived.push(`${what}: a refresh token`);
    }
  }
  console.log(
    `     ${outcomes.before} racing sign-ins and ${outcomes.refreshed} refreshes answered 200, ${outcomes.refused} were refused`,
  );
  check(
    "no racing sign-in or refresh outlives the change",
    outcomes.outlived.length === 0,
    outcomes,
  );
  check(
    "the race met both sides of the change",
    outcomes.before > 0 && outcomes.refused > 0,
    outcomes,
  );
};

/** Two changes proving the same password, or carrying the same code: one of them holds. */
const raceChanges = async (db: Knex): Promise<void> => {
  let held = 0;
  for (let round = 0; round < 5; round += 1) {
    const { jwt, user } = await register("twice");
    const answers = await Promise.all(
      ["First!pass1", "Second!pass2"].map((password) => changePassword(jwt, OLD, password)),
    );
    const code = `twice-${user.id}`;
    await db.raw("UPDATE up_users SET reset_password_token = ? WHERE id = ?", [code, user.id]);
    const resets = await Promise.all(
      ["Third!pass3", "Fourth!pass4"].map((password) =>
        call("POST", "/api/auth/reset-password", {
          code,
          password,
          passwordConfirmation: password,
        }),
      ),
    );
    // 401 where it came once the other change had ended the session it was sent with.
    const one = (pair: Answer[]) =>
      pair.filter((a) => a.status === 200).length === 1 &&
      pair.every((a) => [200, 400, 401].includes(a.status));
    if ([answers, resets].every(one)) held += 1;
    else console.log(JSON.stringify([answers.map((a) => a.status), resets.map((a) => a.status)]));
  }
  check("of two changes proving one password or code, one is made", held === 5, held);
};

/** The project's hooks on its accounts, each for a write by another part of Strapi. */
const runsHooks = async (dir: string, admin: string): Promise<void> => {
  const noted = (): string[] => {
    const log = join(dir, "hooks.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  const { user } = await register("hooked");
  const document = `/content-manager/collection-types/plugin::users-permissions.user/${user.documentId}`;
  const edit = (data: unknown) => call("PUT", document, data, admin);
  await edit({ confirmed: true });
  const mine = () => noted().filter((line) => line.endsWith(` ${user.username}`));
  const before = mine();
  await edit({ password: NEW });
  await changePassword(session(await signIn(user.email, NEW)).jwt!, NEW, OLD);
  check(
    "a hook runs once for each new password, whoever sets it, and for no other write",
    before.length === 0 && mine().join() === Array(2).fill(`note-password ${user.username}`).join(),
    mine(),
  );
  const live = session(await signIn(user.email, OLD)).jwt!;
  const kicked = `kicked-${user.username}`;
  await edit({ username: kicked });
  check("a hook ends an account's sessions with endSessions", !(await accepted(live)));
  await call("DELETE", document, undefined, admin);
  check(
    "a hook runs when an account is deleted",
    noted().at(-1) === `note-deletion ${kicked}`,
    noted(),
  );
};

/** An account the database refuses: neither the answer nor the log says what was sent for it. */
const keepsValuesOut = async (dir: string, db: Knex): Promise<void> => {
  const index =
    "camis_refused ON up_users (provider) WHERE username >= 'refused' AND username < 'refusee'";
  await db.raw(`CREATE UNIQUE INDEX ${index}`);
  const send = (username: string) =>
    call("POST", "/api/auth/local/register", {
      username,
      email: `${username}@example.test`,
      password: OLD,
    });
  await send("refused-first");
  const answer = await send("refused-second");
  await db.raw("DROP INDEX camis_refused");
  const said = `${JSON.stringify(answer)}\n${readFileSync(join(dir, LOG), "utf8")}`;
  check(
    "a failed query is answered and logged by its code, without its values",
    answer.status !== 200 && /SQLITE_CONSTRAINT|23505/.test(said) && !/refused-second/.test(said),
    said.slice(0, 2000),
  );
};

/** Addresses users-permissions takes, and a mailer or a database reads as another's or as none. */
const refusesLooseAddresses = async (admin: string): Promise<void> => {
  const { jwt, user } = await register("plain");
  const path = `/content-manager/collection-types/plugin::users-permissions.user/${user.documentId}`;
  for (const email of [`"${user.username}"@example.test`, `\u212a${user.username}@example.test`]) {
    const answers = [
      await call("POST", "/api/auth/local/register", { username: "loose", email, password: OLD }),
      await call("PUT", `/api/users/${user.id}`, { email }, jwt),
      await call("PUT", path, { email }, admin),
    ];
    check(
      `no account is given the address ${JSON.stringify(email.replace(/\d+/, ""))}`,
      answers.every(
        ({ status, body }) =>
          status === 400 &&
          (body as { error?: { message?: string } }).error?.message ===
            "email must be a valid email",
      ),
      answers,
    );
  }
};

/** Turns at one name in an hour: more than any account here takes, the raced ones included. */
const SIGN_INS_AN_HOUR = 200;

/** The limit per account, which the caller's address has no part in. */
const limitsSignIns = async (name: string): Promise<void> => {
  const statuses: number[] = [];
  for (let i = 0; i <= SIGN_INS_AN_HOUR; i += 1) statuses.push((await signIn(name, OLD)).status);
  const last = await signIn(name.toUpperCase(), OLD);
  check(
    "sign-ins to one name are refused once its turns of the hour are taken",
    statuses.lastIndexOf(400) === SIGN_INS_AN_HOUR - 1 &&
      statuses[SIGN_INS_AN_HOUR] === 429 &&
      last.status === 429 &&
      (await signIn("another", OLD)).status === 400,
    { statuses: statuses.slice(-3), last },
  );
};

const grantUserUpdate = async (db: Knex): Promise<void> => {
  const now = POSTGRES === undefined ? 0 : new Date(0);
  await db.raw(
    "INSERT INTO up_permissions (document_id, action, created_at, updated_at, published_at) VALUES ('camis-update', 'plugin::users-permissions.user.update', ?, ?, ?)",
    [now, now, now],
  );
  await db.raw(
    "INSERT INTO up_permissions_role_lnk (permission_id, role_id) SELECT p.id, r.id FROM up_permissions p, up_roles r WHERE p.document_id = 'camis-update' AND r.type = 'authenticated'",
  );
};

/** Each permission of a role over the API, as its row's id: one deleted and made again is another. */
const permissions = async (db: Knex): Promise<string[]> =>
  (await db("up_permissions").select("id", "action").orderBy("id")).map(
    ({ id, action }: { id: number; action: string }) => `${id} ${action}`,
  );

const administrator = async (first: boolean): Promise<string> => {
  const email = "admin@example.test";
  const answer = first
    ? await call("POST", "/admin/register-admin", {
        firstname: "Ada",
        lastname: "Admin",
        email,
        password: OLD,
      })
    : await call("POST", "/admin/login", { email, password: OLD });
  const token = (answer.body as { data?: { token?: string } } | null)?.data?.token;
  if (token === undefined) throw new Error(`administrator: ${JSON.stringify(answer)}`);
  return token;
};

const pollUntilUp = async (timeoutMs: number): Promise<boolean> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if ((await fetch(`${BASE}/_health`)).status === 204) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

/** The project's own settings for this run, in Strapi's per-environment configuration. */
const environment = (dir: string): void => {
  const env = join(dir, "config", "env", "production");
  mkdirSync(env, { recursive: true });
  // users-permissions' limit per caller address would refuse this script's own sign-ins.
  writeFileSync(
    join(env, "plugins.ts"),
    `export default { "users-permissions": { config: { ratelimit: { enabled: false } } } };\n`,
  );
  if (POSTGRES !== undefined)
    writeFileSync(
      join(dir, "config", "database.ts"),
      `export default { connection: { client: "postgres", connection: { connectionString: ${JSON.stringify(POSTGRES)} }, pool: { min: 0, max: 10 } } };\n`,
    );
};

const connect = (dir: string): Knex => {
  const project = createRequire(join(dir, "package.json"));
  const knex = createRequire(project.resolve("@strapi/database"))("knex") as (
    config: unknown,
  ) => Knex;
  return knex(
    POSTGRES === undefined
      ? {
          client: "better-sqlite3",
          connection: { filename: join(dir, ".tmp", "data.db") },
          useNullAsDefault: true,
        }
      : {
          client: "pg",
          // These statements are the smoke's own: they wait for the app's, whatever the server's default.
          connection: {
            connectionString: POSTGRES,
            options: "-c default_transaction_isolation=read\\ committed",
          },
        },
  );
};

const booted = async (
  dir: string,
  env: Record<string, string>,
  work: () => Promise<void>,
): Promise<void> => {
  const log = openSync(join(dir, LOG), "a");
  const proc: ChildProcess = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
    cwd: dir,
    stdio: ["ignore", log, "inherit"],
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT,
      STRAPI_TELEMETRY_DISABLED: "true",
      ...env,
    },
  });
  try {
    if (await pollUntilUp(180_000)) await work();
    else failures.push("Strapi did not answer GET /_health");
  } catch (error) {
    failures.push(String(error));
  } finally {
    await stopProcessGroup(proc);
    closeSync(log);
  }
};

const onUser = (name: string, trigger: HookTrigger): Hook => ({
  name,
  trigger,
  contentType: "User",
  input: [
    { name: "id", type: "integer" },
    { name: "username", type: "string" },
  ],
  output: [],
});
const hooks = [
  onUser("NotePassword", "afterPasswordChange"),
  onUser("NoteDeletion", "afterDelete"),
  onUser("EndKicked", "afterUpdate"),
];
/** The project's hand-written hooks, in place of the seeded stubs: what they were given, on file. */
const writeHooks = (dir: string): void => {
  const note = (name: string, line: string) =>
    `import { appendFileSync } from "node:fs";
import type { ${name}Hook } from "./contracts/${line}.contract";
export const ${name.charAt(0).toLowerCase()}${name.slice(1)}: ${name}Hook = {
  run(input) {
    appendFileSync("hooks.log", \`${line} \${input.username}\\n\`);
  },
};
`;
  writeFileSync(join(dir, "src/hooks/note-password.ts"), note("NotePassword", "note-password"));
  writeFileSync(join(dir, "src/hooks/note-deletion.ts"), note("NoteDeletion", "note-deletion"));
  writeFileSync(
    join(dir, "src/hooks/end-kicked.ts"),
    `import { endSessions } from "../accounts/sessions";
import type { EndKickedHook } from "./contracts/end-kicked.contract";
export const endKicked: EndKickedHook = {
  async run(input) {
    if (input.username.startsWith("kicked")) await endSessions(strapi, input.id);
  },
};
`,
  );
};

/** A route of the project's own, changing an account in a transaction it began itself. */
const writeOwnCode = (dir: string): void => {
  const own = join(dir, "src/api/own-code");
  for (const kind of ["routes", "controllers"]) mkdirSync(join(own, kind), { recursive: true });
  writeFileSync(
    join(own, "routes/own-code.ts"),
    `export default {
  routes: [{ method: "POST", path: "/own-code/:id", handler: "own-code.rename", config: { auth: false } }],
};
`,
  );
  writeFileSync(
    join(own, "controllers/own-code.ts"),
    `export default {
  async rename(ctx) {
    const users = strapi.plugin("users-permissions").service("user");
    await strapi.db.transaction(() => users.edit(Number(ctx.params.id), { username: "renamed-again" }));
    ctx.body = {};
  },
};
`,
  );
};

// An account's notes are a relation of its own, so an event of the account reads them.
const contentTypes = ownershipBundle.document.contentTypes.map((type) => ({
  ...type,
  fields: type.fields.map((field) =>
    field.name === "owner" && field.type === "relation"
      ? { ...field, inverse: "ownedNotes" }
      : field,
  ),
}));
const result = strapiAdapter.generate(
  { ...ownershipBundle, document: { ...ownershipBundle.document, contentTypes, hooks } },
  { projectName: "accounts" },
);
const dir = await mkdtemp(join(tmpdir(), "camis-accounts-"));
try {
  await materialize(result, dir);
  environment(dir);
  writeHooks(dir);
  writeOwnCode(dir);
  const linked = process.env.CAMIS_STRAPI_NODE_MODULES;
  if (linked !== undefined) symlinkSync(linked, join(dir, "node_modules"));
  else {
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund"], {
      cwd: dir,
      stdio: "inherit",
    });
    if (install.status !== 0)
      throw new Error(`npm install failed with exit code ${install.status}`);
  }
  // The server's TypeScript alone, without the admin panel's build: the API is what is checked.
  const compiled = spawnSync(join(dir, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"], {
    cwd: dir,
    stdio: "inherit",
  });
  if (compiled.status !== 0) throw new Error(`tsc failed with exit code ${compiled.status}`);
  const db = connect(dir);
  try {
    if (POSTGRES !== undefined) await db.raw("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    let before: string[] | undefined;
    for (const mode of ["legacy-support", "refresh"]) {
      console.log(`== CAMIS_JWT_MANAGEMENT=${mode}`);
      if (mode === "refresh") await addWebhooks(db);
      await booted(
        dir,
        {
          CAMIS_JWT_MANAGEMENT: mode,
          CAMIS_SESSIONS_COOKIE_NAME: COOKIE_NAME,
          // Served over http here, where koa sends no secure cookie.
          CAMIS_SESSIONS_COOKIE_SECURE: "false",
          CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR: String(SIGN_INS_AN_HOUR),
        },
        async () => {
          const first = mode === "legacy-support";
          if (first) await grantUserUpdate(db);
          const kept = await permissions(db);
          check(
            "a restart keeps every permission of the API's roles",
            before === undefined || before.join() === kept.join(),
            { before, kept },
          );
          before = kept;
          const admin = await administrator(first);
          const { refreshToken } = session(await signIn((await register("mode")).user.email, OLD));
          check(`the project issues ${mode} tokens`, (refreshToken !== undefined) === !first);
          await endsSessions(db, admin);
          await listsOwnSessions(db, !first);
          if (!first) await tellsWebhooks(db, admin);
          await runsHooks(dir, admin);
          await keepsValuesOut(dir, db);
          await refusesLooseAddresses(admin);
          await race(db, admin, 15);
          await raceChanges(db);
          await limitsSignIns("nobody");
        },
      );
    }
  } finally {
    await db.destroy();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`ACCOUNTS SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("ACCOUNTS SMOKE PASS");
