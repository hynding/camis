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
  // allow. Strapi reads them from plugin::upload's security (mime-validation, @strapi/upload 5.48).
  it("sets the upload plugin's security from the CAMIS_UPLOAD_* variables the Filament target reads", async () => {
    const plugins = skeletonFiles("blog").find((f) => f.path === "config/plugins.ts")!;
    const dir = await mkdtemp(join(tmpdir(), "camis-plugins-"));
    try {
      await writeFile(join(dir, "plugins.mjs"), plugins.content);
      const config = (
        (await import(join(dir, "plugins.mjs"))) as {
          default: (helpers: { env: (name: string) => string | undefined }) => unknown;
        }
      ).default;
      const withEnv = (vars: Record<string, string>) => config({ env: (name) => vars[name] });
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
});
