import { readFile } from "node:fs/promises";
import type { ContentType } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { blog } from "./__fixtures__/blog";
import { morphs } from "./__fixtures__/morphs";
import { secured } from "./__fixtures__/secured";
import type { Dialect } from "./dialect";
import { expressAdapterFor } from "./generate";
import { emitRoutes, type RouteOptions } from "./routes";

// The PostgreSQL (postgres-js) and MySQL (mysql2) clients answer every query with a promise and
// have none of better-sqlite3's synchronous calls, so the generated API awaits each query, which
// better-sqlite3's client answers too, and one project serves its routes on every database.
const DIALECTS: Dialect[] = ["sqlite", "pgsql", "mysql"];
const SYNCHRONOUS_CALL = /\.(all|get|run|values)\(\)|\.returning\(\)\.get\(\)/;

const article = {
  name: "Article",
  kind: "collection",
  fields: [
    { type: "string", name: "title", maxLength: 40 },
    { type: "boolean", name: "published" },
    { type: "text", name: "summary" },
  ],
} as ContentType;

const variants: [string, RouteOptions][] = [
  ["unsecured", {}],
  ["secured", { secured: true }],
  ["unsecured, with an AI field", { aiColumns: ["summary"] }],
  ["unsecured, owning links", { links: "own" }],
  ["secured, owning links", { secured: true, links: "own" }],
  ["secured, reading inverses", { secured: true, links: "inverse" }],
  ["secured, with an AI field", { secured: true, aiColumns: ["summary"] }],
  [
    "secured, with an AI field, owning links",
    { secured: true, aiColumns: ["summary"], links: "own" },
  ],
  ["unsecured, with an AI field, owning links", { aiColumns: ["summary"], links: "own" }],
  ["unsecured, reading inverses", { links: "inverse" }],
];

/** How many transactions each variant's router opens: a create, an update and a delete at most. */
const TRANSACTIONS: Record<string, number> = {
  unsecured: 0,
  secured: 2,
  "unsecured, with an AI field": 0,
  "unsecured, owning links": 3,
  "secured, owning links": 3,
  "secured, reading inverses": 2,
  "secured, with an AI field": 2,
  "secured, with an AI field, owning links": 3,
  "unsecured, with an AI field, owning links": 3,
  "unsecured, reading inverses": 0,
};

