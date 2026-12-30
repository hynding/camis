import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { adminFeatureGaps } from "./admin-features";

const doc = {
  version: 1,
  components: [],
  contentTypes: [
    {
      name: "Test",
      kind: "collection",
      fields: [
        { type: "string", name: "title", help: "Shown in the library." },
        {
          type: "enumeration",
          name: "visibility",
          values: ["public"],
          source: { enum: "Visibility" },
        },
      ],
      actions: [{ name: "unpublish", handler: "UnpublishTest" }],
    },
  ],
} as unknown as IrDocument;

describe("admin features a target lacks", () => {
  it("are each a downgrade, located", () => {
    expect(
      adminFeatureGaps(doc, "Strapi", ["help", "hostEnum", "actions"]).map((g) => [
        g.feature,
        g.location.field ?? null,
        g.severity,
      ]),
    ).toEqual([
      ["adminHelp", "title", "downgrade"],
      ["hostEnum", "visibility", "downgrade"],
      ["adminAction", null, "downgrade"],
    ]);
  });

  it("are none where the target has them", () => {
    expect(adminFeatureGaps(doc, "Filament", [])).toEqual([]);
  });
});
