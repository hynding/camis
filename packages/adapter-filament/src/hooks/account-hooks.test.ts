import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../generate";
import { accountDeletionBundle } from "../strapi-api/__fixtures__/account-deletion";
import { strapiApiBundle } from "../strapi-api/__fixtures__/strapi-api";

// Hooks on the built-in User (issue #159): the host app owns its model, so nothing generated can
// declare an observer on it, and the generated provider registers one. AccountHooksTest runs them.
describe("hooks on the built-in User, on Laravel", () => {
  const result = filamentAdapter.generate(accountDeletionBundle, {
    projectName: "diary",
    apiStyle: "strapi",
  });
  const file = (path: string) => result.files.find((f) => f.path === path);

  it("run from an observer of the host's model, which the provider registers", async () => {
    await expect(file("app/Observers/CamisUserObserver.php")!.content).toMatchFileSnapshot(
      "./__golden__/CamisUserObserver.php",
    );
    expect(file("app/Providers/CamisAuthServiceProvider.php")!.content).toContain(
      "CamisUserObserver",
    );
    expect(file("app/Observers/UserObserver.php")).toBeUndefined();
    expect(file("app/Hooks/TellOwner.php")!.mode).toBe("seed");
    expect(file("DEPLOY.md")!.content).toContain("`afterPasswordChange`");
  });

  it("report a publish hook, since an account is never published", () => {
    const { files, gaps } = filamentAdapter.generate(
      {
        ...strapiApiBundle,
        document: {
          ...strapiApiBundle.document,
          hooks: [
            {
              name: "Announce",
              trigger: "onPublish",
              contentType: "User",
              input: [{ name: "id", type: "integer" }],
              output: [],
            },
          ],
        },
      },
      { projectName: "oyl", apiStyle: "strapi" },
    );
    expect(gaps.gaps.filter((gap) => gap.feature === "hook")).toEqual([
      expect.objectContaining({ severity: "downgrade", location: { contentType: "User" } }),
    ]);
    expect(files.some((f) => f.path === "app/Observers/CamisUserObserver.php")).toBe(false);
  });

  it("declare the observer on the model the Strapi storage layout owns", () => {
    const { files } = filamentAdapter.generate(accountDeletionBundle, {
      projectName: "diary",
      apiStyle: "strapi",
      storageLayout: "strapi",
    });
    const user = files.find((f) => f.path === "app/Models/User.php")!.content;
    expect(user).toContain("#[ObservedBy(CamisUserObserver::class)]\nclass User extends");
    expect(user).toContain("use App\\Observers\\CamisUserObserver;");
  });
});
