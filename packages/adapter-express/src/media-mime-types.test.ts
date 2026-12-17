import { describe, expect, it } from "vitest";
import { expressAdapter } from "./generate";

// A media field's MIME types (#100): the Express target keeps a media field as text, no file.
describe("a media field's MIME types, on Express", () => {
  it("is reported, the field holding text and no file to check", () => {
    const result = expressAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "Claim",
              kind: "collection",
              fields: [{ type: "media", name: "scan", mimeTypes: ["application/pdf"] }],
            },
          ],
          components: [],
        },
        roles: [],
      },
      { projectName: "claims" },
    );
    const gaps = result.gaps.gaps.filter((g) => g.feature === "mediaMimeTypes");
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Claim", field: "scan" },
        '"scan" takes only files of type application/pdf; the Express target keeps a media field as text naming a file, which it does not check',
      ],
    ]);
  });
});
