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

  it("is reported where a project asks for it, and changes no file but the document's copy", () => {
    expect(asked.gaps.gaps.filter(({ feature }) => feature === "emailChange")).toHaveLength(1);
    expect(plain.gaps.gaps.filter(({ feature }) => feature === "emailChange")).toEqual([]);
    const generated = ({ files }: typeof asked) =>
      files.filter(({ path }) => path !== "camis.schema.json");
    expect(generated(asked)).toEqual(generated(plain));
  });
});
