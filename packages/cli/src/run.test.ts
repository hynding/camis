import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { NOTHING_MIRRORED } from "./io";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { materialize, mirrorProtected, protectedFiles } from "@camis/adapter-kernel";
import type { Io } from "./io";
import { run } from "./run";

const lines: string[] = [];
let tmp = "";
afterEach(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true });
  tmp = "";
  lines.length = 0;
});

// A real-fs Io rooted at a temp dir (for the end-to-end build).
const realIo = (cwd: string): Io => ({
  readFile: (p) => readFile(p, "utf8"),
  writeFile: (p, c) => writeFile(p, c),
  materialize,
  makeDir: async (p) => {
    await mkdir(p, { recursive: true });
  },
  list: (dir) => readdir(dir),
  remove: (p) => rm(p),
  mirror: mirrorProtected,
  protectedFiles,
  exec: () => Promise.resolve(0),
  out: (l) => lines.push(l),
  cwd,
});

describe("run", () => {
  it("prints usage and exits 1 on an unknown command", async () => {
    const io: Io = {
      readFile: () => Promise.resolve(""),
      writeFile: () => Promise.resolve(),
      materialize: () => Promise.resolve(),
      makeDir: () => Promise.resolve(),
      list: () => Promise.resolve([]),
      remove: () => Promise.resolve(),
      mirror: () => Promise.resolve(NOTHING_MIRRORED),
      exec: () => Promise.resolve(0),
      out: (l) => lines.push(l),
      cwd: "/p",
    };
    expect(await run(["wat"], io)).toBe(1);
    expect(lines.join("\n").toLowerCase()).toContain("usage");
  });

  it("EXIT CRITERIA: a single config builds a target end-to-end", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-e2e-"));
    await writeFile(
      join(tmp, "camis.json"),
      JSON.stringify({
        version: 1,
        contentTypes: [
          {
            name: "Article",
            kind: "collection",
            fields: [{ type: "string", name: "title", required: true }],
          },
        ],
        components: [],
      }),
    );
    await writeFile(
      join(tmp, "camis.config.json"),
      JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "express", out: "./generated/api" }],
      }),
    );

    const code = await run(["build", "--config", join(tmp, "camis.config.json")], realIo(tmp));
    expect(code).toBe(0);
    const pkg = JSON.parse(await readFile(join(tmp, "generated/api/package.json"), "utf8"));
    expect(pkg.dependencies["drizzle-orm"]).toBeDefined();
    expect(lines.join("\n")).toContain("wrote");
  });

  it("embeds a Filament panel in an existing app, never over a file the app holds", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-embed-"));
    await writeFile(
      join(tmp, "camis.json"),
      JSON.stringify({
        version: 1,
        contentTypes: [
          { name: "User", kind: "collection", builtin: "user", fields: [] },
          { name: "Note", kind: "collection", fields: [{ type: "string", name: "body" }] },
        ],
        components: [],
      }),
    );
    await writeFile(
      join(tmp, "roles.json"),
      JSON.stringify({
        roles: [
          { name: "admin", admin: true, grants: [{ contentType: "Note", actions: ["read"] }] },
        ],
      }),
    );
    const embed = { panel: "panel", middleware: ["verified"], roleAttribute: "role" };
    await writeFile(
      join(tmp, "camis.config.json"),
      JSON.stringify({
        ir: "./camis.json",
        roles: "./roles.json",
        targets: [{ target: "filament", out: "./app", embed }],
      }),
    );
    await mkdir(join(tmp, "app/app/Policies"), { recursive: true });
    await writeFile(join(tmp, "app/app/Policies/NotePolicy.php"), "HOST");

    const config = join(tmp, "camis.config.json");
    expect(await run(["build", "--config", config], realIo(tmp))).toBe(1);
    expect(await readFile(join(tmp, "app/app/Policies/NotePolicy.php"), "utf8")).toBe("HOST");
    expect(lines.join("\n")).toContain("app/Policies/NotePolicy.php");

    await rm(join(tmp, "app/app/Policies/NotePolicy.php"));
    lines.length = 0;
    expect(await run(["build", "--config", config], realIo(tmp))).toBe(0);
    const provider = await readFile(
      join(tmp, "app/app/Providers/Filament/PanelPanelProvider.php"),
      "utf8",
    );
    expect(provider).toContain("'verified'");
    expect(lines.join("\n")).toContain("bootstrap/providers.php");
  });

  it("imports a Strapi project with plugin user relations end-to-end", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-user-"));
    const schemaDir = join(tmp, "strapi-app/src/api/note/content-types/note");
    await mkdir(schemaDir, { recursive: true });
    await writeFile(
      join(schemaDir, "schema.json"),
      JSON.stringify({
        kind: "collectionType",
        collectionName: "notes",
        info: { singularName: "note", pluralName: "notes", displayName: "Note" },
        options: {},
        pluginOptions: {},
        attributes: {
          text: { type: "text" },
          owner: {
            type: "relation",
            relation: "manyToOne",
            target: "plugin::users-permissions.user",
          },
        },
      }),
    );
    const io = realIo(tmp);
    const importCode = await run(
      ["import", "strapi", join(tmp, "strapi-app"), "--out", join(tmp, "camis.json")],
      io,
    );
    expect(importCode).toBe(0);
    const ir = JSON.parse(await readFile(join(tmp, "camis.json"), "utf8")) as {
      contentTypes: { name: string; builtin?: string }[];
    };
    expect(ir.contentTypes.find((ct) => ct.name === "User")?.builtin).toBe("user");

    await writeFile(
      join(tmp, "camis.config.json"),
      JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./generated/admin" }],
      }),
    );
    const genCode = await run(["generate", "--config", join(tmp, "camis.config.json")], io);
    expect(genCode).toBe(0);
    expect(lines.some((l) => l.includes("filament:"))).toBe(true);
  });
});

