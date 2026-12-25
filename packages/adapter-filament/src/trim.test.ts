import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRIM_VECTORS, trimmedText } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { describe, expect, it } from "vitest";
import { trimmedTextsBundle } from "./__fixtures__/trimmed-texts";
import { filamentAdapter } from "./generate";

const hasPhp = spawnSync("php", ["-v"]).status === 0;
const CAST = "app/Casts/TrimmedText.php";
const VALIDATOR = "app/Support/StrapiValidator.php";

const document = (trim: boolean): IrDocument => {
  const trimmed = trim ? { trim } : {};
  return {
    version: 1,
    contentTypes: [
      {
        name: "Note",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true, minLength: 3, ...trimmed },
          { type: "text", name: "summary", ...trimmed },
          { type: "email", name: "contact", ...trimmed },
          { type: "string", name: "plain" },
          { type: "component", name: "seo", component: "Seo", repeatable: false },
          { type: "component", name: "links", component: "Link", repeatable: true },
        ],
      },
    ],
    components: [
      { name: "Seo", fields: [{ type: "string", name: "heading", ...trimmed }] },
      { name: "Link", fields: [{ type: "string", name: "label", ...trimmed }] },
    ],
  };
};
type Options = Partial<Parameters<typeof filamentAdapter.generate>[1]>;
const generated = (trim: boolean, options: Options = {}) => {
  const { files } = filamentAdapter.generate(
    { document: document(trim), roles: [] },
    { projectName: "notes", ...options },
  );
  return {
    files,
    at: (path: string) => files.find((f) => f.path === path)?.content,
    holding: (text: string) => files.filter((f) => f.content.includes(text)).map((f) => f.path),
  };
};
const strapiStyle: Options = { apiStyle: "strapi" };
const strapiStorage: Options = { apiStyle: "strapi", storageLayout: "strapi" };

/** Runs PHP with files of the project loaded, Laravel's cast interface stubbed. */
const php = (files: Record<string, string>, code: string, input: unknown): unknown => {
  const dir = mkdtempSync(join(tmpdir(), "camis-trim-"));
  try {
    writeFileSync(
      join(dir, "stubs.php"),
      `<?php
namespace Illuminate\\Contracts\\Database\\Eloquent { interface CastsAttributes {} }
namespace Illuminate\\Database\\Eloquent { class Model {} }`,
    );
    const requires = Object.entries(files).map(([name, content]) => {
      writeFileSync(join(dir, name), content);
      return `require '${join(dir, name)}';`;
    });
    const run = spawnSync(
      "php",
      [
        "-d",
        "memory_limit=1G",
        "-r",
        `require '${join(dir, "stubs.php")}'; ${requires.join(" ")} $in = json_decode(stream_get_contents(STDIN), true); ${code}`,
      ],
      { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 1 << 28 },
    );
    if (run.status !== 0) throw new Error(run.stdout + run.stderr);
    return JSON.parse(run.stdout);
  } finally {
    rmSync(dir, { recursive: true });
  }
};