describe("the generated routers on every database", () => {
  for (const dialect of DIALECTS) {
    for (const [name, options] of variants) {
      const ts = emitRoutes(article, ["author_id"], { ...options, dialect });
      it(`call none of better-sqlite3's synchronous API (${name}, ${dialect})`, () => {
        expect(ts).not.toMatch(SYNCHRONOUS_CALL);
        expect(ts).not.toContain(".returning()");
      });
      it(`hand Express 4 every async route through asyncRoute (${name}, ${dialect})`, () => {
        expect(ts).toContain('import { asyncRoute } from "../async-route";');
        const routes = ts.match(/articlesRouter\.(get|post|patch|delete)\(/g) ?? [];
        const wrapped = ts.match(/articlesRouter\.\w+\("[^"]+", asyncRoute\(async \(/g) ?? [];
        expect(routes.length).toBe(5);
        expect(wrapped.length).toBe(5);
      });
    }
  }

  it("reads one row as the first of at most one", () => {
    const ts = emitRoutes(article, [], { dialect: "pgsql" });
    expect(ts).toContain(
      "const find = async (id: number) =>\n  (await db.select().from(articles).where(eq(articles.id, id)).limit(1))[0];",
    );
  });

  it("lists rows in id order, which no database guarantees without one", () => {
    expect(emitRoutes(article, [], { dialect: "pgsql" })).toContain(
      "await db.select().from(articles).orderBy(asc(articles.id))",
    );
    expect(emitRoutes(article, [], { secured: true, dialect: "pgsql" })).toContain(
      "await db.select().from(articles).orderBy(asc(articles.id))",
    );
  });

  it("serves only an id every database can compare, a 32-bit one, answering 404 for any other", () => {
    for (const [, options] of variants) {
      const ts = emitRoutes(article, [], { ...options, dialect: "pgsql" });
      expect(ts).toContain('import { routeId } from "../ids";');
      expect(ts).toContain(
        'export const articlesRouter = Router();\narticlesRouter.param("id", routeId);',
      );
      expect(ts).toContain('articlesRouter.get("/:id", asyncRoute(async (req, res) => {');
    }
  });

  it("takes an insert's id from RETURNING, or from MySQL's insert id, and reads the row back", () => {
    for (const dialect of ["sqlite", "pgsql"] as const)
      expect(emitRoutes(article, [], { dialect })).toContain(
        "const [{ id }] = await db.insert(articles).values(data as typeof articles.$inferInsert).returning({ id: articles.id });",
      );
    expect(emitRoutes(article, [], { dialect: "mysql" })).toContain(
      "const [{ id }] = await db.insert(articles).values(data as typeof articles.$inferInsert).$returningId();",
    );
    expect(emitRoutes(article, [], { dialect: "pgsql" })).toContain(
      "  const row = await find(id);\n  if (!row) throw new Error(`articles ${id} was written but could not be read back`);\n  res.status(201).json(row);",
    );
  });

  it("differ across databases only in how an insert answers its id and in the row lock", () => {
    const locked = (ts: string) =>
      ts.replace(
        "(await tx.select().from(articles).where(eq(articles.id, id)).limit(1))[0];",
        '(await tx.select().from(articles).where(eq(articles.id, id)).limit(1).for("update"))[0];',
      );
    for (const [name, options] of variants) {
      const sqlite = emitRoutes(article, [], { ...options, dialect: "sqlite" });
      const lockedOrNot =
        options.secured === true || options.links === "own" ? locked : (ts: string) => ts;
      expect(emitRoutes(article, [], { ...options, dialect: "pgsql" }), name).toBe(
        lockedOrNot(sqlite),
      );
      expect(emitRoutes(article, [], { ...options, dialect: "mysql" }), name).toBe(
        lockedOrNot(sqlite).replaceAll(".returning({ id: articles.id })", ".$returningId()"),
      );
    }
  });

  it("update, then read the row back, as no MySQL update returns it", () => {
    const ts = emitRoutes(article, [], { dialect: "mysql" });
    expect(ts).toContain(
      "    await db.update(articles).set(data).where(eq(articles.id, id));\n  const row = await find(id);",
    );
  });

  it("answer an unsecured update with nothing to write with the row unchanged, as the secured one does", () => {
    const ts = emitRoutes(article, [], { dialect: "sqlite" });
    expect(ts).toContain(
      "  if (Object.keys(data).length > 0)\n    await db.update(articles).set(data).where(eq(articles.id, id));",
    );
  });

  it("answer a create whose row cannot be read back with a 500, on every router", () => {
    for (const [name, options] of variants)
      expect(emitRoutes(article, [], { ...options, dialect: "mysql" }), name).toContain(
        "if (!row) throw new Error(`articles ${id} was written but could not be read back`);",
      );
  });

  describe("a secured update or delete", () => {
    const lock = {
      sqlite: "(await tx.select().from(articles).where(eq(articles.id, id)).limit(1))[0];",
      pgsql:
        '(await tx.select().from(articles).where(eq(articles.id, id)).limit(1).for("update"))[0];',
      mysql:
        '(await tx.select().from(articles).where(eq(articles.id, id)).limit(1).for("update"))[0];',
    };
    for (const dialect of DIALECTS) {
      it(`reads its row, checks it and writes it in one transaction, the row locked (${dialect})`, () => {
        const ts = emitRoutes(article, [], { secured: true, dialect });
        expect(ts).toContain(
          `const lockRow = async (tx: Executor, id: number) =>\n  ${lock[dialect]}`,
        );
        expect(ts).toContain(
          '  const outcome = await atomic(async (tx) => {\n    const existing = await lockRow(tx, id);\n    if (!existing) return { status: 404, error: "not found" };\n    const write = await permittedUpdate(tx, req, existing, incoming);\n    if ("error" in write) return write;\n    if (Object.keys(write.data).length > 0)\n      await tx.update(articles).set(write.data).where(eq(articles.id, id));',
        );
        expect(ts).toContain(
          '  const deleted = await atomic(async (tx) => {\n    const existing = await lockRow(tx, id);\n    if (!existing || !recordAllowed(req, "Article", "delete", existing)) return false;\n    await tx.delete(articles).where(eq(articles.id, id));\n    return true;\n  });',
        );
      });
    }
    it("checks the record condition, the field rules and the bounds of what it writes", () => {
      const ts = emitRoutes(article, [], { secured: true, dialect: "pgsql" });
      expect(ts).toContain(
        '  if (!recordAllowed(req, "Article", "update", existing)) return { status: 404, error: "not found" };\n  const permitted = stripWrites(req, "Article", { ...existing, ...incoming }, incoming);\n  const read = readValues(permitted, VALUES);\n  if ("error" in read) return { status: 400, error: read.error };\n  const data = read.values;\n  if (!recordAllowed(req, "Article", "update", { ...existing, ...data })) return { status: 403, error: "forbidden" };\n  const longer = tooLong(data, MAX_LENGTHS);\n  if (longer !== null) return { status: 400, error: longer };',
      );
    });
    it("generates AI fields outside the transaction, writing them only if the locked row permits the same write", () => {
      const ts = emitRoutes(article, [], {
        secured: true,
        aiColumns: ["summary"],
        dialect: "pgsql",
      });
      const patch = ts.slice(ts.indexOf("articlesRouter.patch("));
      const populate = patch.indexOf(
        'await populateAiFields("Article", { ...before.data }, "update")',
      );
      expect(populate).toBeGreaterThan(0);
      expect(patch.indexOf("await atomic(")).toBeGreaterThan(populate);
      expect(patch).toContain(
        '    if (JSON.stringify(write.data) !== JSON.stringify(before.data))\n      return { status: 409, error: "the entry changed while it was being updated; send the update again" };',
      );
    });
  });

  describe("an unsecured update or delete of a row with to-many links", () => {
    for (const dialect of DIALECTS) {
      const ts = emitRoutes(article, [], { links: "own", dialect });
      it(`reads its row locked inside the transaction that writes it, answering 404 when it is gone (${dialect})`, () => {
        expect(ts).toContain(
          '  const written = await atomic(async (tx) => {\n    const existing = await lockRow(tx, id);\n    if (!existing) return false;\n    if (Object.keys(data).length > 0)\n      await tx.update(articles).set(data).where(eq(articles.id, id));\n    await writeLinks(tx, "Article", id, body);\n    return true;\n  });\n  if (!written) {\n    res.status(404).json({ error: "not found" });\n    return;\n  }',
        );
        expect(ts).toContain(
          '  await atomic(async (tx) => {\n    if (!(await lockRow(tx, id))) return;\n    await dropLinks(tx, "Article", id);\n    await tx.delete(articles).where(eq(articles.id, id));\n  });\n  res.status(204).end();',
        );
      });
      it(`answers 404 for a missing row before checking its links or generating anything (${dialect})`, () => {
        expect(ts).toContain(
          '  const id = Number(req.params.id);\n  if (!(await find(id))) {\n    res.status(404).json({ error: "not found" });\n    return;\n  }\n  const body = pick(',
        );
      });
    }
  });

  it("write a row and its to-many links in one transaction", () => {
    const ts = emitRoutes(article, [], { links: "own", dialect: "pgsql" });
    expect(ts).toContain('import { atomic, type Executor } from "../db/atomic";');
    expect(ts).toContain(
      '  const id = await atomic(async (tx) => {\n    const [{ id }] = await tx.insert(articles).values(data as typeof articles.$inferInsert).returning({ id: articles.id });\n    await writeLinks(tx, "Article", id, body);\n    return id;\n  });',
    );
  });
});

/** What each `await` in a body awaits, up to the end of its line. */
const awaited = (body: string): string[] =>
  [...body.matchAll(/\bawait\s+([^\n]*)/g)].map((m) => m[1] ?? "");

/** A query through the transaction, or a helper handed the transaction as its first argument. */
const THROUGH_TX = /^\(?(tx\.|[A-Za-z]\w*\(tx[,)])/;

/** The body of each `atomic(async (tx) => { … })` callback in emitted code. */
const atomicBodies = (ts: string): string[] =>
  [...ts.matchAll(/atomic\(async \(tx\) => \{\n([\s\S]*?)\n {2}\}\);/g)].map((m) => m[1] ?? "");

// A transaction holds a pooled connection on PostgreSQL and MySQL: a query inside it through the
// pool waits for a second one, and as many concurrent transactions as the pool holds wait forever.
describe("a transaction's queries", () => {
  for (const dialect of DIALECTS) {
    for (const [name, options] of variants) {
      it(`go through its tx, never the pool (${name}, ${dialect})`, () => {
        const ts = emitRoutes(article, ["author_id"], { ...options, dialect });
        const bodies = atomicBodies(ts);
        expect(bodies).toHaveLength(TRANSACTIONS[name] ?? -1);
        for (const body of bodies) {
          expect(body).not.toMatch(/\bdb\b/);
          expect(body).not.toMatch(/\b(find|view)\(/);
          expect(body).not.toMatch(
            /\b(checkLinks|permittedUpdate|readLinks)\(req|\b(checkLinks|readLinks)\("/,
          );
          // A transaction holds its row locks while it waits, so it awaits nothing but its own
          // queries: never the AI provider, which can take seconds.
          expect(body).not.toMatch(/\bpopulateAiFields\(|\bgenerate\(/);
          for (const expression of awaited(body)) expect(expression).toMatch(THROUGH_TX);
        }
      });
    }
  }

  it("pass the link checks their executor, the transaction's inside it", () => {
    const ts = emitRoutes(article, [], { secured: true, links: "own", dialect: "pgsql" });
    expect(ts).toContain("    const write = await permittedUpdate(tx, req, existing, incoming);");
    expect(ts).toContain(
      '  const refused = await checkLinks(executor, "Article", permitted, allowed(req));',
    );
    expect(ts).toContain(
      'const refused = await checkLinks(db, "Article", permitted, allowed(req));',
    );
    expect(ts).toContain(
      'filterRead(req, "Article", await readLinks(db, "Article", row, allowed(req)));',
    );
  });
});

describe("the generated project on every database", () => {
  const generate = (dialect: Dialect, bundle = morphs) =>
    expressAdapterFor(dialect).generate(bundle, { projectName: "notes" });
  const content = (dialect: Dialect, path: string, bundle = morphs) =>
    generate(dialect, bundle).files.find((f) => f.path === path)?.content ?? "";

  it("forwards an async route's error to Express's error handler", async () => {
    const wrapper = content("sqlite", "src/async-route.ts", secured);
    expect(wrapper).toContain("route(req, res).catch(next);");
    await expect(wrapper).toMatchFileSnapshot("./__golden__/async-route.ts.txt");
  });

  it("awaits every link query", async () => {
    for (const dialect of DIALECTS) {
      const morphsFile = content(dialect, "src/morphs.ts");
      expect(morphsFile, dialect).not.toMatch(SYNCHRONOUS_CALL);
      expect(morphsFile, dialect).toBe(content("sqlite", "src/morphs.ts"));
    }
  });

  for (const dialect of DIALECTS) {
    it(`runs a transaction its client can hold (${dialect})`, async () => {
      await expect(content(dialect, "src/db/atomic.ts")).toMatchFileSnapshot(
        `./__golden__/atomic/atomic.${dialect}.ts.txt`,
      );
    });
    it(`regenerates identically (${dialect})`, () => {
      expect(generate(dialect)).toEqual(generate(dialect));
      expect(generate(dialect, secured)).toEqual(generate(dialect, secured));
    });
  }

  it("keeps the transaction helper to secured projects and projects with to-many links", () => {
    expect(content("sqlite", "src/db/atomic.ts", secured)).not.toBe("");
    expect(content("sqlite", "src/db/atomic.ts", blog)).toBe("");
  });

  it("answers an error any route hands on as JSON, from the last middleware", async () => {
    for (const bundle of [secured, blog]) {
      const server = content("pgsql", "src/server.ts", bundle);
      expect(server).toContain('import { errorHandler } from "./error-handler";');
      expect(server.trimEnd().endsWith("app.use(errorHandler);")).toBe(true);
    }
    await expect(content("pgsql", "src/error-handler.ts", blog)).toMatchFileSnapshot(
      "./__golden__/error-handler.ts.txt",
    );
    await expect(content("pgsql", "src/ids.ts", blog)).toMatchFileSnapshot(
      "./__golden__/ids.ts.txt",
    );
  });

  it("query links only through the executor they are given", () => {
    const morphsFile = content("pgsql", "src/morphs.ts");
    expect(morphsFile).not.toContain('import { db } from "./db/client";');
    expect(morphsFile).not.toMatch(/\bdb\./);
    expect(morphsFile).toContain(
      "export const checkLinks = async (\n  executor: Executor,\n  type: string,",
    );
    expect(morphsFile).toContain(
      "  Book: async (executor, id) =>\n    (await executor.select().from(books)",
    );
  });

  it("run MySQL's transactions at READ COMMITTED, where InnoDB takes no gap locks", () => {
    expect(content("mysql", "src/db/atomic.ts")).toContain('{ isolationLevel: "read committed" }');
    expect(content("pgsql", "src/db/atomic.ts")).not.toContain("isolationLevel");
  });

  it("retries a transaction a database gave up on, a bounded number of times", () => {
    expect(content("mysql", "src/db/atomic.ts")).toContain("const RETRIED = new Set([1213]);");
    expect(content("pgsql", "src/db/atomic.ts")).toContain(
      'const RETRIED = new Set(["40001", "40P01"]);',
    );
    for (const dialect of ["mysql", "pgsql"] as const)
      expect(content(dialect, "src/db/atomic.ts")).toContain("const ATTEMPTS = 3;");
  });

  it("states the Node versions better-sqlite3 12 has prebuilt binaries for", () => {
    const generated = JSON.parse(content("sqlite", "package.json", blog)) as {
      engines?: Record<string, string>;
    };
    expect(generated.engines).toEqual({ node: ">=20" });
  });

  it("installs the better-sqlite3 major its runtime test runs", async () => {
    const own = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      devDependencies: Record<string, string>;
    };
    const generated = JSON.parse(content("sqlite", "package.json", blog)) as {
      dependencies: Record<string, string>;
    };
    const major = (range: string | undefined) => /\d+/.exec(range ?? "")?.[0];
    expect(major(generated.dependencies["better-sqlite3"])).toBe(
      major(own.devDependencies["better-sqlite3"]),
    );
  });

  it("refuses a link to an id no database row can have", () => {
    expect(content("pgsql", "src/morphs.ts")).toContain("  if (!isId(link.id)) return false;");
  });

  it("states MySQL's routes in a golden file of their own", async () => {
    await expect(content("mysql", "src/routes/notes.ts")).toMatchFileSnapshot(
      "./__golden__/morphs/notes.routes.mysql.ts.txt",
    );
  });
});
