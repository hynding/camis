import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// A field a client gives when it creates the entry and never changes (#100, writable: "create").
// Strapi has no attribute for it, so the generated src/safeguards/read-only.ts refuses it in the
// content API's update and a changed value in the Content Manager (#160). A document service
// middleware comparing each update with the stored draft, published and localized versions was
// judged unsound to generate, so what else writes through that service is reported.
describe("a field writable only on create, on Strapi", () => {
  const result = strapiAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          {
            name: "Device",
            kind: "collection",
            fields: [
              { type: "string", name: "name" },
              { type: "string", name: "serial", writable: "create" },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    },
    { projectName: "devices" },
  );

  it("is a plain attribute in its schema", () => {
    const schema = JSON.parse(
      result.files.find((f) => f.path === "src/api/device/content-types/device/schema.json")!
        .content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.serial).toEqual({ type: "string" });
  });

  it("is reported as one a restored version, a data transfer or code can still change", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "createOnlyField");
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Device", field: "serial" },
        '"serial" is given only when its entry is created (writable: "create"); Strapi\'s content history (a paid feature), data transfer and code calling its document service still write a new value',
      ],
    ]);
  });
});
