import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "../../generate";
import { authorRoleBundle } from "../__fixtures__/author-role";

// IR endpoints: Strapi's custom routes, each answered by a hand-written handler.
const generate = (apiStyle: "laravel" | "strapi", bundle: IrBundle = authorRoleBundle) =>
  filamentAdapter.generate(bundle, { projectName: "press", apiStyle });
const strapi = generate("strapi");
const file = (path: string) => strapi.files.find((f) => f.path === path);

describe("filament endpoints", () => {
  it("routes an endpoint ahead of its type's routes, a public one with the open routes", () => {
    const routes = file("routes/api.php")!.content;
    const pin =
      "Route::post('/memos/{id}/pin', CamisEndpoints::class)->defaults('camis.endpoint', 'MemoPin')->middleware(StrapiEndpointGuard::class);";
    const count =
      "Route::get('/memos/count', CamisEndpoints::class)->defaults('camis.endpoint', 'MemoCount');";
    expect(routes).toContain(pin);
    expect(routes.indexOf(pin)).toBeLessThan(routes.indexOf("[MemoApiController::class, 'store']"));
    const open = routes.indexOf("Route::middleware(StrapiPublicRoute::class)->group(");
    expect(routes.indexOf(count)).toBeGreaterThan(open);
    expect(routes.indexOf(count)).toBeLessThan(
      routes.indexOf("[MemoApiController::class, 'index']"),
    );
    expect(routes).toContain("use App\\Http\\Controllers\\Api\\CamisEndpoints;");
  });

  it("seeds each handler once against a contract it keeps", async () => {
    const contract = file("app/Hooks/Contracts/MemoPinEndpoint.php")!;
    expect(contract.mode).toBeUndefined();
    await expect(contract.content).toMatchFileSnapshot("./__golden__/MemoPinEndpoint.php");
    const stub = file("app/Hooks/MemoPin.php")!;
    expect(stub.mode).toBe("seed");
    await expect(stub.content).toMatchFileSnapshot("./__golden__/MemoPin.php");
  });

  it("seeds each middleware an endpoint names once against a contract it keeps", async () => {
    const contract = file("app/Hooks/Contracts/MemoAuditMiddleware.php")!;
    expect(contract.mode).toBeUndefined();
    await expect(contract.content).toMatchFileSnapshot("./__golden__/MemoAuditMiddleware.php");
    const stub = strapi.files.filter((f) => f.path === "app/Hooks/MemoAudit.php");
    expect(stub.map((f) => f.mode)).toEqual(["seed"]);
    await expect(stub[0]!.content).toMatchFileSnapshot("./__golden__/MemoAudit.php");
    // One a content route names too is the same class, seeded once.
    const shared = generate("strapi", {
      ...authorRoleBundle,
      document: {
        ...authorRoleBundle.document,
        middlewares: [{ name: "MemoAudit", contentType: "Memo" }],
      },
    });
    expect(shared.files.filter((f) => f.path === "app/Hooks/MemoAudit.php")).toHaveLength(1);
    expect(
      shared.files.filter((f) => f.path === "app/Hooks/Contracts/MemoAuditMiddleware.php"),
    ).toHaveLength(1);
  });

  it("lets only the roles that list an endpoint call it, and anyone a public one, then runs its middlewares", async () => {
    await expect(file("app/Http/Controllers/Api/CamisEndpoints.php")!.content).toMatchFileSnapshot(
      "./__golden__/CamisEndpoints.php",
    );
  });

  it("reports no gap where it serves them, and leaves a project without them as it was", () => {
    expect(strapi.gaps.gaps.filter((g) => g.feature === "endpoint")).toEqual([]);
    const none = generate("strapi", {
      ...authorRoleBundle,
      document: { ...authorRoleBundle.document, endpoints: [] },
      roles: authorRoleBundle.roles.map((r) => ({ ...r, endpoints: [] })),
    });
    expect(none.files.some((f) => f.path.includes("CamisEndpoints"))).toBe(false);
  });

  it("laravel: reports each endpoint, as only the Strapi API style serves them", () => {
    const gaps = generate("laravel").gaps.gaps.filter((g) => g.feature === "endpoint");
    const guarded = new Set(["MemoIngest", "MemoRestate", "MemoTally"]);
    expect(gaps.filter((g) => !guarded.has(g.location.rule ?? ""))).toEqual([
      {
        feature: "endpoint",
        location: { contentType: "Memo", rule: "MemoPin" },
        severity: "downgrade",
        message:
          'endpoint "MemoPin" (POST /memos/:id/pin) is served only by apiStyle "strapi" on the laravel storage layout; its route and its guards (throttle) and middlewares (MemoAudit) are not generated',
      },
      {
        feature: "endpoint",
        location: { contentType: "Memo", rule: "MemoCount" },
        severity: "downgrade",
        message:
          'endpoint "MemoCount" (GET /memos/count) is served only by apiStyle "strapi" on the laravel storage layout; its route is not generated',
      },
    ]);
  });
});
