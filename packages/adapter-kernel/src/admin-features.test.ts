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

describe("a field required while a switch is on, on an admin that cannot", () => {
  it("is a downgrade at the field: the admin leaves it optional", () => {
    const settings = {
      version: 1,
      components: [],
      contentTypes: [
        {
          name: "SiteSetting",
          kind: "single",
          fields: [
            { type: "boolean", name: "bannerEnabled" },
            { type: "text", name: "bannerText", requiredWhen: { on: "bannerEnabled" } },
            { type: "integer", name: "maxFiles", label: "Files per teacher" },
          ],
        },
      ],
    } as unknown as IrDocument;
    expect(
      adminFeatureGaps(settings, "Strapi", ["requiredWhen"]).map((g) => [
        g.feature,
        g.location.field,
      ]),
    ).toEqual([["adminRequiredWhen", "bannerText"]]);
  });
});
