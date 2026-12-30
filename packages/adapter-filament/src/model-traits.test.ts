import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";

// A project's own traits on a generated model (scopes, helpers, an initializer that merges casts):
// hand-written in protected/, named in the target's options, used by the model camis writes.
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      { name: "User", kind: "collection", builtin: "user", fields: [] },
      {
        name: "Test",
        kind: "collection",
        fields: [{ type: "string", name: "title", required: true }],
      },
    ],
    components: [],
  },
  roles: [],
};

const generate = (modelTraits: Record<string, readonly string[]>, apiStyle?: "strapi") =>
  filamentAdapter.generate(bundle, {
    projectName: "app",
    modelTraits,
    ...(apiStyle !== undefined ? { apiStyle } : {}),
  });

const model = (result: ReturnType<typeof generate>) =>
  result.files.find((f) => f.path === "app/Models/Test.php")!.content;

describe("a project's own traits on a generated model", () => {
  it("imports and uses each trait named for the content type, in the order given", () => {
    const result = generate({
      Test: ["App\\Models\\Concerns\\TestScopes", "App\\Support\\Visibility\\HasVisibility"],
    });
    const php = model(result);
    expect(php).toContain("use App\\Models\\Concerns\\TestScopes;");
    expect(php).toContain("use App\\Support\\Visibility\\HasVisibility;");
    expect(php.indexOf("    use TestScopes;")).toBeLessThan(php.indexOf("    use HasVisibility;"));
    expect(result.gaps.gaps).toEqual([]);
  });

  it("uses them after camis's own traits on the Strapi API style", () => {
    const php = model(generate({ Test: ["App\\Models\\Concerns\\TestScopes"] }, "strapi"));
    expect(php.indexOf("    use HasDocumentId;")).toBeLessThan(php.indexOf("    use TestScopes;"));
  });

  it("leaves a model without traits as before", () => {
    const before = model(generate({}));
    expect(model(generate({ Test: [] }))).toBe(before);
  });

  it("is an error for a content type the IR does not have", () => {
    const { gaps } = generate({ Quiz: ["App\\Models\\Concerns\\QuizScopes"] }).gaps;
    expect(gaps).toContainEqual(
      expect.objectContaining({
        feature: "modelTraits",
        severity: "error",
        location: { contentType: "Quiz" },
      }),
    );
  });

  it("is an error on the built-in user, whose model is the app's own", () => {
    const { gaps } = generate({ User: ["App\\Models\\Concerns\\UserScopes"] }).gaps;
    expect(gaps).toContainEqual(
      expect.objectContaining({
        feature: "modelTraits",
        severity: "error",
        location: { contentType: "User" },
      }),
    );
  });

  it("is an error for a name that is no PHP class name, or one named twice", () => {
    for (const traits of [["TestScopes;system('x')"], ["\\App\\Lead"], ["App\\A", "App\\A"]]) {
      const { gaps } = generate({ Test: traits }).gaps;
      expect(gaps).toContainEqual(
        expect.objectContaining({ feature: "modelTraits", severity: "error" }),
      );
    }
  });

  it("is an error for a trait whose short name a camis trait or another of the model's has", () => {
    const { gaps } = generate({ Test: ["App\\Mine\\HasDocumentId"] }, "strapi").gaps;
    expect(gaps).toContainEqual(
      expect.objectContaining({ feature: "modelTraits", severity: "error" }),
    );
    const twice = generate({ Test: ["App\\A\\Scopes", "App\\B\\Scopes"] }).gaps.gaps;
    expect(twice).toContainEqual(
      expect.objectContaining({ feature: "modelTraits", severity: "error" }),
    );
  });
});

describe("the model a project's traits are used in", () => {
  it("is valid PHP", () => {
    try {
      execFileSync("php", ["--version"], { stdio: "ignore" });
    } catch {
      return;
    }
    const php = model(generate({ Test: ["App\\Models\\Concerns\\TestScopes"] }, "strapi"));
    const dir = mkdtempSync(join(tmpdir(), "camis-traits-"));
    try {
      writeFileSync(join(dir, "Test.php"), php);
      expect(execFileSync("php", ["-l", join(dir, "Test.php")]).toString()).toContain(
        "No syntax errors",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
