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

// camis does not hold the users-permissions plugin's own type to it: registration, the reset of a
// password and an administrator all write these fields.
describe("a field of the builtin user stated as read-only, on Strapi", () => {
  it("is one gap, which claims no enforcement", () => {
    const { gaps } = strapiAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "User",
              kind: "collection",
              builtin: "user",
              fields: [
                { type: "string", name: "username", required: true, writable: "create" },
                { type: "email", name: "email", required: true, writable: false },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      },
      { projectName: "users" },
    );
    expect(
      gaps.gaps
        .filter((g) => g.location.contentType === "User" && g.location.field !== undefined)
        .map((g) => [g.feature, g.location.field, g.message]),
    ).toEqual(
      ["username", "email"].map((name) => [
        "builtinUserRule",
        name,
        `"${name}" is a field of the users Strapi brings, which do not apply its writable`,
      ]),
    );
  });
});
