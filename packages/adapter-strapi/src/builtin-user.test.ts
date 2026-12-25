import type { IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

const document: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "User",
      kind: "collection",
      builtin: "user",
      fields: [
        { type: "string", name: "username", required: true, unique: true },
        { type: "email", name: "email", required: true, unique: true },
        { type: "string", name: "nickname" },
        { type: "integer", name: "age" },
      ],
    },
  ],
  components: [],
};
const { gaps, notices } = strapiAdapter.generate({ document, roles: [] }, { projectName: "p" });

// Its users are users-permissions', whose schema is Strapi's: camis writes no field to it (#160).
describe("fields of the builtin user on Strapi", () => {
  it("are gaps but for those users-permissions holds", () => {
    expect(gaps.gaps.filter((g) => g.feature.startsWith("builtinUser"))).toMatchObject([
      { severity: "downgrade", location: { contentType: "User", field: "nickname" } },
      { severity: "downgrade", location: { contentType: "User", field: "age" } },
    ]);
  });

  it("promise no unique index, as camis writes none to that schema", () => {
    expect(notices).toBeUndefined();
    expect(gaps.gaps.filter((g) => g.feature === "uniqueIndex")).toEqual([]);
  });
});
