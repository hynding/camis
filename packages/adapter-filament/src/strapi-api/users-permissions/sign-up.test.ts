import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import type { SignUp } from "@camis/ir-schema";
import { filamentAdapter } from "../../generate";

const screen: SignUp = {
  hook: "ScreenSignUp",
  fields: [
    { name: "role", type: "string" },
    { name: "birthMonth", type: "integer" },
  ],
  roles: ["teacher", "student"],
};

const bundle = (signUp?: SignUp): IrBundle => ({
  document: {
    version: 1,
    contentTypes: [{ name: "User", kind: "collection", builtin: "user", fields: [] }],
    components: [],
    ...(signUp !== undefined ? { accounts: { signUp } } : {}),
  },
  roles: [
    { name: "public", grants: [] },
    { name: "authenticated", grants: [] },
    { name: "teacher", grants: [] },
    { name: "student", grants: [] },
  ],
  defaultRole: "authenticated",
});

const generate = (
  signUp?: SignUp,
  storageLayout?: "strapi",
  apiStyle: "strapi" | "laravel" = "strapi",
) =>
  filamentAdapter.generate(bundle(signUp), {
    projectName: "app",
    apiStyle,
    ...(storageLayout !== undefined ? { storageLayout } : {}),
  });

const file = (result: ReturnType<typeof generate>, path: string) =>
  result.files.find((f) => f.path === path);

describe("a sign-up screen on the Strapi API style", () => {
  it("seeds the hook and writes its contract, naming the fields it reads and the roles it may give", () => {
    const result = generate(screen);
    const contract = file(result, "app/Hooks/Contracts/ScreenSignUpHook.php")!.content;
    expect(contract).toContain("interface ScreenSignUpHook");
    expect(contract).toContain("public function screen(CamisSignUpRequest $signUp): ?string;");
    expect(contract).toContain("role (string), birthMonth (int)");
    expect(contract).toContain("'teacher', 'student'");
    const stub = file(result, "app/Hooks/ScreenSignUp.php")!;
    expect(stub.mode).toBe("seed");
    expect(stub.content).toContain("final class ScreenSignUp implements ScreenSignUpHook");
    expect(result.gaps.gaps.filter((g) => g.feature === "signUp")).toEqual([]);
  });

  it("names the hook, its fields and roles in config/camis.php", () => {
    const config = file(generate(screen), "config/camis.php")!.content;
    expect(config).toContain("'hook' => \\App\\Hooks\\ScreenSignUp::class,");
    expect(config).toContain("'fields' => ['role' => 'string', 'birthMonth' => 'integer'],");
    expect(config).toContain("'roles' => ['teacher', 'student'],");
  });

  it("runs the screen on a password's sign-up and a provider's first, and serves the provider's finish", () => {
    const result = generate(screen);
    const auth = file(result, "app/Http/Controllers/Api/AuthController.php")!.content;
    expect(auth).toContain("CamisSignUp::screen('local'");
    expect(auth).toContain("$user->assignRole($given ?? $role);");
    const providers = file(result, "app/Support/StrapiProviders.php")!.content;
    expect(providers).toContain("throw CamisSignUp::required($provider);");
    const routes = file(result, "routes/api.php")!.content;
    expect(routes).toContain(
      "Route::post('/auth/{provider}/sign-up', [ConnectController::class, 'signUp'])",
    );
  });

  it("without a screen asks nothing, writes no hook, and keeps the support classes the routes call", () => {
    const result = generate();
    expect(file(result, "config/camis.php")!.content).not.toContain("'sign_up'");
    expect(result.files.some((f) => f.path.startsWith("app/Hooks/"))).toBe(false);
    expect(file(result, "app/Support/CamisSignUp.php")).toBeDefined();
  });

  it("is an error gap where the sign-up routes are not camis's", () => {
    for (const result of [generate(screen, "strapi"), generate(screen, undefined, "laravel")])
      expect(result.gaps.gaps).toContainEqual(
        expect.objectContaining({ feature: "signUp", severity: "error" }),
      );
  });

  it("writes valid PHP", () => {
    try {
      execFileSync("php", ["--version"], { stdio: "ignore" });
    } catch {
      return;
    }
    const result = generate(screen);
    const dir = mkdtempSync(join(tmpdir(), "camis-sign-up-"));
    try {
      for (const path of [
        "app/Hooks/Contracts/ScreenSignUpHook.php",
        "app/Hooks/ScreenSignUp.php",
        "app/Http/Controllers/Api/AuthController.php",
        "app/Http/Controllers/Api/ConnectController.php",
        "app/Support/StrapiProviders.php",
        "app/Support/CamisSignUp.php",
        "config/camis.php",
      ]) {
        const target = join(dir, path.replaceAll("/", "_"));
        writeFileSync(target, file(result, path)!.content);
        expect(execFileSync("php", ["-l", target]).toString()).toContain("No syntax errors");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
