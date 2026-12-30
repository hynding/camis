import { describe, expect, it } from "vitest";
import { NOTHING_MIRRORED } from "./io";
import { loadConfig } from "./config";
import type { Io } from "./io";

const fakeIo = (files: Record<string, string>): Io => ({
  readFile: (p) =>
    p in files ? Promise.resolve(files[p]!) : Promise.reject(new Error(`ENOENT ${p}`)),
  writeFile: () => Promise.resolve(),
  materialize: () => Promise.resolve(),
  makeDir: () => Promise.resolve(),
  list: () => Promise.resolve([]),
  remove: () => Promise.resolve(),
  mirror: () => Promise.resolve(NOTHING_MIRRORED),
  exec: () => Promise.resolve(0),
  out: () => {},
  cwd: "/proj",
});

describe("loadConfig", () => {
  it("parses a valid config and resolves ir + out relative to the config dir", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "express", out: "./generated/api" }],
      }),
    });
    const cfg = await loadConfig(io, "camis.config.json");
    expect(cfg.ok).toBe(true);
    if (cfg.ok) {
      expect(cfg.value.ir).toBe("/proj/camis.json");
      expect(cfg.value.targets[0]!.out).toBe("/proj/generated/api");
      expect(cfg.value.targets[0]!.target).toBe("express");
    }
  });
  it("rejects an unknown target and a missing out", async () => {
    const io = fakeIo({
      "/proj/c.json": JSON.stringify({
        ir: "./x.json",
        targets: [{ target: "django", out: "./o" }],
      }),
    });
    expect((await loadConfig(io, "c.json")).ok).toBe(false);
    const io2 = fakeIo({
      "/proj/c.json": JSON.stringify({ ir: "./x.json", targets: [{ target: "strapi" }] }),
    });
    expect((await loadConfig(io2, "c.json")).ok).toBe(false);
  });
});

describe("loadConfig — roles", () => {
  it("resolves an optional roles path relative to the config dir", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        roles: "./camis.roles.json",
        targets: [{ target: "filament", out: "./generated/admin" }],
      }),
    });
    const cfg = await loadConfig(io, "camis.config.json");
    expect(cfg.ok).toBe(true);
    if (cfg.ok) expect(cfg.value.roles).toBe("/proj/camis.roles.json");
  });

  it("leaves roles undefined when the key is absent", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./generated/admin" }],
      }),
    });
    const cfg = await loadConfig(io, "camis.config.json");
    expect(cfg.ok).toBe(true);
    if (cfg.ok) expect(cfg.value.roles).toBeUndefined();
  });
});

describe("loadConfig — apiStyle + protected", () => {
  it("accepts apiStyle on a target and resolves protected relative to the config", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        protected: "./overlay",
        targets: [{ target: "filament", out: "./laravel", apiStyle: "strapi" }],
      }),
    });
    const r = await loadConfig(io, "camis.config.json");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.protected).toBe("/proj/overlay");
    expect(r.value.targets[0]?.apiStyle).toBe("strapi");
  });
  // #100: one protected folder went into every target, PHP seams into the Strapi project.
  it("resolves a target's own protected folder relative to the config", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        protected: "./protected/shared",
        targets: [
          { target: "strapi", out: "./strapi", protected: "./protected/strapi" },
          { target: "filament", out: "./laravel" },
        ],
      }),
    });
    const r = await loadConfig(io, "camis.config.json");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.targets[0]?.protected).toBe("/proj/protected/strapi");
    expect(r.value.targets[1]?.protected).toBeUndefined();
  });
  it("rejects an unknown apiStyle", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./laravel", apiStyle: "graphql" }],
      }),
    });
    expect((await loadConfig(io, "camis.config.json")).ok).toBe(false);
  });
});

describe("loadConfig — alwaysPopulateComponents", () => {
  it("accepts a boolean and rejects anything else", async () => {
    const config = (value: unknown) =>
      fakeIo({
        "/proj/camis.config.json": JSON.stringify({
          ir: "./camis.json",
          targets: [
            {
              target: "filament",
              out: "./laravel",
              apiStyle: "strapi",
              alwaysPopulateComponents: value,
            },
          ],
        }),
      });
    const r = await loadConfig(config(true), "camis.config.json");
    expect(r.ok && r.value.targets[0]?.alwaysPopulateComponents).toBe(true);
    expect((await loadConfig(config("yes"), "camis.config.json")).ok).toBe(false);
  });
});