describe("run — import strapi --admin-roles-from", () => {
  it("writes the Strapi database's admin roles to --roles-out", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-admin-roles-"));
    const schemaDir = join(tmp, "strapi-app/src/api/book/content-types/book");
    await mkdir(schemaDir, { recursive: true });
    await writeFile(
      join(schemaDir, "schema.json"),
      JSON.stringify({
        kind: "collectionType",
        info: { singularName: "book", pluralName: "books", displayName: "Book" },
        attributes: { title: { type: "string" } },
      }),
    );
    const database = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../adapter-strapi/src/import/__fixtures__/strapi-php-admin.db",
    );
    const code = await run(
      [
        "import",
        "strapi",
        join(tmp, "strapi-app"),
        "--out",
        join(tmp, "camis.json"),
        "--admin-roles-from",
        database,
        "--roles-out",
        join(tmp, "admin-roles.json"),
      ],
      realIo(tmp),
    );
    expect(code, lines.join("\n")).toBe(0);
    const roles = JSON.parse(await readFile(join(tmp, "admin-roles.json"), "utf8")) as {
      roles: { name: string }[];
    };
    expect(roles.roles.map((r) => r.name)).toContain("editor");
  });
});

describe("run — --custom-field", () => {
  const project = async (): Promise<string> => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-custom-field-"));
    const schemaDir = join(tmp, "strapi-app/src/api/film/content-types/film");
    await mkdir(schemaDir, { recursive: true });
    await writeFile(
      join(schemaDir, "schema.json"),
      JSON.stringify({
        kind: "collectionType",
        info: { singularName: "film", pluralName: "films", displayName: "Film" },
        attributes: {
          rating: { type: "customField", customField: "plugin::stars.rating" },
          review: { type: "customField", customField: "global::html" },
        },
      }),
    );
    return join(tmp, "strapi-app");
  };
  const fields = async (path: string): Promise<unknown> =>
    (JSON.parse(await readFile(path, "utf8")) as { contentTypes: { fields: unknown }[] })
      .contentTypes[0]?.fields;

  it("imports each named custom field as the Strapi type it stores", async () => {
    const source = await project();
    const out = join(tmp, "camis.json");
    const args = ["import", "strapi", source, "--out", out];
    const named = [
      "--custom-field",
      "plugin::stars.rating=integer",
      "--custom-field",
      "global::html=richtext",
    ];
    expect(await run([...args, ...named], realIo(tmp)), lines.join("\n")).toBe(0);
    expect(await fields(out)).toEqual([
      { type: "integer", name: "rating", editor: { name: "plugin::stars.rating" } },
      { type: "richText", name: "review", editor: { name: "global::html" } },
    ]);
  });
  it("names them for camis new --from-strapi too", async () => {
    const source = await project();
    const args = [
      "new",
      join(tmp, "app"),
      "--from-strapi",
      source,
      "--skip-scaffold",
      "--skip-build",
    ];
    const named = ["--custom-field", "plugin::stars.rating=integer"];
    const io: Io = {
      ...realIo(tmp),
      writeFile: async (path, content) => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content);
      },
    };
    expect(await run([...args, ...named], io), lines.join("\n")).toBe(0);
    expect(await fields(join(tmp, "app/camis.json"))).toEqual([
      { type: "integer", name: "rating", editor: { name: "plugin::stars.rating" } },
    ]);
  });
  it("refuses a custom field it cannot read", async () => {
    const source = await project();
    const args = ["import", "strapi", source, "--custom-field", "plugin::stars.rating"];
    expect(await run(args, realIo(tmp))).toBe(1);
    expect(lines.join("\n")).toContain("--custom-field takes <uid>=<strapi type>");
  });
});

