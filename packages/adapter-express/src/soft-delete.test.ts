import { describe, expect, it } from "vitest";
import { expressAdapter } from "./generate";

describe("softDelete", () => {
  it("is a downgrade gap: the Express target deletes the row", () => {
    const { gaps } = expressAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "Note",
              kind: "collection",
              fields: [{ type: "string", name: "body" }],
              options: { softDelete: true },
            },
          ],
          components: [],
        },
        roles: [],
      },
      { projectName: "notes" },
    );
    expect(gaps.gaps).toContainEqual(
      expect.objectContaining({
        feature: "softDelete",
        severity: "downgrade",
        location: { contentType: "Note" },
      }),
    );
  });
});