describe("loadConfig — storageLayout", () => {
  it('accepts storageLayout "strapi" alongside apiStyle "strapi"', async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [
          { target: "filament", out: "./laravel", apiStyle: "strapi", storageLayout: "strapi" },
        ],
      }),
    });
    const r = await loadConfig(io, "camis.config.json");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.targets[0]?.storageLayout).toBe("strapi");
  });

  it('accepts storageLayout "laravel" with any apiStyle', async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./laravel", storageLayout: "laravel" }],
      }),
    });
    expect((await loadConfig(io, "camis.config.json")).ok).toBe(true);
  });

  it("leaves storageLayout undefined when omitted", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./laravel" }],
      }),
    });
    const r = await loadConfig(io, "camis.config.json");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.targets[0]?.storageLayout).toBeUndefined();
  });

  it("rejects an unknown storageLayout value", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./laravel", storageLayout: "mysql" }],
      }),
    });
    expect((await loadConfig(io, "camis.config.json")).ok).toBe(false);
  });

  it('rejects storageLayout "strapi" without apiStyle "strapi", naming the target index', async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target: "filament", out: "./laravel", storageLayout: "strapi" }],
      }),
    });
    const r = await loadConfig(io, "camis.config.json");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBe('targets.0: storageLayout "strapi" requires apiStyle "strapi"');
  });

  it('rejects storageLayout "strapi" when apiStyle is "laravel"', async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [
          { target: "filament", out: "./laravel", apiStyle: "laravel", storageLayout: "strapi" },
        ],
      }),
    });
    expect((await loadConfig(io, "camis.config.json")).ok).toBe(false);
  });
});

describe("loadConfig — embed", () => {
  const load = (target: Record<string, unknown>) =>
    loadConfig(
      fakeIo({ "/proj/c.json": JSON.stringify({ ir: "./x.json", targets: [target] }) }),
      "c.json",
    );
  const embed = { panel: "panel", middleware: ["verified", "admin"], roleAttribute: "role" };

  it("takes an embedded panel on the Filament target", async () => {
    const cfg = await load({ target: "filament", out: "../api", embed });
    expect(cfg.ok).toBe(true);
    if (cfg.ok) expect(cfg.value.targets[0]!.embed).toEqual(embed);
  });

  it("defaults the panel's extra middleware to none", async () => {
    const cfg = await load({
      target: "filament",
      out: "../api",
      embed: { panel: "admin", roleAttribute: "role" },
    });
    expect(cfg.ok && cfg.value.targets[0]!.embed?.middleware).toEqual([]);
  });

  it("refuses it on another target, a panel id that is no path segment, or a role attribute that is no identifier", async () => {
    expect((await load({ target: "express", out: "./o", embed })).ok).toBe(false);
    expect(
      (await load({ target: "filament", out: "./o", embed: { ...embed, panel: "a/b" } })).ok,
    ).toBe(false);
    expect(
      (await load({ target: "filament", out: "./o", embed: { ...embed, roleAttribute: "role()" } }))
        .ok,
    ).toBe(false);
  });
});

describe("loadConfig — modelTraits", () => {
  const config = (target: string, value: unknown) =>
    fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [{ target, out: "./out", modelTraits: value }],
      }),
    });

  it("takes, on a filament target, the traits each content type's model uses", async () => {
    const traits = { Test: ["App\\Models\\Concerns\\TestScopes"] };
    const r = await loadConfig(config("filament", traits), "camis.config.json");
    expect(r.ok && r.value.targets[0]?.modelTraits).toEqual(traits);
    expect((await loadConfig(config("filament", { Test: "x" }), "camis.config.json")).ok).toBe(
      false,
    );
  });

  it("refuses it beside embed, which writes no models", async () => {
    const io = fakeIo({
      "/proj/camis.config.json": JSON.stringify({
        ir: "./camis.json",
        targets: [
          {
            target: "filament",
            out: "../api",
            embed: { panel: "panel", roleAttribute: "role" },
            modelTraits: { Test: ["App\\X"] },
          },
        ],
      }),
    });
    expect(await loadConfig(io, "camis.config.json")).toEqual({
      ok: false,
      error: "targets.0: modelTraits needs camis's own models, which embed does not write",
    });
  });

  it("refuses it on another target", async () => {
    const r = await loadConfig(config("strapi", { Test: ["App\\X"] }), "camis.config.json");
    expect(r).toEqual({
      ok: false,
      error: "targets.0: modelTraits is the filament target's, not strapi's",
    });
  });
});
