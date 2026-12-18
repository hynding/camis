import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { jsonMaxBytesGaps } from "./json-max-bytes";

const doc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "Layout",
      kind: "collection",
      fields: [
        { type: "json", name: "value" },
        { type: "json", name: "limits", maxBytes: 32 },
      ],
    },
  ],
  components: [{ name: "Panel", fields: [{ type: "json", name: "caps", maxBytes: 64 }] }],
};

describe("jsonMaxBytesGaps", () => {
  it("reports each json field stating maxBytes where a target does not check it, naming where", () => {
    const gaps = jsonMaxBytesGaps(doc, "Strapi's API and admin take a longer value");
    expect(gaps.map((g) => [g.feature, g.severity, g.location])).toEqual([
      ["jsonMaxBytes", "downgrade", { contentType: "Layout", field: "limits" }],
      ["jsonMaxBytes", "downgrade", { component: "Panel", field: "caps" }],
    ]);
    expect(gaps[0]!.message).toBe(
      '"limits" is bounded at 32 bytes of JSON; Strapi\'s API and admin take a longer value',
    );
  });
});
