import { describe, expect, it, vi } from "vitest";
import type { GenerationResult } from "@camis/adapter-kernel";
import { NOTHING_MIRRORED } from "../io";
import type { MockedFunction } from "vitest";
import { generateCommand, printGaps } from "./generate";
import type { Io } from "../io";

const config = JSON.stringify({
  ir: "./camis.json",
  targets: [{ target: "express", out: "./out/api" }],
});
const ir = JSON.stringify({
  version: 1,
  contentTypes: [
    {
      name: "Article",
      kind: "collection",
      fields: [
        { type: "string", name: "title", required: true },
        { type: "dynamicZone", name: "body", components: ["Seo"] },
      ],
    },
  ],
  components: [{ name: "Seo", fields: [{ type: "string", name: "metaTitle" }] }],
});

const io = (lines: string[], materializeSpy = vi.fn(() => Promise.resolve())): Io => ({
  readFile: (p) => Promise.resolve(p.endsWith("camis.config.json") ? config : ir),
  writeFile: () => Promise.resolve(),
  materialize: materializeSpy,
  makeDir: () => Promise.resolve(),
  list: () => Promise.resolve([]),
  remove: () => Promise.resolve(),
  mirror: () => Promise.resolve(NOTHING_MIRRORED),
  exec: () => Promise.resolve(0),
  out: (l) => lines.push(l),
  cwd: "/p",
});

describe("generateCommand", () => {
  it("dry-run prints a file count + gap and writes nothing", async () => {
    const lines: string[] = [];
    const spy = vi.fn(() => Promise.resolve());
    const code = await generateCommand("camis.config.json", io(lines, spy), { write: false });
    expect(code).toBe(0);
    expect(lines.join("\n")).toMatch(/express: \d+ files/);
    expect(lines.join("\n")).toContain("⚠");
    expect(spy).not.toHaveBeenCalled();
  });
  it("build materializes each target", async () => {
    const lines: string[] = [];
    const spy = vi.fn(() => Promise.resolve()) as MockedFunction<
      (r: GenerationResult, d: string) => Promise<void>
    >;
    const code = await generateCommand("camis.config.json", io(lines, spy), { write: true });
    expect(code).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toBe("/p/out/api");
  });
});

describe("printGaps", () => {
  it("returns true when any gap is severity error, false for downgrades only", () => {
    const lines: string[] = [];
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
    expect(
      printGaps(io, [{ feature: "x", location: {}, severity: "downgrade", message: "m" }]),
    ).toBe(false);
    expect(
      printGaps(io, [
        { feature: "y", location: { contentType: "A" }, severity: "error", message: "boom" },
      ]),
    ).toBe(true);
    expect(lines.join("\n")).toContain("boom");
  });
});

