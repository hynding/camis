import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JSON_STORED_VECTORS } from "@camis/adapter-kernel";
import { filamentAdapter } from "../../generate";
import { jsonObjectsBundle } from "../__fixtures__/json-objects";

// A json field answers the JSON value it stored (issue #139). PHP decodes a JSON object to an
// array, where `{}` and `[]` are one empty array and an object whose keys run 0, 1, ... is a list:
// a write takes its json fields from the body as sent (StrapiJson::data), Eloquent stores them
// through JsonCast, which takes a change between two such values for a change, and an answer reads
// them from the stored text (StrapiJson::read).
const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const generated = filamentAdapter.generate(jsonObjectsBundle, {
  projectName: "boards",
  apiStyle: "strapi",
});
const content = (path: string): string =>
  generated.files.find((f) => f.path === path)?.content ?? "";

describe("json fields on the Strapi API style", () => {
  it("stores a json field through JsonCast, which compares the stored text", () => {
    expect(content("app/Models/Layout.php")).toContain("'value' => \\App\\Casts\\JsonCast::class,");
    expect(content("app/Casts/JsonCast.php")).toContain(
      "final class JsonCast implements CastsAttributes",
    );
  });

  it("names the path of every json field a write holds, items and zone members included", () => {
    const serializer = content("app/Http/Serializers/LayoutSerializer.php");
    expect(serializer).toContain(`    public const JSON = [
        ['value'],
        ['limits'],
        ['frame', 'settings'],
        ['frame', 'caps'],
        ['frame', 'tabs', '*', 'state'],
        ['panels', '*', 'settings'],
        ['panels', '*', 'caps'],
        ['panels', '*', 'tabs', '*', 'state'],
        ['blocks', ['__component' => 'shared.panel'], 'settings'],
        ['blocks', ['__component' => 'shared.panel'], 'caps'],
        ['blocks', ['__component' => 'shared.panel'], 'tabs', '*', 'state'],
    ];`);
  });

  it("answers a json field from its stored text, on the entry, an item and a zone's item", () => {
    const serializer = content("app/Http/Serializers/LayoutSerializer.php");
    expect(serializer).toContain("'value' => StrapiJson::read($m, 'value'),");
    expect(serializer).toContain("'settings' => StrapiJson::read($m, 'frame_settings'),");
    expect(serializer).toContain("'settings' => StrapiJson::read($c, 'settings'),");
    expect(serializer).toContain("'state' => StrapiJson::read($c2, 'state'),");
    expect(serializer).toContain("use App\\Support\\StrapiJson;");
  });

  it("Layout serializer golden (json fields on the entry, in components, items and a zone)", async () => {
    await expect(content("app/Http/Serializers/LayoutSerializer.php")).toMatchFileSnapshot(
      "../__golden__/strapi-api/LayoutSerializer.php",
    );
  });

  it("writes the json fields as the body sent them, on create and update", () => {
    const controller = content("app/Http/Controllers/Api/Generated/LayoutApiController.php");
    expect(
      controller.match(
        /LayoutSerializer::fromWire\(StrapiJson::data\(\$request, LayoutSerializer::JSON\)\)/g,
      ),
    ).toHaveLength(2);
    expect(controller).not.toContain("fromWire((array) $request->input('data', []))");
    const board = content("app/Http/Controllers/Api/Generated/BoardApiController.php");
    expect(board).toContain(
      "BoardSerializer::fromWire(StrapiJson::data($request, BoardSerializer::JSON))",
    );
  });

  it("leaves a type without json fields reading its body as before", () => {
    const plain = filamentAdapter.generate(
      {
        ...jsonObjectsBundle,
        document: {
          ...jsonObjectsBundle.document,
          contentTypes: jsonObjectsBundle.document.contentTypes.map((ct) => ({
            ...ct,
            fields: ct.fields.filter(
              (f) => f.type !== "json" && f.type !== "component" && f.type !== "dynamicZone",
            ),
          })),
          components: [],
        },
      },
      { projectName: "boards", apiStyle: "strapi" },
    );
    const controller =
      plain.files.find(
        (f) => f.path === "app/Http/Controllers/Api/Generated/LayoutApiController.php",
      )?.content ?? "";
    expect(controller).toContain("LayoutSerializer::fromWire((array) $request->input('data', []))");
    expect(
      plain.files.find((f) => f.path === "app/Http/Serializers/LayoutSerializer.php")?.content,
    ).not.toContain("public const JSON");
  });

  it("copies a version's columns as stored, so publishing writes a json field once, not as a string", () => {
    expect(content("app/Support/StrapiDocuments.php")).toContain("$to->setRawAttributes(");
  });

  describe.skipIf(!hasPhp())("StrapiJson, run by PHP", () => {
    let dir = "";
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "camis-strapi-json-"));
      writeFileSync(join(dir, "StrapiJson.php"), content("app/Support/StrapiJson.php"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const php = (script: string, input = ""): string =>
      execFileSync("php", ["-r", `require '${join(dir, "StrapiJson.php")}'; ${script}`], {
        encoding: "utf8",
        input,
      });

    const TEXTS = [
      "{}",
      "[]",
      '{"z":1,"modules":{},"a":{"y":{},"b":2}}',
      '{"items":[],"more":{"list":[]}}',
      '[{},[],{"a":[]},[{}],"s",1,1.5,true,null]',
      '{"0":"a","1":"b"}',
      '{"1":"b","0":"a"}',
      '[{"0":{}},{"1":"b","0":"a"}]',
      '{"a":{"b":{"c":{"d":{"e":{}}}}},"f":[[[{}]]],"g":[[[]]]}',
      '{"path":"a/b","name":"\\u00e9"}',
      '"text"',
      "42",
      "null",
    ];

    // Decoded with its objects as objects, PHP encodes a value back as it was written.
    it("decodes stored text to a value that encodes back to the same text", () => {
      const out = php(
        `$pairs = []; foreach (json_decode(stream_get_contents(STDIN)) as $text) { $pairs[] = [json_encode(App\\Support\\StrapiJson::decode($text)), json_encode(json_decode($text))]; } echo json_encode($pairs);`,
        JSON.stringify(TEXTS),
      );
      const pairs = JSON.parse(out) as [string, string][];
      expect(pairs).toHaveLength(TEXTS.length);
      for (const [i, [kept, objects]] of pairs.entries()) expect(kept, TEXTS[i]).toBe(objects);
    }, 20_000);

    // The shared vectors: a number past a double is stored as null, as Strapi (and the Express
    // target) stores it, where it sits; a write never fails on it.
    it("stores what the shared vectors store", () => {
      const out = php(
        `$out = []; foreach (json_decode(stream_get_contents(STDIN), true) as ['json' => $text]) { $out[] = json_encode(App\\Support\\StrapiJson::restore(['v' => json_decode($text, true)], json_decode('{"v":'.$text.'}'), [['v']])['v'], JSON_THROW_ON_ERROR); } echo json_encode($out);`,
        JSON.stringify(JSON_STORED_VECTORS),
      );
      expect(JSON.parse(out)).toEqual(JSON_STORED_VECTORS.map(({ stored }) => stored));
    }, 20_000);

    it("restores the json fields at the paths named, and nothing else", () => {
      const sent = JSON.stringify({
        value: {},
        frame: { settings: { a: {} }, tabs: [{ state: { 0: "x" } }] },
        other: {},
        blocks: [
          { __component: "shared.panel", settings: [] },
          { __component: "shared.other", settings: {} },
        ],
      });
      const out = php(
        `$sent = json_decode('${sent}'); $data = json_decode('${sent}', true);
        echo json_encode(App\\Support\\StrapiJson::restore($data, $sent, [['value'], ['frame', 'settings'], ['frame', 'tabs', '*', 'state'], ['blocks', ['__component' => 'shared.panel'], 'settings'], ['missing', 'value']]));`,
      );
      expect(out).toBe(
        '{"value":{},"frame":{"settings":{"a":{}},"tabs":[{"state":{"0":"x"}}]},"other":[],"blocks":[{"__component":"shared.panel","settings":[]},{"__component":"shared.other","settings":[]}]}',
      );
    }, 20_000);
  });
});
