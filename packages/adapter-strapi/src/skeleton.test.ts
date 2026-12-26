import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skeletonFiles } from "./skeleton";

describe("skeletonFiles", () => {
  it("emits the minimal bootable Strapi project files", () => {
    const paths = skeletonFiles("blog")
      .map((f) => f.path)
      .sort();
    expect(paths).toEqual([
      ".env",
      "config/admin.ts",
      "config/api.ts",
      "config/database.ts",
      "config/middlewares.ts",
      "config/plugins.ts",
      "config/server.ts",
      "package.json",
      "public/uploads/.gitkeep",
      "src/index.ts",
      "tsconfig.json",
    ]);
  });

  // Strapi's local upload provider refuses to register when public/uploads is missing, so a
  // generated project without this placeholder cannot boot at all.
  it("creates public/uploads so the local upload provider can register", () => {
    const keep = skeletonFiles("blog").find((f) => f.path === "public/uploads/.gitkeep")!;
    expect(keep).toBeDefined();
    expect(keep.mode).toBe("seed");
  });

  it("pins @strapi/strapi to an exact version and sets the project name", () => {
    const pkg = JSON.parse(skeletonFiles("blog").find((f) => f.path === "package.json")!.content);
    expect(pkg.name).toBe("blog");
    expect(pkg.dependencies["@strapi/strapi"]).toMatch(/^5\.\d+\.\d+$/);
  });

  // Without it Strapi warns at every boot, and shows no API token again once made.
  it("reads the key that encrypts API tokens from the environment, a development one seeded", () => {
    const content = (path: string) => skeletonFiles("blog").find((f) => f.path === path)!;
    expect(content("config/admin.ts").content).toContain(
      "  secrets: {\n    encryptionKey: env('ENCRYPTION_KEY'),\n  },\n",
    );
    expect(content(".env").content).toMatch(/^ENCRYPTION_KEY=.+$/m);
    expect(content(".env").mode).toBe("seed");
  });

  // #165: an update beside a deletion of its entry ended the server's process before 5.59.
  // scripts/write-race-smoke.ts sends them.
  it("pins a Strapi that survives an update beside a deletion", () => {
    const pkg = JSON.parse(skeletonFiles("blog").find((f) => f.path === "package.json")!.content);
    const minor = Number(pkg.dependencies["@strapi/strapi"].split(".")[1]);
    expect(minor).toBeGreaterThanOrEqual(59);
  });

  // Strapi's packages name these two as peers of any 5.x: left out, npm puts the newest release of
  // them beside the pinned one, and the admin panel is made of two.
  it("pins the packages Strapi's own only have as peers to the same release", () => {
    const { dependencies } = JSON.parse(
      skeletonFiles("blog").find((f) => f.path === "package.json")!.content,
    );
    for (const peer of ["@strapi/admin", "@strapi/data-transfer"])
      expect(dependencies[peer], peer).toBe(dependencies["@strapi/strapi"]);
  });

  it("runs on the Node.js releases that Strapi takes, compiled with their types", () => {
    const pkg = JSON.parse(skeletonFiles("blog").find((f) => f.path === "package.json")!.content);
    expect(pkg.engines.node).toBe(">=22.0.0 <=26.x.x");
    expect(pkg.devDependencies["@types/node"]).toBe("^22");
  });

  // Strapi writes types and the admin's client there, which the server's build is not to compile.
  it("leaves .strapi/ out of the build", () => {
    const tsconfig = skeletonFiles("blog").find((f) => f.path === "tsconfig.json")!;
    expect(JSON.parse(tsconfig.content).exclude).toContain(".strapi/");
  });

  it("depends on the color-picker plugin only when a field is a color", () => {
    const deps = (plugins: readonly string[] = []) =>
      JSON.parse(skeletonFiles("blog", { plugins }).find((f) => f.path === "package.json")!.content)
        .dependencies as Record<string, string>;
    expect(deps()["@strapi/plugin-color-picker"]).toBeUndefined();
    expect(deps(["color-picker"])["@strapi/plugin-color-picker"]).toBe(deps()["@strapi/strapi"]);
  });

  it("marks .env as seed mode with deterministic placeholder secrets", () => {
    const env = skeletonFiles("blog").find((f) => f.path === ".env")!;
    expect(env.mode).toBe("seed");
    expect(env.content).toContain("APP_KEYS=");
  });

  it("database.ts defaults to sqlite", () => {
    const db = skeletonFiles("blog").find((f) => f.path === "config/database.ts")!;
    expect(db.content).toContain("sqlite");
  });

  // path.join would splice an absolute DATABASE_FILENAME under the project root and open a
  // different, empty file — the exact failure mode of pointing Strapi at a database another app
  // already owns. path.resolve honors an absolute value and still resolves a relative one against
  // the project root.
  it("database.ts resolves DATABASE_FILENAME so an absolute path is honored", () => {
    const db = skeletonFiles("blog").find((f) => f.path === "config/database.ts")!;
    expect(db.content).toContain(
      "path.resolve(__dirname, '..', '..', env('DATABASE_FILENAME', '.tmp/data.db'))",
    );
    expect(db.content).not.toContain("path.join(");
  });

  // #100: the Strapi target set no upload security, so Strapi let any MIME type through while the
  // Filament target refused what CAMIS_UPLOAD_ALLOWED_TYPES and CAMIS_UPLOAD_DENIED_TYPES did not
  // allow. Strapi reads them from plugin::upload's security (mime-validation, @strapi/upload 5.67).
  it("sets the upload plugin's security from the CAMIS_UPLOAD_* variables the Filament target reads", async () => {
    const plugins = skeletonFiles("blog").find((f) => f.path === "config/plugins.ts")!;
    const dir = await mkdtemp(join(tmpdir(), "camis-plugins-"));
    try {
      await writeFile(join(dir, "plugins.mjs"), plugins.content);
      const config = (
        (await import(join(dir, "plugins.mjs"))) as {
          default: (helpers: { env: (name: string) => string | undefined }) => { upload: unknown };
        }
      ).default;
      const withEnv = (vars: Record<string, string>) => ({
        upload: config({ env: (name) => vars[name] }).upload,
      });
      expect(withEnv({})).toEqual({ upload: { config: { security: {} } } });
      expect(
        withEnv({
          CAMIS_UPLOAD_ALLOWED_TYPES: "image/*, application/pdf,,",
          CAMIS_UPLOAD_DENIED_TYPES: "image/svg+xml",
        }),
      ).toEqual({
        upload: {
          config: {
            security: {
              allowedTypes: ["image/*", "application/pdf"],
              deniedTypes: ["image/svg+xml"],
            },
          },
        },
      });
      // Set but empty allows no type at all, as Strapi's empty allowedTypes and the Filament target do.
      expect(withEnv({ CAMIS_UPLOAD_ALLOWED_TYPES: "" })).toEqual({
        upload: { config: { security: { allowedTypes: [] } } },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // #159: the Strapi target could not set users-permissions' jwtManagement or sessions, which the
  // Laravel app reads from CAMIS_* variables. Unset leaves each to Strapi's own default.
  it("sets users-permissions' sessions from the CAMIS_* variables the Laravel app reads", async () => {
    const plugins = skeletonFiles("blog").find((f) => f.path === "config/plugins.ts")!;
    const dir = await mkdtemp(join(tmpdir(), "camis-plugins-"));
    try {
      await writeFile(join(dir, "sessions.mjs"), plugins.content);
      const config = (
        (await import(join(dir, "sessions.mjs"))) as {
          default: (helpers: { env: (name: string) => string | undefined }) => {
            "users-permissions": { config: unknown };
          };
        }
      ).default;
      const withEnv = (vars: Record<string, string>) =>
        config({ env: (name) => vars[name] })["users-permissions"].config;
      expect(withEnv({})).toEqual({});
      // An empty variable, and a number that is none, are as unset.
      expect(withEnv({ CAMIS_JWT_MANAGEMENT: "", CAMIS_ACCESS_TOKEN_LIFESPAN: "soon" })).toEqual(
        {},
      );
      expect(
        withEnv({
          CAMIS_JWT_MANAGEMENT: "refresh",
          CAMIS_JWT_LIFESPAN: "3600",
          CAMIS_ACCESS_TOKEN_LIFESPAN: "300",
          CAMIS_MAX_REFRESH_TOKEN_LIFESPAN: "86400",
          CAMIS_IDLE_REFRESH_TOKEN_LIFESPAN: "7200",
          CAMIS_SESSIONS_HTTP_ONLY: "true",
          CAMIS_SESSIONS_COOKIE_NAME: "refresh",
          CAMIS_SESSIONS_COOKIE_SECURE: "false",
          CAMIS_SESSIONS_COOKIE_SAME_SITE: "none",
          CAMIS_SESSIONS_COOKIE_PATH: "/api/auth",
          CAMIS_SESSIONS_COOKIE_DOMAIN: "example.test",
        }),
      ).toEqual({
        jwtManagement: "refresh",
        jwt: { expiresIn: 3600 },
        sessions: {
          accessTokenLifespan: 300,
          maxRefreshTokenLifespan: 86400,
          idleRefreshTokenLifespan: 7200,
          httpOnly: true,
          cookie: {
            name: "refresh",
            secure: false,
            sameSite: "none",
            path: "/api/auth",
            domain: "example.test",
          },
        },
      });
      // 0 is no expiry on the Laravel app; jsonwebtoken has none for a number, so a century.
      expect(withEnv({ CAMIS_JWT_LIFESPAN: "0" })).toEqual({ jwt: { expiresIn: 3153600000 } });
      // Neither mode: Strapi would fall back to the legacy tokens without a word.
      expect(() => withEnv({ CAMIS_JWT_MANAGEMENT: "refersh" })).toThrow("CAMIS_JWT_MANAGEMENT");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // The Strapi API style reads its REST limits from CAMIS_REST_DEFAULT_LIMIT and
  // CAMIS_REST_MAX_LIMIT (25 and 100 unset); the Strapi target fixed them, so a project capping its
  // page size had to replace config/api.ts from protected/.
  it("reads the REST limits from the CAMIS_REST_* variables the Strapi API style reads", async () => {
    const api = skeletonFiles("blog").find((f) => f.path === "config/api.ts")!;
    const dir = await mkdtemp(join(tmpdir(), "camis-api-"));
    try {
      await writeFile(join(dir, "api.mjs"), api.content);
      type Env = ((name: string) => string | undefined) & {
        int: (name: string, fallback: number) => number;
      };
      const config = (
        (await import(join(dir, "api.mjs"))) as { default: (helpers: { env: Env }) => unknown }
      ).default;
      const withEnv = (vars: Record<string, string>) => {
        const env = ((name: string) => vars[name]) as Env;
        env.int = (name, fallback) =>
          vars[name] === undefined ? fallback : parseInt(vars[name], 10);
        return config({ env });
      };
      expect(withEnv({})).toEqual({ rest: { defaultLimit: 25, maxLimit: 100, withCount: true } });
      expect(withEnv({ CAMIS_REST_DEFAULT_LIMIT: "10", CAMIS_REST_MAX_LIMIT: "50" })).toEqual({
        rest: { defaultLimit: 10, maxLimit: 50, withCount: true },
      });
      // A default no page could use is Strapi's own; a largest of 0 or below caps nothing, as
      // earlier versions read it: Strapi 5's withMaxLimit caps nothing only at -1 (any other value
      // at or below 0 would be every page's limit), so it is written as -1. A default above the
      // largest is held to it.
      for (const set of ["0", "-1", "-5", "none"])
        expect(withEnv({ CAMIS_REST_DEFAULT_LIMIT: set, CAMIS_REST_MAX_LIMIT: set })).toEqual({
          rest: { defaultLimit: 25, maxLimit: set === "none" ? 100 : -1, withCount: true },
        });
      expect(withEnv({ CAMIS_REST_DEFAULT_LIMIT: "50", CAMIS_REST_MAX_LIMIT: "10" })).toEqual({
        rest: { defaultLimit: 10, maxLimit: 10, withCount: true },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
