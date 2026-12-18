import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// Strapi's json attribute takes no size bound, so a json field's maxBytes is reported, not dropped.
describe("a json field stating maxBytes, on Strapi", () => {
  const result = strapiAdapter.generate(
    {
      document: {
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
        components: [],
      },
      roles: [],
    },
    { projectName: "layouts" },
  );

  it("is a plain json attribute in its schema", () => {
    const schema = JSON.parse(
      result.files.find((f) => f.path === "src/api/layout/content-types/layout/schema.json")!
        .content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.limits).toEqual({ type: "json" });
  });

  it("is reported as a bound neither Strapi's API nor its admin checks", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "jsonMaxBytes");
    expect(gaps.map((g) => [g.severity, g.location])).toEqual([
      ["downgrade", { contentType: "Layout", field: "limits" }],
    ]);
    expect(gaps[0]!.message).toBe(
      '"limits" is bounded at 32 bytes of JSON; Strapi\'s API and Content Manager take a longer value',
    );
  });
});