describe("generateCommand — roles", () => {
  const irWithOwner = JSON.stringify({
    version: 1,
    contentTypes: [
      {
        name: "Note",
        kind: "collection",
        fields: [{ type: "text", name: "text" }],
      },
    ],
    components: [],
  });
  const configWithRoles = JSON.stringify({
    ir: "./camis.json",
    roles: "./camis.roles.json",
    targets: [{ target: "filament", out: "./out/admin" }],
  });
  const rolesJson = JSON.stringify([
    { name: "admin", grants: [{ contentType: "Note", actions: ["read", "create"] }] },
  ]);

  const rolesIo = (lines: string[], roles: string): Io => ({
    readFile: (p) =>
      Promise.resolve(
        p.endsWith("camis.config.json")
          ? configWithRoles
          : p.endsWith("camis.roles.json")
            ? roles
            : irWithOwner,
      ),
    writeFile: () => Promise.resolve(),
    materialize: () => Promise.resolve(),
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    exec: () => Promise.resolve(0),
    out: (l) => lines.push(l),
    cwd: "/p",
  });

  it("emits permission files when a roles file is configured", async () => {
    const lines: string[] = [];
    const seen: GenerationResult[] = [];
    const io: Io = {
      ...rolesIo(lines, rolesJson),
      materialize: (result) => {
        seen.push(result);
        return Promise.resolve();
      },
    };
    const code = await generateCommand("camis.config.json", io, { write: true });
    expect(code).toBe(0);
    const paths = seen[0]!.files.map((f) => f.path);
    expect(paths).toContain("database/seeders/RolePermissionSeeder.php");
    expect(paths).toContain("app/Policies/NotePolicy.php");
  });

  it("exits 1 when a grant references an unknown content type", async () => {
    const lines: string[] = [];
    const badRoles = JSON.stringify([
      { name: "admin", grants: [{ contentType: "Missing", actions: ["read"] }] },
    ]);
    const code = await generateCommand("camis.config.json", rolesIo(lines, badRoles), {
      write: false,
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("unknown_grant_content_type");
  });

  it("exits 1 on a malformed roles file", async () => {
    const lines: string[] = [];
    const code = await generateCommand("camis.config.json", rolesIo(lines, '{"not":"an array"}'), {
      write: false,
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("roles");
  });

  // "expected a Role[]" left the author hunting for the mistake by hand; the zod issue names it.
  it("reports the zod issue path for a bad value inside a grant", async () => {
    const lines: string[] = [];
    const badActions = JSON.stringify({
      roles: [{ name: "admin", grants: [{ contentType: "Note", actions: ["fly"] }] }],
    });
    const code = await generateCommand("camis.config.json", rolesIo(lines, badActions), {
      write: false,
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("✗ roles: roles.0.grants.0.actions.0");
  });
});

const rolesObj = JSON.stringify({
  defaultRole: "authenticated",
  roles: [{ name: "authenticated", grants: [{ contentType: "Article", actions: ["read"] }] }],
});
const filamentConfig = JSON.stringify({
  ir: "./camis.json",
  roles: "./roles.json",
  protected: "./overlay",
  targets: [{ target: "filament", out: "./laravel", apiStyle: "strapi" }],
});
const plainIr = JSON.stringify({
  version: 1,
  contentTypes: [
    { name: "Article", kind: "collection", fields: [{ type: "string", name: "title" }] },
  ],
  components: [],
});

describe("generateCommand strapi style", () => {
  const files: Record<string, string> = {
    "/p/camis.config.json": filamentConfig,
    "/p/camis.json": plainIr,
    "/p/roles.json": rolesObj,
  };
  const mk = (
    lines: string[],
    materializeSpy = vi.fn(() => Promise.resolve()),
    mirrorSpy: Io["mirror"] = () => Promise.resolve(NOTHING_MIRRORED),
  ): Io => ({
    readFile: (p) =>
      p in files ? Promise.resolve(files[p]!) : Promise.reject(new Error(`ENOENT ${p}`)),
    writeFile: () => Promise.resolve(),
    materialize: materializeSpy,
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    mirror: mirrorSpy,
    exec: () => Promise.resolve(0),
    out: (l) => lines.push(l),
    cwd: "/p",
  });
  it("accepts the roles-file object form and emits the Strapi-style auth controller", async () => {
    const lines: string[] = [];
    const spy = vi.fn(() => Promise.resolve()) as MockedFunction<
      (r: GenerationResult, d: string) => Promise<void>
    >;
    const code = await generateCommand("camis.config.json", mk(lines, spy), { write: true });
    expect(code).toBe(0);
    const paths = spy.mock.calls[0]![0].files.map((f) => f.path);
    expect(paths).toContain("app/Http/Controllers/Api/AuthController.php");
  });
  it("mirrors the protected directory into out after materializing, telling it what the generator wrote", async () => {
    const lines: string[] = [];
    const materialized = vi.fn(() => Promise.resolve());
    const mirror = vi.fn<Io["mirror"]>(() => Promise.resolve(NOTHING_MIRRORED));
    await generateCommand("camis.config.json", mk(lines, materialized, mirror), { write: true });
    expect(mirror).toHaveBeenCalledWith("/p/overlay", "/p/laravel", expect.any(Array));
    const generated = mirror.mock.calls[0]![2];
    expect(generated.map((e) => e.path)).toContain("app/Http/Controllers/Api/AuthController.php");
    expect(materialized.mock.invocationCallOrder[0]!).toBeLessThan(
      mirror.mock.invocationCallOrder[0]!,
    );
  });
  // #100: a target's own protected folder replaces the project's for that target alone, so a seam
  // in one target's language never lands in another's project.
  it("mirrors a target's own protected folder in place of the project's", async () => {
    const own = JSON.stringify({
      ir: "./camis.json",
      roles: "./roles.json",
      protected: "./overlay",
      targets: [
        { target: "filament", out: "./laravel", apiStyle: "strapi", protected: "./php-seams" },
        { target: "express", out: "./express" },
      ],
    });
    files["/p/own.config.json"] = own;
    const lines: string[] = [];
    const mirror = vi.fn<Io["mirror"]>(() => Promise.resolve(NOTHING_MIRRORED));
    await generateCommand(
      "own.config.json",
      mk(
        lines,
        vi.fn(() => Promise.resolve()),
        mirror,
      ),
      {
        write: true,
      },
    );
    expect(mirror.mock.calls.map(([from, to]) => [from, to])).toEqual([
      ["/p/php-seams", "/p/laravel"],
      ["/p/overlay", "/p/express"],
    ]);
    expect(lines).toContain("✓ filament: mirrored /p/php-seams → /p/laravel (0 files)");
  });
  // #147: a file removed from the protected folder stayed; #131: a protected file replacing a
  // generated one won silently.
  it("says which files the mirror removed or kept, and warns of each protected file replacing a generated one", async () => {
    const lines: string[] = [];
    const mirror = vi.fn(() =>
      Promise.resolve({
        copied: ["app/Providers/AppServiceProvider.php", "public/.htaccess"],
        removed: ["app/Summary/SummaryNoStore.php"],
        keptChanged: ["app/Old.php"],
        replacedGenerated: ["public/.htaccess"],
        skippedLinks: ["app/Linked.php"],
        refusedRecorded: ["../outside.txt"],
      }),
    );
    await generateCommand("camis.config.json", mk(lines, undefined, mirror), { write: true });
    const said = lines.join("\n");
    expect(said).toContain("✓ filament: mirrored /p/overlay → /p/laravel (2 files)");
    expect(said).toContain(
      "✓ filament: removed app/Summary/SummaryNoStore.php, mirrored before and no longer in /p/overlay",
    );
    expect(said).toContain(
      "⚠ filament: kept app/Old.php, mirrored before and no longer in /p/overlay, since it changed in /p/laravel; delete it by hand if it is not needed",
    );
    expect(said).toContain(
      "⚠ filament: /p/overlay/public/.htaccess replaces the file camis generates at public/.htaccess; compare the two after each camis upgrade",
    );
    expect(said).toContain(
      "⚠ filament: /p/overlay/app/Linked.php is a link, not copied: protect the file itself",
    );
    expect(said).toContain(
      "⚠ filament: /p/laravel/.camis/protected.json names ../outside.txt, which no mirror writes (outside the output, not a plain path, or through a link): not deleted",
    );
  });
  it("prints each notice a target gives, which is no gap, as a warning", async () => {
    const { printNotices } = await import("./generate");
    const said: string[] = [];
    printNotices({ ...mk([]), out: (line: string) => said.push(line) }, "strapi", [
      "fix rows first",
    ]);
    expect(said).toEqual(["⚠ strapi: fix rows first"]);
  });

  it("passes alwaysPopulateComponents through to the Filament target", async () => {
    const spy = vi.fn(() => Promise.resolve()) as MockedFunction<
      (r: GenerationResult, d: string) => Promise<void>
    >;
    const config = JSON.parse(filamentConfig) as { targets: Record<string, unknown>[] };
    config.targets[0]!.alwaysPopulateComponents = true;
    files["/p/camis.config.json"] = JSON.stringify(config);
    try {
      await generateCommand("camis.config.json", mk([], spy), { write: true });
    } finally {
      files["/p/camis.config.json"] = filamentConfig;
    }
    const camis = spy.mock.calls[0]![0].files.find((f) => f.path === "config/camis.php")!;
    expect(camis.content).toContain("env('CAMIS_REST_ALWAYS_POPULATE_COMPONENTS', true)");
  });
  it("passes modelTraits through to the Filament target", async () => {
    const spy = vi.fn(() => Promise.resolve()) as MockedFunction<
      (r: GenerationResult, d: string) => Promise<void>
    >;
    const config = JSON.parse(filamentConfig) as { targets: Record<string, unknown>[] };
    config.targets[0]!.modelTraits = { Article: ["App\\Models\\Concerns\\ArticleScopes"] };
    files["/p/camis.config.json"] = JSON.stringify(config);
    try {
      await generateCommand("camis.config.json", mk([], spy), { write: true });
    } finally {
      files["/p/camis.config.json"] = filamentConfig;
    }
    const article = spy.mock.calls[0]![0].files.find((f) => f.path === "app/Models/Article.php")!;
    expect(article.content).toContain("    use ArticleScopes;");
  });
  it("passes documentation through to the Filament target", async () => {
    const spy = vi.fn(() => Promise.resolve()) as MockedFunction<
      (r: GenerationResult, d: string) => Promise<void>
    >;
    const config = JSON.parse(filamentConfig) as { targets: Record<string, unknown>[] };
    config.targets[0]!.documentation = true;
    files["/p/camis.config.json"] = JSON.stringify(config);
    try {
      await generateCommand("camis.config.json", mk([], spy), { write: true });
    } finally {
      files["/p/camis.config.json"] = filamentConfig;
    }
    const paths = spy.mock.calls[0]![0].files.map((f) => f.path);
    expect(paths).toContain("public/documentation/openapi.json");
  });
  it("does not copy on dry-run", async () => {
    const mirror = vi.fn(() => Promise.resolve(NOTHING_MIRRORED));
    await generateCommand("camis.config.json", mk([], undefined, mirror), { write: false });
    expect(mirror).not.toHaveBeenCalled();
  });
});

// Laravel's make:provider and Filament's make:filament-panel rewrite bootstrap/providers.php from
// its evaluated array, which drops the scaffold's guarded entry while the class does not exist yet.
describe("generateCommand on a Filament app whose bootstrap/providers.php lost camis's auth provider", () => {
  const filamentConfig = JSON.stringify({
    ir: "./camis.json",
    targets: [{ target: "filament", out: "./out/admin" }],
  });
  const ENTRY =
    "    ...(class_exists(\\App\\Providers\\CamisAuthServiceProvider::class) ? [\\App\\Providers\\CamisAuthServiceProvider::class] : []),";
  const filamentIo = (lines: string[], providers: string | undefined): Io => ({
    readFile: (p) => {
      if (p.endsWith("camis.config.json")) return Promise.resolve(filamentConfig);
      if (p.endsWith("bootstrap/providers.php")) {
        return providers === undefined
          ? Promise.reject(new Error("ENOENT"))
          : Promise.resolve(providers);
      }
      return Promise.resolve(ir);
    },
    writeFile: () => Promise.resolve(),
    materialize: () => Promise.resolve(),
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    exec: () => Promise.resolve(0),
    out: (l) => lines.push(l),
    cwd: "/p",
  });
  const rewritten =
    "<?php\n\nreturn [\n    App\\Providers\\AppServiceProvider::class,\n    App\\Providers\\Filament\\AdminPanelProvider::class,\n];\n";

  it("warns with the exact line to add, and still builds", async () => {
    const lines: string[] = [];
    expect(
      await generateCommand("camis.config.json", filamentIo(lines, rewritten), { write: true }),
    ).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain(
      "⚠ filament: /p/out/admin/bootstrap/providers.php does not list CamisAuthServiceProvider",
    );
    expect(output).toContain("hooks on the built-in User do not run");
    expect(output).toContain("ends no session");
    expect(output).toContain(ENTRY);
  });
  it("is quiet when the file lists the provider, guarded or not", async () => {
    for (const listed of [
      rewritten.replace("];", `${ENTRY.trimStart()}\n];`),
      rewritten.replace("];", "    App\\Providers\\CamisAuthServiceProvider::class,\n];"),
    ]) {
      const lines: string[] = [];
      await generateCommand("camis.config.json", filamentIo(lines, listed), { write: true });
      expect(lines.join("\n")).not.toContain("CamisAuthServiceProvider");
    }
  });
  it("is quiet before the app is scaffolded, which registers the provider", async () => {
    const lines: string[] = [];
    await generateCommand("camis.config.json", filamentIo(lines, undefined), { write: true });
    expect(lines.join("\n")).not.toContain("CamisAuthServiceProvider");
  });
});

// Laravel keeps the table of accounts' waiting changes once a build no longer has the flow, and
// that build's own DEPLOY.md cannot name what the project no longer asks for (#162).
describe("generateCommand on a Filament app that no longer asks for changes of address", () => {
  const appConfig = JSON.stringify({
    ir: "./camis.json",
    roles: "./roles.json",
    targets: [{ target: "filament", out: "./out/admin", apiStyle: "strapi" }],
  });
  const documentWith = (accounts: object): string =>
    JSON.stringify({
      version: 1,
      contentTypes: [{ name: "User", kind: "collection", builtin: "user", fields: [] }],
      components: [],
      accounts,
    });
  const manifestOf = (...paths: string[]): string =>
    JSON.stringify({ files: paths.map((path) => ({ path, mode: "overwrite" })) });
  const FLOW = "app/Support/CamisEmailChanges.php";
  const outputOf = async (
    manifest: string | undefined,
    accounts: object = {},
    write = true,
  ): Promise<string> => {
    const lines: string[] = [];
    let written = false;
    const code = await generateCommand(
      "camis.config.json",
      {
        ...io(
          lines,
          vi.fn(async () => void (written = true)),
        ),
        readFile: async (path) => {
          if (path.endsWith("camis.config.json")) return appConfig;
          if (path.endsWith("roles.json")) return JSON.stringify([{ name: "member", grants: [] }]);
          if (path.endsWith("camis.json")) return documentWith(accounts);
          // The build before this one, until this one's takes its place.
          if (path === "/p/out/admin/.camis/manifest.json" && manifest !== undefined)
            return written ? manifestOf() : manifest;
          throw new Error("ENOENT");
        },
      },
      { write },
    );
    expect(code).toBe(0);
    return lines.join("\n");
  };

  it("says what is left in the database, and how to drop it", async () => {
    const output = await outputOf(manifestOf("composer.json", FLOW));
    expect(output).toContain("⚠ filament: this build no longer changes accounts' addresses");
    expect(output).toContain("DROP TABLE email_changes;");
    expect(output).toContain(
      "DELETE FROM migrations WHERE migration LIKE '%_email_changes_table';",
    );
  });

  it("says nothing where there was none, where it stays, or where nothing is written", async () => {
    for (const output of [
      await outputOf(undefined),
      await outputOf("no manifest"),
      await outputOf(manifestOf("composer.json")),
      await outputOf(manifestOf(FLOW), { emailChange: {} }),
      await outputOf(manifestOf(FLOW), {}, false),
    ])
      expect(output).not.toContain("email_changes");
  });
});

describe("generateCommand — names a target reserves", () => {
  const reservedIr = JSON.stringify({
    version: 1,
    contentTypes: [
      {
        name: "Note",
        kind: "collection",
        fields: [
          { type: "string", name: "title" },
          { type: "dateTime", name: "publishedAt" },
          { type: "dateTime", name: "updatedAt" },
        ],
      },
    ],
    components: [],
  });
  const mk = (
    target: string,
    lines: string[],
    materialize = vi.fn(() => Promise.resolve()),
  ): Io => ({
    readFile: (p) =>
      Promise.resolve(
        p.endsWith("camis.config.json")
          ? JSON.stringify({ ir: "./camis.json", targets: [{ target, out: "./out/x" }] })
          : reservedIr,
      ),
    writeFile: () => Promise.resolve(),
    materialize,
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    exec: () => Promise.resolve(0),
    out: (l) => lines.push(l),
    cwd: "/p",
  });

  it("fails before writing, with a located message for each", async () => {
    const lines: string[] = [];
    const spy = vi.fn(() => Promise.resolve());
    const code = await generateCommand("camis.config.json", mk("strapi", lines, spy), {
      write: true,
    });
    expect(code).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    const out = lines.join("\n");
    expect(out).toContain(
      `reservedFieldName @ Note.publishedAt — field "publishedAt" collides with Strapi's own "publishedAt"; rename it`,
    );
    expect(out).toContain(`reservedFieldName @ Note.updatedAt`);
    expect(out).toContain("✗ strapi: aborted");
  });

  it("fails on the Express target only for the names its tables keep", async () => {
    const lines: string[] = [];
    const code = await generateCommand("camis.config.json", mk("express", lines), {
      write: false,
    });
    expect(code).toBe(1);
    const out = lines.join("\n");
    expect(out).toContain(`reservedFieldName @ Note.updatedAt`);
    expect(out).not.toContain(`reservedFieldName @ Note.publishedAt`);
  });
});
