import { describe, expect, it } from "vitest";
import { mediaMimeTypesGaps } from "./media-mime-types";

describe("mediaMimeTypesGaps", () => {
  it("reports each media field stating MIME types, in content types and components, with the consequence", () => {
    const gaps = mediaMimeTypesGaps(
      {
        version: 1,
        contentTypes: [
          {
            name: "Claim",
            kind: "collection",
            fields: [
              { type: "media", name: "scan", mimeTypes: ["application/pdf", "image/*"] },
              { type: "media", name: "photo", allowedTypes: ["image"] },
            ],
          },
        ],
        components: [
          {
            name: "Receipt",
            category: "shared",
            fields: [{ type: "media", name: "copy", mimeTypes: ["application/pdf"] }],
          },
        ],
      },
      "a file of any type can be linked",
    );
    expect(gaps).toEqual([
      {
        feature: "mediaMimeTypes",
        location: { contentType: "Claim", field: "scan" },
        severity: "downgrade",
        message:
          '"scan" takes only files of type application/pdf, image/*; a file of any type can be linked',
      },
      {
        feature: "mediaMimeTypes",
        location: { component: "Receipt", field: "copy" },
        severity: "downgrade",
        message:
          '"copy" takes only files of type application/pdf; a file of any type can be linked',
      },
    ]);
  });
});
