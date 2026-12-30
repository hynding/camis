import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import type { Io } from "./io";

/** A Filament panel written into an existing Laravel app at `out`, over the app's own models. */
export const embedConfig = z.object({
  /** The panel's id and the path it is served at: one path segment. */
  panel: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The app's middleware aliases each panel page passes once signed in, in order. */
  middleware: z.array(z.string().min(1)).default([]),
  /** The app's user attribute naming the role the user holds. */
  roleAttribute: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
});

export const targetConfig = z.object({
  target: z.enum(["express", "strapi", "filament"]),
  out: z.string().min(1),
  projectName: z.string().optional(),
  dialect: z.enum(["sqlite", "mysql", "pgsql"]).optional(),
  apiStyle: z.enum(["laravel", "strapi"]).optional(),
  storageLayout: z.enum(["laravel", "strapi"]).optional(),
  alwaysPopulateComponents: z.boolean().optional(),
  graphql: z.boolean().optional(),
  documentation: z.boolean().optional(),
  /**
   * This target's own protected folder, mirrored into its `out` in place of the project's: seams in
   * its language only, which another target's project never receives.
   */
  protected: z.string().min(1).optional(),
  /**
   * Strapi only: the protected files (by their path in the output) that do all the generated ones
   * they replace do, so camis neither registers it elsewhere nor refuses to build.
   */
  keptRegistrations: z.array(z.string().min(1)).optional(),
  embed: embedConfig.optional(),
  /** Filament only: the project's own traits each generated model uses, by content type. */
  modelTraits: z.record(z.string(), z.array(z.string().min(1))).optional(),
});
export type TargetConfig = z.infer<typeof targetConfig>;

export const projectConfig = z.object({
  ir: z.string().min(1),
  roles: z.string().min(1).optional(),
  /**
   * Directory mirrored into each target's `out` after generation (hand-written seams), unless the
   * target names its own `protected`.
   */
  protected: z.string().min(1).optional(),
  targets: z.array(targetConfig).min(1),
});
export type ProjectConfig = z.infer<typeof projectConfig>;

export type LoadResult = { ok: true; value: ProjectConfig } | { ok: false; error: string };

export const loadConfig = async (io: Io, configPath: string): Promise<LoadResult> => {
  const abs = isAbsolute(configPath) ? configPath : resolve(io.cwd, configPath);
  let raw: unknown;
  try {
    raw = JSON.parse(await io.readFile(abs));
  } catch (e) {
    return { ok: false, error: `cannot read config ${configPath}: ${(e as Error).message}` };
  }
  const parsed = projectConfig.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    };
  }
  for (const [i, t] of parsed.data.targets.entries()) {
    if (t.embed !== undefined && t.target !== "filament") {
      return { ok: false, error: `targets.${i}: embed is a Filament target's only` };
    }
    if (t.storageLayout === "strapi" && t.apiStyle !== "strapi") {
      return {
        ok: false,
        error: `targets.${i}: storageLayout "strapi" requires apiStyle "strapi"`,
      };
    }
    if (t.modelTraits !== undefined && t.target !== "filament") {
      return {
        ok: false,
        error: `targets.${i}: modelTraits is the filament target's, not ${t.target}'s`,
      };
    }
    if (t.modelTraits !== undefined && t.embed !== undefined) {
      return {
        ok: false,
        error: `targets.${i}: modelTraits needs camis's own models, which embed does not write`,
      };
    }
    if (t.keptRegistrations !== undefined && t.target !== "strapi") {
      return {
        ok: false,
        error: `targets.${i}: keptRegistrations is the strapi target's, not ${t.target}'s`,
      };
    }
  }

  const base = dirname(abs);
  const value: ProjectConfig = {
    ir: resolve(base, parsed.data.ir),
    ...(parsed.data.roles !== undefined ? { roles: resolve(base, parsed.data.roles) } : {}),
    ...(parsed.data.protected !== undefined
      ? { protected: resolve(base, parsed.data.protected) }
      : {}),
    targets: parsed.data.targets.map((t) => ({
      ...t,
      out: resolve(base, t.out),
      ...(t.protected !== undefined ? { protected: resolve(base, t.protected) } : {}),
    })),
  };
  return { ok: true, value };
};
