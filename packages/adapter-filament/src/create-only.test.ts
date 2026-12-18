import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { emitField } from "./fields";
import { filamentAdapter } from "./generate";

// A field a client gives when it creates the entry and never changes (#100, writable: "create"):
// the Strapi API style refuses it in an update's body as it refuses a field the server owns
// (Invalid key), the Laravel API style takes it on a create and never on an update, and the admin
// form asks for it on create and shows it, unchangeable, on edit.
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Device",
        kind: "collection",
        fields: [
          { type: "string", name: "name", required: true },
          { type: "string", name: "serial", required: true, writable: "create" },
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

describe("a field writable only on create", () => {
  it("is asked for on create and shown, unchangeable and not saved, on edit in the admin form", () => {
    const form = emitField({
      type: "string",
      name: "serial",
      required: true,
      writable: "create",
    }).formComponent;
    expect(form).toContain("->required(fn (string $operation): bool => $operation === 'create')");
    expect(form).toContain(
      "->disabled(fn (string $operation): bool => $operation !== 'create')->dehydrated(fn (string $operation): bool => $operation === 'create')",
    );
    expect(form).not.toContain("->required()");
  });

  it("is taken by the Laravel API style's create and never by its update", () => {
    const controller = filamentAdapter
      .generate(bundle, { projectName: "devices" })
      .files.find((f) => f.path === "app/Http/Controllers/Api/DeviceApiController.php")!.content;
    expect(controller).toContain("private const FIELDS = ['name', 'serial'];");
    expect(controller).toContain("private const UPDATE_FIELDS = ['name'];");
    const update = controller.slice(controller.indexOf("public function update("));
    expect(update.slice(0, update.indexOf("\n    }\n"))).toContain(
      "$request->only(self::UPDATE_FIELDS)",
    );
  });

  it("is marked writable on create in the Strapi API style's rules, on both storage layouts", () => {
    for (const storageLayout of ["laravel", "strapi"] as const) {
      const controller = filamentAdapter
        .generate(bundle, { projectName: "devices", apiStyle: "strapi", storageLayout })
        .files.find(
          (f) => f.path === "app/Http/Controllers/Api/Generated/DeviceApiController.php",
        )!.content;
      expect(controller).toContain(
        "'serial' => ['type' => 'string', 'required' => true, 'writable' => 'create'],",
      );
    }
  });

  it("is reported where the MCP server's update tool can still change it", () => {
    const gaps = filamentAdapter
      .generate(bundle, { projectName: "devices", apiStyle: "strapi" })
      .gaps.gaps.filter((g) => g.feature === "createOnlyField");
    expect(gaps.map((g) => [g.severity, g.location])).toEqual([
      ["downgrade", { contentType: "Device", field: "serial" }],
    ]);
  });

  it.runIf(hasPhp())(
    "is taken by a Strapi API create and refused in an update's body as Strapi refuses an unwritable key",
    () => {
      const files = filamentAdapter.generate(bundle, {
        projectName: "devices",
        apiStyle: "strapi",
      }).files;
      const read = (path: string) => files.find((f) => f.path === path)!.content;
      const dir = mkdtempSync(join(tmpdir(), "camis-create-only-"));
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
$rules = ['name' => ['type' => 'string', 'required' => true], 'serial' => ['type' => 'string', 'required' => true, 'writable' => 'create']];
$out = [];
foreach ([[['name' => 'a', 'serial' => 'S1'], true], [['name' => 'a'], true], [['serial' => 'S2'], false], [['name' => 'b'], false]] as [$data, $creating]) {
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
        const out = JSON.parse(
          execFileSync("php", [join(dir, "run.php")], { encoding: "utf8" }),
        ) as unknown[];
        expect(out[0]).toBe("ok");
        // A creation must give it, as any required field.
        expect((out[1] as unknown[])[2]).toBe("serial must be defined.");
        expect(out[2]).toEqual([
          400,
          "ValidationError",
          "Invalid key serial",
          { key: "serial", path: "serial", source: "body" },
        ]);
        expect(out[3]).toBe("ok");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