describe("run — import strapi --roles-from", () => {
  it("writes the export's roles beside the IR, and a build takes both", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-roles-"));
    const schemaDir = join(tmp, "strapi-app/src/api/book/content-types/book");
    await mkdir(schemaDir, { recursive: true });
    await writeFile(
      join(schemaDir, "schema.json"),
      JSON.stringify({
        kind: "collectionType",
        info: { singularName: "book", pluralName: "books", displayName: "Book" },
        attributes: { title: { type: "string" } },
      }),
    );
    const archive = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../adapter-filament/src/strapi-api/__fixtures__/transfer/strapi-php-export.tar.gz.enc",
    );
    const io = realIo(tmp);
    const code = await run(
      [
        "import",
        "strapi",
        join(tmp, "strapi-app"),
        "--out",
        join(tmp, "camis.json"),
        "--roles-from",
        archive,
        "--key",
        "camis-fixture-key",
        "--roles-out",
        join(tmp, "roles.json"),
      ],
      io,
    );
    expect(code, lines.join("\n")).toBe(0);
    const roles = JSON.parse(await readFile(join(tmp, "roles.json"), "utf8")) as {
      roles: { name: string; grants: unknown[] }[];
    };
    expect(roles.roles.find((r) => r.name === "public")?.grants).toEqual([
      { contentType: "Book", actions: ["read"] },
    ]);
    await writeFile(
      join(tmp, "camis.config.json"),
      JSON.stringify({
        ir: "./camis.json",
        roles: "./roles.json",
        targets: [{ target: "filament", out: "./generated/admin", apiStyle: "strapi" }],
      }),
    );
    expect(await run(["generate", "--config", join(tmp, "camis.config.json")], io)).toBe(0);
  });
});

