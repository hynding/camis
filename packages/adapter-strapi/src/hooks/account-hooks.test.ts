import type { IrBundle } from "@camis/permissions";
import { describe, expect, it } from "vitest";
import { blog } from "../__fixtures__/blog";
import { USERS_PERMISSIONS_EXTENSION_PATH } from "../extensions";
import { strapiAdapter } from "../generate";

// Hooks on the built-in User (issue #159). Its content type is the plugin's, so there is no
// lifecycles.ts of the project's to run them from: the users-permissions extension does.
const input = [
  { name: "id", type: "integer" as const },
  { name: "email", type: "string" as const },
];
const hook = (name: string, trigger: "afterPasswordChange" | "beforeDelete" | "onPublish") => ({
  name,
  trigger,
  contentType: "User",
  input,
  output: [],
});
const withHooks = (...hooks: ReturnType<typeof hook>[]): IrBundle => ({
  document: {
    ...blog,
    contentTypes: [
      ...blog.contentTypes.filter((ct) => ct.builtin !== "user"),
      { name: "User", kind: "collection", builtin: "user", fields: [] },
    ],
    hooks,
  },
  roles: [],
});

describe("hooks on the built-in User, on Strapi", () => {
  const { files, gaps } = strapiAdapter.generate(
    withHooks(hook("TellOwner", "afterPasswordChange"), hook("CloseBooks", "beforeDelete")),
    { projectName: "blog" },
  );
  const content = (path: string): string => files.find((f) => f.path === path)!.content;

  it("run from the extension, which hands each what it names", async () => {
    await expect(content("src/accounts/hooks.ts")).toMatchFileSnapshot(
      "./__golden__/account-hooks.ts.txt",
    );
    expect(content(USERS_PERMISSIONS_EXTENSION_PATH)).toContain(
      "guardAccounts(strapi, () => runAccountHooks(strapi, accountHooks));",
    );
    expect(content("src/accounts/run-hooks.ts")).toContain("@camis:generated");
    expect(gaps.gaps.filter((gap) => gap.feature === "hook")).toEqual([]);
  });

  it("are seeded as other hooks are, and may wait", () => {
    expect(files.find((f) => f.path === "src/hooks/tell-owner.ts")!.mode).toBe("seed");
    expect(content("src/hooks/contracts/tell-owner.contract.ts")).toContain(
      "run(input: TellOwnerInput): void | Promise<void>;",
    );
    expect(content("DEPLOY.md")).toContain("afterPasswordChange");
  });

  it("write no lifecycles for a content type the project does not have", () => {
    expect(files.filter((f) => f.path.startsWith("src/api/user/"))).toEqual([]);
  });

  it("report a publish hook, since an account is never published", () => {
    const { files: none, gaps: reported } = strapiAdapter.generate(
      withHooks(hook("Announce", "onPublish")),
      { projectName: "blog" },
    );
    expect(reported.gaps.filter((gap) => gap.feature === "hook")).toEqual([
      expect.objectContaining({ feature: "hook", location: { contentType: "User" } }),
    ]);
    expect(none.some((f) => f.path === "src/accounts/hooks.ts")).toBe(false);
  });

  it("change nothing in a project without one", () => {
    const plain = strapiAdapter.generate({ document: blog, roles: [] }, { projectName: "blog" });
    expect(plain.files.some((f) => f.path === "src/accounts/run-hooks.ts")).toBe(false);
  });
});