describe("a trimmed text on Filament", () => {
  it.each([
    ["Laravel API", {}],
    ["Strapi API", strapiStyle],
  ])("is trimmed by the form's input and by the model, whatever writes it (%s)", (_, options) => {
    const { at, holding } = generated(true, options);
    const model = at("app/Models/Note.php")!;
    for (const column of ["title", "summary", "contact"])
      expect(model).toContain(`'${column}' => \\App\\Casts\\TrimmedText::class`);
    expect(model).not.toContain("'plain' =>");
    expect(at(CAST)).toBeDefined();
    const forms = holding("TextInput::make('title')->trim()");
    expect(forms.length).toBeGreaterThan(0);
    const form = at(forms[0]!)!;
    expect(form).toContain("Textarea::make('summary')->trim()");
    expect(form).toContain("TextInput::make('contact')->trim()->email()");
    expect(form).not.toContain("TextInput::make('plain')->trim()");
    // A component's: embedded in the entry's own row, and in rows of its own.
    expect(model).toContain("'seo_heading' => \\App\\Casts\\TrimmedText::class");
    expect(form).toContain("TextInput::make('seo_heading')->trim()");
    expect(form).toContain("TextInput::make('label')->trim()");
    expect(holding("'label' => \\App\\Casts\\TrimmedText::class")).toHaveLength(1);
  });

  it("is trimmed on Strapi's tables too", () => {
    const { at, holding } = generated(true, strapiStorage);
    expect(at(CAST)).toBeDefined();
    expect(holding("'title' => \\App\\Casts\\TrimmedText::class")).toHaveLength(1);
    expect(at(VALIDATOR)).toContain("TrimmedText::of($value)");
    // A component's row is written past any model, so the text of one is trimmed as it is.
    expect(at("app/Models/Note.php")!.match(/'trim' => true/g)).toHaveLength(2);
    expect(at("app/Support/StrapiComponents.php")).toContain("TrimmedText::of($value)");
  });

  // Its stored key is trimmed, so one compared as it came would find no entry and make another.
  it.each([
    ["Laravel's layout", strapiStyle],
    ["Strapi's tables", strapiStorage],
  ])(
    "is trimmed where a PUT names its entry by one, ahead of the key's lock (%s)",
    (_, options) => {
      const controllers = (bundle: IrBundle) =>
        filamentAdapter
          .generate(bundle, { projectName: "p", ...options })
          .files.find(
            (f) => f.path === "app/Http/Controllers/Api/Generated/SensorApiController.php",
          )!.content;
      const trims = "$key = (string) \\App\\Casts\\TrimmedText::of($key);";
      const php = controllers(trimmedTextsBundle);
      expect(php).toContain(trims);
      expect(php.indexOf(trims)).toBeLessThan(php.indexOf("StrapiUpserts::serialize("));
      // A blank key is none, and would make an entry without one.
      const lines = php.split("\n").map((line) => line.trim());
      expect(lines.slice(lines.indexOf(trims) + 1).slice(0, 2)).toEqual([
        "if ($key === '') {",
        "abort(404);",
      ]);
      const plain = structuredClone(trimmedTextsBundle);
      for (const ct of plain.document.contentTypes)
        if (ct.name === "Sensor") for (const f of ct.fields) delete (f as { trim?: boolean }).trim;
      expect(controllers(plain)).not.toContain("TrimmedText");
    },
  );

  it("adds nothing to a project that states none", () => {
    for (const options of [{}, strapiStyle, strapiStorage]) {
      const { files, at } = generated(false, options);
      expect(at(CAST)).toBeUndefined();
      for (const file of files) expect(file.content).not.toContain("TrimmedText");
    }
  });

  it("keeps `trim` to a text when the Content-Type Builder changes a field's type", () => {
    const builder = "app/Support/ContentTypeBuilderSchema.php";
    const options = strapiStyle;
    expect(generated(true, options).at(builder)).toContain("unset($field['trim']);");
    expect(generated(false, options).at(builder)).not.toContain("trim']");
  });
});

describe.runIf(hasPhp)("trimmed by PHP", () => {
  const cast = generated(true, strapiStyle).at(CAST)!;

  it("keeps of each vector what every target keeps", () => {
    expect(
      php(
        { "cast.php": cast },
        "echo json_encode(array_map(\\App\\Casts\\TrimmedText::of(...), $in));",
        TRIM_VECTORS.map((v) => v.given),
      ),
    ).toEqual(TRIM_VECTORS.map((v) => v.kept));
  });

  it("takes off exactly the characters every target takes off", () => {
    const expected: number[] = [];
    for (let code = 0; code <= 0x10ffff; code++)
      if ((code < 0xd800 || code > 0xdfff) && trimmedText(`${String.fromCodePoint(code)}a`) === "a")
        expected.push(code);
    expect(expected).toHaveLength(65);
    expect(
      php(
        { "cast.php": cast },
        `$blank = [];
for ($c = 0; $c <= 0x10FFFF; $c++) {
    if ($c < 0xD800 || $c > 0xDFFF) {
        if (\\App\\Casts\\TrimmedText::of('a'.mb_chr($c)) === 'a') { $blank[] = $c; }
    }
}
echo json_encode($blank);`,
        null,
      ),
    ).toEqual(expected);
  });

  it("leaves a value that is no text, or no UTF-8, to the checks after it, and reads a long one", () => {
    expect(
      php(
        { "cast.php": cast },
        `$long = 'a'.str_repeat(' ', 200000);
echo json_encode([
    \\App\\Casts\\TrimmedText::of(5),
    \\App\\Casts\\TrimmedText::of(null),
    \\App\\Casts\\TrimmedText::of([' a ']),
    bin2hex(\\App\\Casts\\TrimmedText::of(" \\xff ")),
    \\App\\Casts\\TrimmedText::of($long) === 'a',
    \\App\\Casts\\TrimmedText::of($long.'b') === $long.'b',
    \\App\\Casts\\TrimmedText::of(str_repeat(' ', 2000000).'a') === 'a',
]);`,
        null,
      ),
    ).toEqual([5, null, [" a "], "20ff20", true, true, true]);
  });
});
