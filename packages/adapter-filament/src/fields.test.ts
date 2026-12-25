import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Field } from "@camis/ir-schema";
import { emitField, isSupportedField } from "./fields";

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

describe("emitField", () => {
  it("maps a required string", () => {
    const f = emitField({ type: "string", name: "title", required: true } as Field);
    expect(f.column).toBe("title");
    expect(f.migration).toBe("$table->string('title')");
    expect(f.formComponent).toBe("TextInput::make('title')->required()");
    expect(f.tableColumn).toBe("TextColumn::make('title')");
    expect(f.cast).toBeUndefined();
  });
  it("maps a boolean with a cast and icon column", () => {
    const f = emitField({ type: "boolean", name: "published" } as Field);
    expect(f.migration).toBe("$table->boolean('published')->nullable()");
    expect(f.tableColumn).toBe("IconColumn::make('published')->boolean()");
    expect(f.cast).toBe("'boolean'");
  });
  it("snake-cases the column from a camelCase field", () => {
    const f = emitField({ type: "dateTime", name: "publishedAt" } as Field);
    expect(f.column).toBe("published_at");
    expect(f.cast).toBe("'datetime'");
  });
  it("edits a field with its custom field's registered input, or its type's own", () => {
    const f = emitField({
      type: "integer",
      name: "score",
      required: true,
      editor: { name: "plugin::stars.rating", options: { max: 5 } },
    } as Field);
    expect(f.migration).toBe("$table->integer('score')");
    expect(f.formComponent).toBe(
      "(\\App\\Support\\CustomFields::input('plugin::stars.rating', 'score', ['max' => 5]) ?? TextInput::make('score')->numeric())->required()",
    );
  });
  it("maps blocks to a JSON column, an array cast and the blocks editor", () => {
    const f = emitField({ type: "blocks", name: "body" } as Field);
    expect(f.migration).toBe("$table->json('body')->nullable()");
    expect(f.cast).toBe("'array'");
    expect(f.formComponent).toBe("BlocksEditor::make('body')");
    expect(f.formImport).toBe("App\\Filament\\Forms\\BlocksEditor");
    expect(f.tableColumn).toBe(
      "TextColumn::make('body')->state(fn ($record): string => \\App\\Support\\StrapiBlocks::plainText($record->body))->limit(50)",
    );
    expect(isSupportedField("blocks")).toBe(true);
  });
  it("maps a color to a string column, Filament's color picker and a color column", () => {
    const f = emitField({ type: "color", name: "accentColor" } as Field);
    expect(f.migration).toBe("$table->string('accent_color')->nullable()");
    expect(f.formComponent).toBe("ColorPicker::make('accent_color')");
    expect(f.formImport).toBe("Filament\\Forms\\Components\\ColorPicker");
    expect(f.tableColumn).toBe("ColorColumn::make('accent_color')");
    expect(f.tableImport).toBe("Filament\\Tables\\Columns\\ColorColumn");
    expect(isSupportedField("color")).toBe(true);
  });
  it("isSupportedField gates the supported subset", () => {
    expect(isSupportedField("string")).toBe(true);
    expect(isSupportedField("relation")).toBe(false);
    expect(isSupportedField("component")).toBe(false);
  });
  it("maps enumeration to a Select with options and a string column", () => {
    const f = emitField({
      type: "enumeration",
      name: "status",
      values: ["draft", "published"],
    } as Field);
    expect(f.migration).toBe("$table->string('status')->nullable()");
    expect(f.formComponent).toBe(
      "Select::make('status')->options(['draft' => 'draft', 'published' => 'published'])",
    );
  });
  it("applies required, unique, and default to the migration", () => {
    const f = emitField({
      type: "string",
      name: "slug",
      required: true,
      unique: true,
      default: "x",
    } as Field);
    expect(f.migration).toBe("$table->string('slug')->unique()->default('x')");
    expect(f.formComponent).toBe("TextInput::make('slug')->required()->unique()");
  });
  it("escapes quotes and backslashes in a string default (no codegen injection)", () => {
    const f = emitField({ type: "string", name: "tag", default: "a'b\\c" } as Field);
    expect(f.migration).toBe("$table->string('tag')->nullable()->default('a\\'b\\\\c')");
  });
  it("escapes enum values in Select options (no codegen injection)", () => {
    const f = emitField({ type: "enumeration", name: "kind", values: ["o'k"] } as Field);
    expect(f.formComponent).toBe("Select::make('kind')->options(['o\\'k' => 'o\\'k'])");
  });
  it("maps json/media/richText/decimal", () => {
    // Laravel's array cast takes `{}` for `[]`, so a change between them would not be saved.
    expect(emitField({ type: "json", name: "meta" } as Field).cast).toBe(
      "\\App\\Casts\\JsonCast::class",
    );
    expect(emitField({ type: "media", name: "cover", multiple: true } as Field).migration).toBe(
      "$table->json('cover')->nullable()",
    );
    expect(emitField({ type: "richText", name: "body" } as Field).formComponent).toBe(
      "MarkdownEditor::make('body')",
    );
    expect(emitField({ type: "decimal", name: "price" } as Field).cast).toBe("'decimal:2'");
  });
  it("keeps Laravel's decimal(8, 2) where a decimal states no digits", () => {
    const f = emitField({ type: "decimal", name: "price" } as Field);
    expect(f.migration).toBe("$table->decimal('price')->nullable()");
    expect(f.cast).toBe("'decimal:2'");
  });
  it("gives a decimal its digits, and them to the cast that writes and reads it as a string", () => {
    const f = emitField({ type: "decimal", name: "rate", precision: 9, scale: 4 } as Field);
    expect(f.migration).toBe("$table->decimal('rate', 9, 4)->nullable()");
    expect(f.cast).toBe("\\App\\Casts\\DecimalDigitsCast::class.':9,4'");
  });
  // ->numeric() makes Filament's state a PHP float, which keeps 14 significant digits.
  it("edits a decimal stating its digits as text its digits rule refuses, never as a float", () => {
    const f = emitField({
      type: "decimal",
      name: "rate",
      required: true,
      precision: 9,
      scale: 4,
    } as Field);
    expect(f.formComponent).toBe(
      "TextInput::make('rate')->inputMode('decimal')->rule(new \\App\\Rules\\DecimalDigitsRule(9, 4))->required()",
    );
    expect(emitField({ type: "decimal", name: "price" } as Field).formComponent).toBe(
      "TextInput::make('price')->numeric()",
    );
  });
  // SQLite keeps a decimal column's values as doubles, which PDO reads as PHP floats of 14 digits.
  it("keeps a decimal beyond a PHP float as text on SQLite and as DECIMAL elsewhere, decided when it migrates", () => {
    const f = emitField({
      type: "decimal",
      name: "balance",
      required: true,
      precision: 20,
      scale: 6,
    } as Field);
    expect(f.migration).toBe(
      "(Schema::getConnection()->getDriverName() === 'sqlite' ? $table->string('balance', 22) : $table->decimal('balance', 20, 6))",
    );
    expect(f.cast).toBe("\\App\\Casts\\DecimalDigitsCast::class.':20,6'");
    expect(
      emitField({ type: "decimal", name: "share", precision: 15, scale: 5 } as Field).migration,
    ).toBe(
      "(Schema::getConnection()->getDriverName() === 'sqlite' ? $table->string('share', 17) : $table->decimal('share', 15, 5))->nullable()",
    );
    expect(
      emitField({ type: "decimal", name: "exact", precision: 14, scale: 2 } as Field).migration,
    ).toBe("$table->decimal('exact', 14, 2)->nullable()");
  });
  // MySQL's TEXT holds 65,535 bytes: a longer value fails the insert in strict mode (issue #123).
  it("sizes a text column by its bound at four bytes a character, longtext without one", () => {
    const migration = (maxLength?: number) =>
      emitField({
        type: "text",
        name: "body",
        ...(maxLength === undefined ? {} : { maxLength }),
      } as Field).migration;
    expect(migration()).toBe("$table->longText('body')->nullable()");
    expect(migration(16_383)).toBe("$table->text('body')->nullable()");
    expect(migration(524_288)).toBe("$table->mediumText('body')->nullable()");
    expect(migration(4_194_304)).toBe("$table->longText('body')->nullable()");
  });
  // Strapi's richtext is Markdown: an HTML editor would rewrite it on the first save.
  it("edits richText as Markdown", () => {
    const f = emitField({ type: "richText", name: "body" } as Field);
    expect(f.formComponent).toBe("MarkdownEditor::make('body')");
    expect(f.formImport).toBe("Filament\\Forms\\Components\\MarkdownEditor");
  });
  // A key/value editor holds only a flat map of strings; JSON holds any value.
  it("edits json as JSON text, keeping nested values, arrays, numbers and booleans", () => {
    const f = emitField({ type: "json", name: "meta" } as Field);
    expect(f.formComponent).toBe("JsonEditor::make('meta')");
    expect(f.formImport).toBe("App\\Filament\\Forms\\JsonEditor");
    expect(f.cast).toBe("\\App\\Casts\\JsonCast::class");
  });
  it("checks a pattern in the admin form, as a PCRE whose delimiter cannot clash", () => {
    expect(
      emitField({ type: "string", name: "code", pattern: "^[A-Z]{3}$" } as Field).formComponent,
    ).toBe("TextInput::make('code')->regex('~^[A-Z]{3}$~uD')");
    expect(
      emitField({ type: "text", name: "path", pattern: "^a~b\\~c/d'$" } as Field).formComponent,
    ).toBe("Textarea::make('path')->regex('~^a\\\\~b\\\\~c/d\\'$~uD')");
  });
  // Without D, PCRE's `$` matches before a final newline, which JavaScript's never does (#131).
  it.runIf(hasPhp())(
    "checks a pattern in the admin form as JavaScript does: no newline after the end",
    () => {
      const component = emitField({
        type: "string",
        name: "site",
        pattern: "^https://[a-z.]+$",
      } as Field).formComponent;
      const regex = /->regex\((.*)\)$/.exec(component)?.[1] ?? "";
      const seen = execFileSync(
        "php",
        [
          "-r",
          `echo json_encode([preg_match(${regex}, $argv[1]), preg_match(${regex}, $argv[2])]);`,
          "https://a.example.com",
          "https://a.example.com\n",
        ],
        { encoding: "utf8" },
      );
      expect(JSON.parse(seen)).toEqual([1, 0]);
    },
  );
});
