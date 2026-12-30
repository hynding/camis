import { describe, expect, it } from "vitest";
import type { Field } from "@camis/ir-schema";
import { emitField } from "./fields";
import { filamentAdapter } from "./generate";
import { numericBoundsBundle } from "./__fixtures__/numeric-bounds";

// Issue #117: the admin form must enforce a numeric field's min/max, as its REST validator does.
describe("numeric bounds enforced in the Filament admin form (issue #117)", () => {
  const generate = () => filamentAdapter.generate(numericBoundsBundle, { projectName: "docs" });
  const file = (suffix: string) => generate().files.find((f) => f.path.endsWith(suffix))!.content;

  it("checks each bound in the admin form, server side", async () => {
    await expect(file("Schemas/EntryForm.php")).toMatchFileSnapshot(
      "./__golden__/numeric-bounds/EntryForm.php",
    );
  });

  it.each(["integer", "bigInteger", "float", "decimal"] as const)(
    "bounds a %s's numeric input with minValue and maxValue",
    (type) => {
      expect(emitField({ type, name: "amount", min: 0, max: 10 } as Field).formComponent).toBe(
        "TextInput::make('amount')->numeric()->minValue(0)->maxValue(10)",
      );
    },
  );

  it("adds only the bound the IR states, and none where it states none", () => {
    expect(emitField({ type: "integer", name: "count", min: 0 } as Field).formComponent).toBe(
      "TextInput::make('count')->numeric()->minValue(0)",
    );
    expect(emitField({ type: "integer", name: "count", max: 5 } as Field).formComponent).toBe(
      "TextInput::make('count')->numeric()->maxValue(5)",
    );
    expect(emitField({ type: "integer", name: "count" } as Field).formComponent).toBe(
      "TextInput::make('count')->numeric()",
    );
  });

  it("keeps required and unique after the numeric bounds", () => {
    expect(
      emitField({
        type: "integer",
        name: "rank",
        required: true,
        unique: true,
        min: 1,
        max: 5,
      } as Field).formComponent,
    ).toBe("TextInput::make('rank')->numeric()->minValue(1)->maxValue(5)->required()->unique()");
  });

  it("accepts negative and fractional bounds", () => {
    expect(
      emitField({ type: "float", name: "score", min: -1.5, max: 0.25 } as Field).formComponent,
    ).toBe("TextInput::make('score')->numeric()->minValue(-1.5)->maxValue(0.25)");
  });

  it("does not add Laravel length rules to a decimal edited as text with stated digits", () => {
    expect(
      emitField({
        type: "decimal",
        name: "rate",
        precision: 9,
        scale: 4,
        min: 0,
        max: 1,
      } as Field).formComponent,
    ).toBe(
      "TextInput::make('rate')->inputMode('decimal')->rule(new \\App\\Rules\\DecimalDigitsRule(9, 4))",
    );
  });
});
