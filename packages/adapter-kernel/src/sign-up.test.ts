import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { signUpGap } from "./sign-up";

const doc = (signUp: boolean): IrDocument => ({
  version: 1,
  contentTypes: [{ name: "User", kind: "collection", builtin: "user", fields: [] }],
  components: [],
  ...(signUp ? { accounts: { signUp: { hook: "ScreenSignUp" } } } : {}),
});

describe("signUpGap", () => {
  it("is an error where a project screens sign-ups and the target cannot", () => {
    expect(signUpGap(doc(true), "no accounts")).toEqual([
      expect.objectContaining({ feature: "signUp", severity: "error" }),
    ]);
  });

  it("is nothing where the project screens none", () => {
    expect(signUpGap(doc(false), "no accounts")).toEqual([]);
  });
});
