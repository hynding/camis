import type { IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";

const document: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "User",
      kind: "collection",
      builtin: "user",
      fields: [
        { type: "string", name: "username", required: true, unique: true },
        { type: "email", name: "email", required: true },
        { type: "string", name: "nickname" },
      ],
    },
  ],
  components: [],
};
const generated = (options: { apiStyle?: "strapi"; storageLayout?: "strapi" }) =>
  filamentAdapter.generate({ document, roles: [] }, { projectName: "p", ...options });
const dropped = (options: Parameters<typeof generated>[0]) =>
  generated(options)
    .gaps.gaps.filter((g) => g.feature === "builtinUserField")
    .map((g) => g.location.field);

// The app's users table is its own: camis adds no column of the IR's to it (#160).
describe("fields of the builtin user on Filament", () => {
  it("are gaps but for those the app's users hold", () => {
    expect(dropped({ apiStyle: "strapi" })).toEqual(["nickname"]);
    expect(dropped({ apiStyle: "strapi", storageLayout: "strapi" })).toEqual(["nickname"]);
    // Laravel's own users have a name, an e-mail and a password.
    expect(dropped({})).toEqual(["username", "nickname"]);
  });

  it("are not listed in the Content-Type Builder of the built app where dropped", () => {
    const copy = generated({ apiStyle: "strapi" }).files.find(
      (f) => f.path === "resources/camis/schema.json",
    )!;
    const { contentTypes } = JSON.parse(copy.content) as IrDocument;
    expect(contentTypes[0]!.fields.map((f) => f.name)).toEqual(["username", "email"]);
  });
});
