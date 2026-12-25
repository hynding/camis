import type { IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

const pluralName = (plural: string): string => {
  const document: IrDocument = {
    version: 1,
    contentTypes: [{ name: "DataPoint", kind: "collection", names: { plural }, fields: [] }],
    components: [],
  };
  const { files } = strapiAdapter.generate({ document, roles: [] }, { projectName: "p" });
  const schema = files.find((f) => f.path.endsWith("content-types/data-point/schema.json"))!;
  return (JSON.parse(schema.content) as { info: { pluralName: string } }).info.pluralName;
};

// Strapi checks info.pluralName with this when it loads the type, and does not start otherwise.
const KEBAB_CASE = /^([a-z][a-z0-9]*)(-[a-z0-9]+)*$/;

describe("a plural Strapi would refuse to start on (#160)", () => {
  it.each(["Data points", "data_points", "Data Points", "data-points", "DataPoints"])(
    "is given to it in kebab-case: %s",
    (plural) => {
      expect(pluralName(plural)).toMatch(KEBAB_CASE);
      expect(pluralName(plural)).toBe("data-points");
    },
  );
});
