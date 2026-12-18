import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";

const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Layout",
        kind: "collection",
        fields: [
          { type: "json", name: "value" },
          { type: "json", name: "limits", maxBytes: 32 },
        ],
      },
    ],
    components: [],
  },
  roles: [],
};

const gaps = (apiStyle: "strapi" | "laravel") =>
  filamentAdapter
    .generate(bundle, { projectName: "layouts", apiStyle })
    .gaps.gaps.filter((g) => g.feature === "jsonMaxBytes");

// The Strapi API style's validator checks a json field's maxBytes (StrapiValidator::json); the
// Laravel API style and the Filament admin's form do not, which is reported, not dropped.
describe("a json field stating maxBytes, on Filament", () => {
  it("is reported for the admin form alone on the Strapi API style", () => {
    expect(gaps("strapi").map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Layout", field: "limits" },
        '"limits" is bounded at 32 bytes of JSON; the Filament admin\'s form takes a longer value',
      ],
    ]);
  });

  it("is reported for the API and the admin form on the Laravel API style", () => {
    expect(gaps("laravel").map((g) => g.message)).toEqual([
      '"limits" is bounded at 32 bytes of JSON; the Laravel API style and the Filament admin\'s form take a longer value',
    ]);
  });
});
