import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// Strapi's content API refuses a non-writable attribute in a body and sets it itself; the generated
// src/safeguards/read-only.ts holds its Content Manager to it (#160), and the report says what is
// left.
describe("a field the server owns, on Strapi", () => {
  const result = strapiAdapter.generate(
    {
      document: {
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
      },
      roles: [],
    },
    { projectName: "keys" },
  );

  it("is a non-writable attribute in its schema", () => {
    const schema = JSON.parse(
      result.files.find((f) => f.path === "src/api/client/content-types/client/schema.json")!
        .content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.apiKey).toEqual({ type: "string", writable: false });
    expect(schema.attributes.name).toEqual({ type: "string" });
  });

  it("is reported as one a restored version or a data transfer can still write", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "serverOwnedField");
    expect(gaps.map((g) => g.location)).toEqual([{ contentType: "Client", field: "apiKey" }]);
    expect(gaps[0]!.message).toContain("content API and Content Manager refuse a value for it");
    expect(gaps[0]!.message).toContain("data transfer");
  });
});
