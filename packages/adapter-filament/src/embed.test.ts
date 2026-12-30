import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { embedBundle, embedOptions } from "./__fixtures__/embed";

const generate = (bundle: IrBundle, options: Parameters<typeof filamentAdapter.generate>[1]) =>
  filamentAdapter.generate(bundle, options);

describe("filament embed mode", () => {
  const result = generate(embedBundle, embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)!.content;
  const errors = (r: ReturnType<typeof generate>) =>
    r.gaps.gaps.filter((g) => g.severity === "error").map((g) => g.feature);
  const features = (r: ReturnType<typeof generate>) => r.gaps.gaps.map((g) => g.feature);

  it("writes only the panel: resources, policies, their support, the provider", async () => {
    const listing = result.files
      .map((f) => `${f.mode ?? "overwrite"} ${f.path}`)
      .sort()
      .join("\n");
    await expect(listing).toMatchFileSnapshot("./__golden__/embed/file-listing.txt");
  });

  it("writes nothing the host app owns", () => {
    const owned =
      /^(app\/Models\/|database\/|routes\/|config\/|public\/|app\/Http\/|app\/Console\/|app\/Auth\/|DEPLOY\.md$|app\/Providers\/Camis)/;
    expect(result.files.filter((f) => owned.test(f.path)).map((f) => f.path)).toEqual([]);
  });

  it("panel provider golden", async () => {
    await expect(content("app/Providers/Filament/PanelPanelProvider.php")).toMatchFileSnapshot(
      "./__golden__/embed/PanelPanelProvider.php",
    );
  });

  it("sends nothing to a third party: no web font and no avatar service", async () => {
    const provider = content("app/Providers/Filament/PanelPanelProvider.php");
    expect(provider).toContain("->font('Inter', provider: LocalFontProvider::class)");
    expect(provider).toContain("->defaultAvatarProvider(PanelAvatars::class)");
    const avatars = content("app/Filament/CamisPanel/PanelAvatars.php");
    expect(avatars).toContain("data:image/svg+xml");
    // The SVG's namespace is its only address, which no browser fetches.
    expect(avatars.match(/https?:\/\/[^"' ]+/g)).toEqual(["http://www.w3.org/2000/svg"]);
  });

  it("panel role golden", async () => {
    await expect(content("app/Filament/CamisPanel/PanelRole.php")).toMatchFileSnapshot(
      "./__golden__/embed/PanelRole.php",
    );
  });

  it("panel access golden", async () => {
    await expect(content("app/Filament/CamisPanel/PanelAccess.php")).toMatchFileSnapshot(
      "./__golden__/embed/PanelAccess.php",
    );
  });

  it("policy golden: roles are read from the host's user, never from Spatie", async () => {
    const policy = content("app/Policies/TestPolicy.php");
    expect(policy).toContain("PanelRole::of($user)");
    expect(policy).not.toMatch(/->can\(|hasAnyRole|getRoleNames|AdminUser/);
    await expect(policy).toMatchFileSnapshot("./__golden__/embed/TestPolicy.php");
  });

  it("tells the host what to wire by hand", () => {
    const notices = (result.notices ?? []).join("\n");
    expect(notices).toContain("bootstrap/providers.php");
    expect(notices).toContain("FilamentUser");
    expect(notices).toContain("PanelAccess");
    expect(notices).toContain("filament:assets");
  });

  it("reports no gap for the supported subset", () => {
    expect(result.gaps.gaps).toEqual([]);
  });

  it("refuses the Strapi API style", () => {
    expect(errors(generate(embedBundle, { ...embedOptions, apiStyle: "strapi" }))).toContain(
      "embedApiStyle",
    );
  });

  it("refuses a project with no admin role: every signed-in user would reach the panel", () => {
    const bundle = { ...embedBundle, roles: embedBundle.roles.filter((r) => r.admin !== true) };
    expect(errors(generate(bundle, embedOptions))).toContain("embedAdminRole");
  });

  it("refuses fields whose runtime lives in files the host owns", () => {
    const bundle = structuredClone(embedBundle);
    bundle.document.components.push({
      name: "money",
      fields: [{ type: "decimal", name: "amount", precision: 10, scale: 2 }],
    } as never);
    bundle.document.contentTypes[1]!.fields.push(
      { type: "component", name: "price", component: "money" } as never,
      { type: "json", name: "meta" } as never,
    );
    const found = generate(bundle, embedOptions).gaps.gaps.filter(
      (g) => g.feature === "embedField",
    );
    expect(found.map((g) => [g.location.field, g.severity])).toEqual([
      ["price", "error"],
      ["meta", "error"],
    ]);
  });

  it("refuses onDelete, which the generated model would enforce", () => {
    const bundle = structuredClone(embedBundle);
    (bundle.document.contentTypes[1]!.fields[2] as { onDelete?: string }).onDelete = "cascade";
    expect(errors(generate(bundle, embedOptions))).toContain("embedOnDelete");
  });

  it("reports hooks, schedules and endpoints as not emitted", () => {
    const bundle = structuredClone(embedBundle);
    bundle.document.hooks = [
      {
        name: "stampTitle",
        trigger: "beforeCreate",
        contentType: "Test",
        input: [{ name: "title", type: "string" }],
        output: [],
      },
    ];
    bundle.document.schedules = [{ name: "nightly", cron: "0 3 * * *" }] as never;
    expect(features(generate(bundle, embedOptions))).toEqual(
      expect.arrayContaining(["embedHooks", "embedSchedules"]),
    );
  });

  it("leaves every table to the host: no gap over where an app of camis's own keeps a relation", () => {
    const bundle = structuredClone(embedBundle);
    const link = (name: string, relationKind: string, target: string) =>
      ({ type: "relation", name, relationKind, target }) as never;
    bundle.document.contentTypes[1]!.fields.push(
      link("graders", "manyToMany", "User"),
      link("readers", "manyToMany", "User"),
      link("seeAlso", "manyToMany", "Test"),
      link("see_also", "manyToMany", "Test"),
      link("watchers", "oneToMany", "User"),
    );
    const tables = ["relationKey", "relationTable", "sharedLinks"];
    const about = (r: ReturnType<typeof generate>) =>
      [...new Set(features(r).filter((f) => tables.includes(f)))].sort();
    expect(about(generate(bundle, { projectName: "classroom" }))).toEqual(tables);
    expect(about(generate(bundle, embedOptions))).toEqual([]);
  });

  it("regeneration is idempotent", () => {
    expect(generate(embedBundle, embedOptions)).toEqual(result);
  });
});
