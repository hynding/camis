import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { emitField } from "./fields";
import { filamentAdapter } from "./generate";

// A field the server issues (an API key) and no client sets or changes (#131): Strapi refuses it in
// a content API body (Invalid key), the Laravel API style takes no value for it, and the admin form
// shows it without letting an editor change it.
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Client",
        kind: "collection",
        fields: [
          { type: "string", name: "name", required: true },
          { type: "string", name: "apiKey", required: true, writable: false },
        ],
      },
    ],
    components: [],
  },
  roles: [],
};

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

describe("a field the server owns", () => {
  it("is shown in the admin form but never taken from it, and not required there", () => {
    const form = emitField({
      type: "string",
      name: "apiKey",
      required: true,
      writable: false,
    }).formComponent;
    expect(form).toContain("->disabled()->dehydrated(false)");
    expect(form).not.toContain("->required()");
    expect(emitField({ type: "string", name: "name" }).formComponent).not.toContain("disabled");
  });

  it("is left out of what the Laravel API style takes from a request", () => {
    const controller = filamentAdapter
      .generate(bundle, { projectName: "keys" })
      .files.find((f) => f.path === "app/Http/Controllers/Api/ClientApiController.php")!.content;
    expect(controller).toContain("private const FIELDS = ['name'];");
  });

  it("is marked unwritable in the Strapi API style's rules, on both storage layouts", () => {
    for (const storageLayout of ["laravel", "strapi"] as const) {
      const controller = filamentAdapter
        .generate(bundle, { projectName: "keys", apiStyle: "strapi", storageLayout })
        .files.find(
          (f) => f.path === "app/Http/Controllers/Api/Generated/ClientApiController.php",
        )!.content;
      expect(controller).toContain("'apiKey' => ['type' => 'string', 'writable' => false],");
    }
  });

  it.runIf(hasPhp())(
    "is refused in a Strapi API body as Strapi refuses it, and not required of a creation",
    () => {
      const files = filamentAdapter.generate(bundle, {
        projectName: "keys",
        apiStyle: "strapi",
      }).files;
      const read = (path: string) => files.find((f) => f.path === path)!.content;
      const dir = mkdtempSync(join(tmpdir(), "camis-writable-"));
      try {
        writeFileSync(join(dir, "StrapiValidator.php"), read("app/Support/StrapiValidator.php"));
        writeFileSync(join(dir, "StrapiError.php"), read("app/Support/StrapiError.php"));
        writeFileSync(
          join(dir, "run.php"),
          `<?php
function config(string $key, mixed $default = null): mixed { return $default; }
require __DIR__.'/StrapiError.php';
require __DIR__.'/StrapiValidator.php';
use App\\Support\\StrapiError;
use App\\Support\\StrapiValidator;
$rules = ['name' => ['type' => 'string', 'required' => true], 'apiKey' => ['type' => 'string', 'required' => true, 'writable' => false]];
$out = [];
foreach ([[['name' => 'a', 'apiKey' => 'mine'], true], [['apiKey' => 'mine'], false], [['name' => 'a'], true]] as [$data, $creating]) {
    try {
        StrapiValidator::validate($data, $rules, creating: $creating);
        $out[] = 'ok';
    } catch (StrapiError $e) {
        $out[] = [$e->status, $e->name, $e->getMessage(), $e->details];
    }
}
echo json_encode($out);
`,
        );
        const refused = [
          400,
          "ValidationError",
          "Invalid key apiKey",
          { key: "apiKey", path: "apiKey", source: "body" },
        ];
        expect(
          JSON.parse(
            execFileSync("php", [join(dir, "run.php")], { encoding: "utf8" }),
          ) as unknown[],
        ).toEqual([refused, refused, "ok"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
