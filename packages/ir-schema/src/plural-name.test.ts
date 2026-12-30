import { describe, expect, it } from "vitest";
import { parseDocument } from "./parse";
import { routablePlural } from "./plural-name";

const withPlural = (plural: string) => ({
  version: 1,
  contentTypes: [{ name: "DataPoint", kind: "collection", names: { plural }, fields: [] }],
  components: [],
});

// The plural is a path segment, a table and a class on the targets, and Strapi refuses to start
// on one that is not kebab-case (#160).
describe("a content type's plural", () => {
  it.each([
    ["people", "people"],
    ["DataPoints", "DataPoints"],
    ["data-points", "data-points"],
    ["Top10s", "Top10s"],
  ])("is kept where every target can use it: %s", (plural, kept) => {
    expect(routablePlural(plural)).toBe(kept);
  });

  it.each([
    ["Data points", "Data-points"],
    ["data_points", "data-points"],
    ["  data   points ", "data-points"],
    ["Catégories", "Categories"],
    ["Q & A pages", "Q-A-pages"],
    ["news/items", "news-items"],
    ["data--points-", "data-points"],
  ])("is written as words joined by hyphens: %s", (plural, derived) => {
    expect(routablePlural(plural)).toBe(derived);
  });

  it.each(["", "   ", "日本語", "3d models", "!!!"])(
    'is refused where nothing can be derived: "%s"',
    (plural) => {
      expect(routablePlural(plural)).toBeUndefined();
      expect(parseDocument(withPlural(plural))).toMatchObject({
        ok: false,
        errors: [
          {
            code: "invalid_plural_name",
            location: { contentType: "DataPoint" },
            path: ["contentTypes", 0, "names", "plural"],
          },
        ],
      });
    },
  );
});
