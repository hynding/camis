import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// A media field's MIME types (#100). Strapi's media attribute narrows by kind alone (allowedTypes)
// and its upload security lists are the whole project's, so a field's own types are reported.
describe("a media field's MIME types, on Strapi", () => {
  const result = strapiAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          {
            name: "Claim",
            kind: "collection",
            fields: [
              {
                type: "media",
                name: "scan",
                allowedTypes: ["image", "file"],
                mimeTypes: ["application/pdf", "image/*"],
              },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    },
    { projectName: "claims" },
  );

  it("keeps the attribute's kinds", () => {
    const schema = JSON.parse(
      result.files.find((f) => f.path === "src/api/claim/content-types/claim/schema.json")!.content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.scan).toEqual({
      type: "media",
      allowedTypes: ["images", "files"],
    });
  });

  it("reports the types as ones Strapi does not check", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "mediaMimeTypes");
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Claim", field: "scan" },
        '"scan" takes only files of type application/pdf, image/*; Strapi narrows a media field by kind alone, so its API and Content Manager link a file of any type of its kinds',
      ],
    ]);
  });
});
