import { EMAIL_CHANGE_VECTORS_BUNDLE } from "@camis/adapter-kernel";
import { describe, expect, it } from "vitest";
import { expressAdapter } from "./generate";

// accounts.emailChange (#162): this target's accounts are the project's own to sign in.
describe("a change of address by a mailed link", () => {
  const asked = expressAdapter.generate(EMAIL_CHANGE_VECTORS_BUNDLE, { projectName: "p" });
  const plainDocument = { ...EMAIL_CHANGE_VECTORS_BUNDLE.document };
  delete plainDocument.accounts;
  const plain = expressAdapter.generate(
    { ...EMAIL_CHANGE_VECTORS_BUNDLE, document: plainDocument },
    { projectName: "p" },
  );

  it("is reported where a project asks for it, and changes no file", () => {
    expect(asked.gaps.gaps.filter(({ feature }) => feature === "emailChange")).toHaveLength(1);
    expect(plain.gaps.gaps.filter(({ feature }) => feature === "emailChange")).toEqual([]);
    expect(asked.files).toEqual(plain.files);
  });
});