describe("run — scaffold --storage", () => {
  // Only bootstrap/app.php exists: the composer.json probe must still miss (or the scaffold
  // refuses the directory), while the strapi path's bootstrap patch must find its file.
  const BOOTSTRAP = `return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        //
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        //
    })->create();
`;

  const fakeIo = (): { io: Io; execCalls: string[][] } => {
    const execCalls: string[][] = [];
    const io: Io = {
      readFile: (p) =>
        p.endsWith("bootstrap/app.php")
          ? Promise.resolve(BOOTSTRAP)
          : Promise.reject(new Error(`ENOENT ${p}`)),
      writeFile: () => Promise.resolve(),
      materialize: () => Promise.resolve(),
      makeDir: () => Promise.resolve(),
      list: () => Promise.resolve([]),
      remove: () => Promise.resolve(),
      mirror: () => Promise.resolve(NOTHING_MIRRORED),
      exec: (cmd, args) => {
        execCalls.push([cmd, ...args]);
        return Promise.resolve(0);
      },
      out: (l) => lines.push(l),
      cwd: "/proj",
    };
    return { io, execCalls };
  };

  it("rejects a --storage value other than laravel or strapi", async () => {
    const { io, execCalls } = fakeIo();
    const code = await run(["scaffold", "filament", "app", "--storage", "cockroachdb"], io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("✗ scaffold --storage must be laravel or strapi");
    expect(execCalls).toEqual([]);
  });

  it("passes --storage strapi through to scaffoldCommand", async () => {
    const { io, execCalls } = fakeIo();
    const code = await run(["scaffold", "filament", "app", "--storage", "strapi"], io);
    expect(code).toBe(0);
    expect(execCalls).toEqual([
      ["composer", "create-project", "laravel/laravel:^12", "/proj/app", "--no-interaction"],
      ["composer", "require", "firebase/php-jwt", "visus/cuid2", "--no-interaction"],
    ]);
  });

  it("passes --laravel and --filament through to scaffoldCommand", async () => {
    const { io, execCalls } = fakeIo();
    await run(["scaffold", "filament", "app", "--laravel", "12.4.1", "--filament", "5.0.3"], io);
    expect(execCalls[0]).toEqual([
      "composer",
      "create-project",
      "laravel/laravel:12.4.1",
      "/proj/app",
      "--no-interaction",
    ]);
    expect(execCalls[1]).toEqual([
      "composer",
      "require",
      "filament/filament:5.0.3",
      "--no-interaction",
    ]);
  });

  it("passes --lock through to scaffoldCommand, resolved from the working folder", async () => {
    const { io } = fakeIo();
    const code = await run(["scaffold", "filament", "app", "--lock", "locks/composer.lock"], io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("✗ cannot read /proj/locks/composer.lock");
  });

  it("defaults --storage to laravel when omitted", async () => {
    const { io, execCalls } = fakeIo();
    const code = await run(["scaffold", "filament", "app"], io);
    expect(code).toBe(1); // User.php read fails against this fake Io; sequence still runs first
    expect(execCalls.length).toBeGreaterThan(2);
  });
});

describe("run — new", () => {
  const fsIo = (cwd: string): Io => ({
    ...realIo(cwd),
    writeFile: async (p, c) => {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, c);
    },
  });

  it("needs a directory", async () => {
    const io = fsIo("/nowhere");
    expect(await run(["new"], io)).toBe(1);
    expect(lines.join("\n")).toContain("✗ new needs <dir>");
  });

  it("EXIT CRITERIA: creates the example project and builds Strapi + Express from it", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-new-"));
    const code = await run(
      ["new", "blog", "--template", "example", "--targets", "strapi,express"],
      fsIo(tmp),
    );
    expect(code).toBe(0);
    const article = await readFile(
      join(tmp, "blog/generated/strapi/src/api/article/content-types/article/schema.json"),
      "utf8",
    );
    expect(JSON.parse(article).attributes.cover.allowedTypes).toEqual([
      "images",
      "files",
      "videos",
    ]);
    expect(await readFile(join(tmp, "blog/generated/express/package.json"), "utf8")).toBeTruthy();

    // A later `camis build` from inside the project regenerates the same output.
    const projectIo = fsIo(join(tmp, "blog"));
    expect(await run(["build"], projectIo)).toBe(0);
    expect(
      await readFile(
        join(tmp, "blog/generated/strapi/src/api/article/content-types/article/schema.json"),
        "utf8",
      ),
    ).toBe(article);
  });

  it("parses --targets, --dialect and the skip flags", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-cli-new-flags-"));
    const code = await run(
      [
        "new",
        "api",
        "--targets",
        "filament,express",
        "--dialect",
        "mysql",
        "--skip-scaffold",
        "--skip-build",
      ],
      fsIo(tmp),
    );
    expect(code).toBe(0);
    const config = JSON.parse(await readFile(join(tmp, "api/camis.config.json"), "utf8"));
    expect(config.targets.map((t: { target: string }) => t.target)).toEqual([
      "filament",
      "express",
    ]);
    expect(config.targets[1].dialect).toBe("mysql");
  });
});

