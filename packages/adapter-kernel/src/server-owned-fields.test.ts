import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { createOnlyFieldGaps, serverOwnedFieldGaps } from "./server-owned-fields";

const doc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "Client",
      kind: "collection",
      fields: [
        { type: "string", name: "name" },
        { type: "string", name: "apiKey", writable: false },
      ],
    },
  ],
  components: [],
};

describe("serverOwnedFieldGaps", () => {
  it("reports each field the server owns that a target lets something else write, saying what", () => {
    const gaps = serverOwnedFieldGaps(doc, "the Express target takes a client's value for it");
    expect(gaps.map((g) => [g.feature, g.location, g.severity])).toEqual([
      ["serverOwnedField", { contentType: "Client", field: "apiKey" }, "downgrade"],
    ]);
    expect(gaps[0]!.message).toBe(
      '"apiKey" is written by the server alone (writable: false); the Express target takes a client\'s value for it',
    );
  });

  it("reports nothing for a document whose every field is writable", () => {
    expect(
      serverOwnedFieldGaps(
        {
          ...doc,
          contentTypes: [{ ...doc.contentTypes[0]!, fields: [{ type: "string", name: "name" }] }],
        },
        "x",
      ),
    ).toEqual([]);
  });

  it("leaves the builtin user's fields to builtinUserGaps, as nothing refuses a value there", () => {
    const users: IrDocument = {
      ...doc,
      contentTypes: [
        {
          name: "User",
          kind: "collection",
          builtin: "user",
          fields: [
            { type: "string", name: "username", writable: "create" },
            { type: "email", name: "email", writable: false },
          ],
        },
      ],
    };
    expect(serverOwnedFieldGaps(users, "x")).toEqual([]);
    expect(createOnlyFieldGaps(users, "x")).toEqual([]);
  });
});
