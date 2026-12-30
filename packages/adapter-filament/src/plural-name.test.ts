import type { IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";

const generated = (plural: string): Map<string, string> => {
  const document: IrDocument = {
    version: 1,
    contentTypes: [
      {
        name: "DataPoint",
        kind: "collection",
        names: { plural },
        fields: [{ type: "string", name: "label" }],
      },
    ],
    components: [],
  };
  const { files } = filamentAdapter.generate(
    { document, roles: [] },
    { projectName: "p", apiStyle: "strapi" },
  );
  return new Map(files.map((f) => [f.path, f.content]));
};

describe("a plural with a space or another character no path holds (#160)", () => {
  it.each(["Data points", "data_points", "Data & points"])(
    "gives the output of the plural Strapi takes: %s",
    (plural) => {
      const expected = generated("data-points");
      const actual = generated(plural);
      expect([...actual.keys()]).toEqual([...expected.keys()]);
      expect(actual.get("routes/api.php")).toBe(expected.get("routes/api.php"));
      expect(actual.get("app/Models/DataPoint.php")).toBe(expected.get("app/Models/DataPoint.php"));
    },
  );
});