describe("run — upgrade", () => {
  it("is listed in the usage", async () => {
    const io: Io = { ...realIo("/p"), readFile: () => Promise.resolve("") };
    await run(["help"], io);
    expect(lines.join("\n")).toContain("camis upgrade");
  });

  it("reads --config and refuses an app outside git", async () => {
    tmp = await mkdtemp(join(tmpdir(), "camis-upgrade-"));
    await writeFile(
      join(tmp, "app.config.json"),
      JSON.stringify({
        ir: "camis.json",
        targets: [{ target: "filament", out: "app", apiStyle: "strapi", storageLayout: "strapi" }],
      }),
    );
    const io: Io = {
      ...realIo(tmp),
      capture: () => Promise.resolve({ code: 128, stdout: "", stderr: "not a git repository" }),
    };
    const code = await run(["upgrade", "--config", join(tmp, "app.config.json"), "--dry"], io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("git");
  });
});

// A protected file replaces the generated one once written: what camis registers in it is
// registered elsewhere, and a copy of one nothing can stand in for stops the build (#156).
describe("run — a protected folder and what camis registers", () => {
  const MODULE = "src/api/camis-safeguards/index.ts";
  const project = async (
    protectedFile: string,
    target: Record<string, unknown> = {},
  ): Promise<{ code: number; out: string }> => {
    tmp = await mkdtemp(join(tmpdir(), "camis-registrations-"));
    const files: Record<string, unknown> = {
      "camis.json": {
        version: 1,
        contentTypes: [
          { name: "Note", kind: "collection", fields: [{ type: "text", name: "text" }] },
        ],
        components: [],
      },
      "roles.json": [{ name: "editor", grants: [{ contentType: "Note", actions: ["read"] }] }],
      "camis.config.json": {
        ir: "./camis.json",
        roles: "./roles.json",
        protected: "./protected",
        targets: [{ target: "strapi", out: "./out", ...target }],
      },
    };
    for (const [path, content] of Object.entries(files))
      await writeFile(join(tmp, path), JSON.stringify(content));
    await mkdir(dirname(join(tmp, "protected", protectedFile)), { recursive: true });
    await writeFile(join(tmp, "protected", protectedFile), "export default {};\n");
    const code = await run(["build", "--config", join(tmp, "camis.config.json")], realIo(tmp));
    return { code, out: join(tmp, "out") };
  };

  it("keeps what a protected src/index.ts drops", async () => {
    const { code, out } = await project("src/index.ts");
    expect(code).toBe(0);
    expect(await readFile(join(out, "src/index.ts"), "utf8")).toBe("export default {};\n");
    expect(await readFile(join(out, MODULE), "utf8")).toContain("keepBootstrap(");
  });

  it("leaves it to the copy once the project says so", async () => {
    const { code, out } = await project("src/index.ts", { keptRegistrations: ["src/index.ts"] });
    expect(code).toBe(0);
    await expect(readFile(join(out, MODULE), "utf8")).rejects.toThrow("ENOENT");
  });

  it("stops at a copy of an enforcing file, naming it, and writes nothing", async () => {
    const path = "src/permissions/roles.json";
    const { code, out } = await project(path);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(`protectedRegistration @ ${path} — the protected copy`);
    await expect(readFile(join(out, "package.json"), "utf8")).rejects.toThrow("ENOENT");
  });

  it("refuses the statement on another target", async () => {
    const { code } = await project("src/index.ts", {
      target: "filament",
      keptRegistrations: ["src/index.ts"],
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("keptRegistrations is the strapi target's");
  });
});
