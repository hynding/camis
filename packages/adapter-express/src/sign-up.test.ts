import { describe, expect, it } from "vitest";
import { expressAdapter } from "./generate";

describe("a sign-up screen on the express target", () => {
  it("is an error gap: a sign-up it would refuse would be let through", () => {
    const { gaps } = expressAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [{ name: "User", kind: "collection", builtin: "user", fields: [] }],
          components: [],
          accounts: { signUp: { hook: "ScreenSignUp" } },
        },
        roles: [],
      },
      { projectName: "app" },
    ).gaps;
    expect(gaps).toContainEqual(expect.objectContaining({ feature: "signUp", severity: "error" }));
  });
});
