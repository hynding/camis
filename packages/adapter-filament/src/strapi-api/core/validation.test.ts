import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JSON_BYTES_VECTORS } from "@camis/adapter-kernel";
import { filamentAdapter } from "../../generate";
import { emitStrapiValidator } from "./validation-runtime";
import { authorRoleBundle } from "../__fixtures__/author-role";
import { jsonObjectsBundle } from "../__fixtures__/json-objects";
import { nullClearsBundle } from "../__fixtures__/null-clears";
import { strapiApiBundle } from "../__fixtures__/strapi-api";

// Strapi's entity validator on REST and GraphQL writes. validation-vectors.json, recorded from
// strapi-php, is the behaviour: each message, the order errors come in, and what a draft skips.
const result = filamentAdapter.generate(strapiApiBundle, {
  projectName: "oyl",
  apiStyle: "strapi",
});
const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
const controller = content("app/Http/Controllers/Api/Generated/SubmissionApiController.php");
const method = (name: string) =>
  controller.slice(
    controller.indexOf(`public function ${name}(`),
    controller.indexOf("\n    }\n", controller.indexOf(`public function ${name}(`)),
  );

describe("entity validation", () => {
  it("checks each written field against its Strapi attribute, a component's by their path", () => {
    expect(controller).toContain(
      "'title' => ['type' => 'string', 'required' => true, 'minLength' => 3, 'maxLength' => 20],",
    );
    expect(controller).toContain(
      "'code' => ['type' => 'string', 'regex' => '^[A-Z]{3}-\\\\d+$', 'pcre' => '^[A-Z]{3}-[0-9]+$'],",
    );
    expect(controller).toContain(
      "'kind' => ['type' => 'enumeration', 'enum' => ['alpha', 'beta']],",
    );
    expect(controller).toContain("'rating' => ['type' => 'integer', 'min' => 1, 'max' => 5],");
    expect(controller).toMatch(
      /'lines' => \[\n\s+'type' => 'component',\n\s+'repeatable' => true,\n\s+'fields' => \[\n\s+'label' => \['type' => 'string', 'required' => true\],/,
    );
  });

  // Strapi's required single component is notNull on an update and notNil on a create, but on a
  // draft, which StrapiValidator::component reads from the rule (NullClearsTest).
  it("marks a required single component required, and an optional one not", () => {
    const brandKit = filamentAdapter
      .generate(nullClearsBundle, { projectName: "brand", apiStyle: "strapi" })
      .files.find(
        (f) => f.path === "app/Http/Controllers/Api/Generated/BrandKitApiController.php",
      )?.content;
    expect(brandKit).toMatch(
      /'identity' => \[\n\s+'type' => 'component',\n\s+'repeatable' => false,\n\s+'required' => true,\n\s+'fields' => \[/,
    );
    expect(brandKit).toMatch(
      /'seo' => \[\n\s+'type' => 'component',\n\s+'repeatable' => false,\n\s+'fields' => \[/,
    );
  });

  it("validates a write before it is stored: a create as a creation, an update as an update", () => {
    const store = method("store");
    expect(store.indexOf("StrapiValidator::validate(")).toBeGreaterThan(-1);
    expect(store.indexOf("StrapiValidator::validate(")).toBeLessThan(store.indexOf("fromWire"));
    expect(store).toContain("self::RULES, creating: true");
    const update = method("update");
    expect(update.indexOf("StrapiValidator::validate(")).toBeLessThan(update.indexOf("->save()"));
    expect(update).toContain("self::RULES, creating: false");
  });

  it("skips what Strapi skips for a draft", () => {
    const post = content("app/Http/Controllers/Api/Generated/PostApiController.php");
    expect(post).toContain("draft: StrapiDocuments::draftOnly($request->query())");
  });

  it("checks a unique field (a uid always is) against its column, a repeatable's against its items' table", () => {
    const ticket = content("app/Http/Controllers/Api/Generated/TicketApiController.php");
    expect(ticket).toContain(
      "'serial' => ['type' => 'string', 'unique' => ['column' => 'serial']],",
    );
    expect(ticket).toContain("'slug' => ['type' => 'uid', 'unique' => ['column' => 'slug']],");
    expect(ticket).toContain("'seat' => ['type' => 'integer', 'unique' => ['column' => 'seat']],");
    expect(ticket).toMatch(
      /'codes' => \[\n\s+'type' => 'component',\n\s+'repeatable' => true,\n\s+'fields' => \[\n\s+'value' => \['type' => 'string', 'unique' => \['relation' => '\w+', 'column' => 'value'\]\],/,
    );
    // A field without a unique constraint carries none.
    expect(ticket).toContain("'body' => ['type' => 'blocks'],");
    expect(controller).toContain(
      "'title' => ['type' => 'string', 'required' => true, 'minLength' => 3, 'maxLength' => 20],",
    );
  });

  it("checks a unique value among the other documents' published rows, the written one left out", () => {
    const ticket = content("app/Http/Controllers/Api/Generated/TicketApiController.php");
    const store = ticket.slice(ticket.indexOf("public function store("));
    expect(store).toContain("unique: fn (): Builder => $this->others($request, null)");
    const update = ticket.slice(ticket.indexOf("public function update("));
    expect(update).toContain("unique: fn (): Builder => $this->others($request, $key)");
    expect(ticket).toContain(
      "return Ticket::query()->when($key !== null, fn (Builder $q) => $q->where(self::KEY, '!=', $key));",
    );
    // A type without a unique field needs no others().
    expect(content("app/Http/Controllers/Api/Generated/GenreApiController.php")).not.toContain(
      "function others(",
    );
  });

  it("checks a required relation and file by whether the write keeps one, as strictRelations does", () => {
    const ticket = content("app/Http/Controllers/Api/Generated/TicketApiController.php");
    expect(ticket).toContain(
      "'venue' => ['type' => 'relation', 'required' => true, 'toOne' => true],",
    );
    expect(ticket).toContain(
      "'badge' => ['type' => 'media', 'required' => true, 'toOne' => true],",
    );
    expect(content("config/camis.php")).toContain(
      "'strict_relations' => (bool) env('CAMIS_STRICT_RELATIONS', true),",
    );
  });

  // A grant's assign fills the field from the session, and the client's own value for it is
  // never taken: a rule for it would refuse every write that leaves it out, which is every write a
  // client should make. The author-role fixture's Profile has a required owner its grant assigns.
  it("leaves a field the grant assigns out of the rules, and never takes the client's value", () => {
    const profile =
      filamentAdapter
        .generate(authorRoleBundle, { projectName: "oyl", apiStyle: "strapi" })
        .files.find((f) => f.path === "app/Http/Controllers/Api/Generated/ProfileApiController.php")
        ?.content ?? "";
    expect(profile).toContain("'displayName' => ['type' => 'string', 'required' => true],");
    expect(profile).not.toContain("'owner' => ['type' => 'relation'");
    expect(profile).toContain("assigned: ['owner']");
    const store = profile.slice(profile.indexOf("public function store("));
    expect(store.indexOf("$m->owner_id = $request->user()?->id;")).toBeGreaterThan(
      store.indexOf("new Profile($wire['columns'])"),
    );
  });

  it("checks a blocks field's document tree", () => {
    const ticket = content("app/Http/Controllers/Api/Generated/TicketApiController.php");
    expect(ticket).toContain("'body' => ['type' => 'blocks'],");
  });

  it("bounds a json field stating maxBytes, a component's too", () => {
    const layout = filamentAdapter
      .generate(jsonObjectsBundle, { projectName: "boards", apiStyle: "strapi" })
      .files.find(
        (f) => f.path === "app/Http/Controllers/Api/Generated/LayoutApiController.php",
      )?.content;
    expect(layout).toContain("'limits' => ['type' => 'json', 'maxBytes' => 32],");
    expect(layout).toContain("'caps' => ['type' => 'json', 'maxBytes' => 32],");
    expect(layout).toContain("'value' => ['type' => 'json'],");
  });

  // yup's oneOf([...enum, null]) prints null as an empty string (strapi-php fixed its copy in #17).
  it("ends an enumeration's allowed values with an empty string, as Strapi does", () => {
    expect(content("app/Support/StrapiValidator.php")).toContain(
      "implode(', ', [...$rule['enum'], ''])",
    );
  });

  it("ships the validator", async () => {
    expect(content("app/Support/StrapiValidator.php")).toContain("final class StrapiValidator");
    await expect(content("app/Support/StrapiValidator.php")).toMatchFileSnapshot(
      "../__golden__/strapi-api/StrapiValidator.php",
    );
  });
});

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

// A json field's maxBytes counts its value's JSON as the Express target does: UTF-8, no escaped
// slash, non-ASCII character or line terminator, which JavaScript's JSON.stringify writes as is.
describe.runIf(hasPhp())("a json field's maxBytes under PHP, as JavaScript counts it", () => {
  it("refuses a value whose JSON takes more bytes than its bound, and only that", () => {
    const dir = mkdtempSync(join(tmpdir(), "camis-json-bytes-"));
    try {
      writeFileSync(join(dir, "StrapiValidator.php"), content("app/Support/StrapiValidator.php"));
      writeFileSync(
        join(dir, "run.php"),
        `<?php
require __DIR__.'/StrapiValidator.php';
$json = new ReflectionMethod(App\\Support\\StrapiValidator::class, 'json');
$out = [];
foreach (json_decode($argv[1], true) as [$value, $max]) {
    $out[] = $json->invoke(null, $value, ['type' => 'json', 'maxBytes' => $max], ['limits']);
}
echo json_encode($out);
`,
      );
      const cases: [unknown, number][] = [
        [{ a: "éééé" }, 16],
        [{ a: "ééééé" }, 16],
        [{ u: "a/b" }, 11],
        [{ u: "a/b" }, 10],
        [{ l: "\u2028" }, 10],
        [{ l: "\u2028" }, 9],
        [["😀"], 8],
        [["😀"], 7],
        ["text", 6],
        [42, 1],
      ];
      const seen = JSON.parse(
        execFileSync("php", [join(dir, "run.php"), JSON.stringify(cases)], { encoding: "utf8" }),
      ) as unknown[][];
      expect(seen.map((errors) => errors.length > 0)).toEqual(
        cases.map(([value, max]) => Buffer.byteLength(JSON.stringify(value), "utf8") > max),
      );
      expect(seen[1]).toEqual([
        {
          path: ["limits"],
          message: "limits must be at most 16 bytes as JSON",
          name: "ValidationError",
          value: { a: "ééééé" },
        },
      ]);
      // The shared vectors, each decoded by PHP from its own JSON text with its objects kept, as the
      // validator reads a json field from the body sent (so 10.0 is a float, and {"0":..} an
      // object), counted as the Express target counts them: within its bytes, not one fewer.
      writeFileSync(
        join(dir, "vectors.php"),
        `<?php
require __DIR__.'/StrapiValidator.php';
$json = new ReflectionMethod(App\\Support\\StrapiValidator::class, 'json');
$out = [];
foreach (json_decode($argv[1], true) as ['json' => $text, 'bytes' => $bytes]) {
    $value = json_decode($text, false, 512, JSON_THROW_ON_ERROR);
    $rule = fn (int $max): array => ['type' => 'json', 'maxBytes' => $max];
    $out[] = [$text, count($json->invoke(null, $value, $rule($bytes), ['v'])), count($json->invoke(null, $value, $rule($bytes - 1), ['v']))];
}
echo json_encode($out);
`,
      );
      // php.ini's serialize_precision, which json_encode writes a float by, has no say.
      for (const ini of [[], ["-d", "serialize_precision=17"]]) {
        const counted = JSON.parse(
          execFileSync(
            "php",
            [...ini, join(dir, "vectors.php"), JSON.stringify(JSON_BYTES_VECTORS)],
            { encoding: "utf8" },
          ),
        ) as [string, number, number][];
        expect(counted).toEqual(JSON_BYTES_VECTORS.map(({ json }) => [json, 0, 1]));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The rule the Strapi-style API holds a string to, and what the project ships to read it. */
const withPattern = (pattern: string, storage?: "strapi") => {
  const { files, gaps } = filamentAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          {
            kind: "collection",
            name: "Part",
            names: { plural: "parts" },
            fields: [{ type: "string", name: "code", pattern }],
          },
        ],
        components: [],
      },
      roles: [],
    },
    { projectName: "p", apiStyle: "strapi", ...(storage ? { storageLayout: storage } : {}) },
  );
  const at = (path: string) => files.find((f) => f.path === path)!.content;
  return {
    rule: /'code' => (\[[^\n]*\]),/.exec(
      at("app/Http/Controllers/Api/Generated/PartApiController.php"),
    )![1]!,
    validator: at("app/Support/StrapiValidator.php"),
    gaps: gaps.gaps.filter((gap) => gap.feature === "patternSurrogate"),
  };
};

describe("a pattern PCRE reads otherwise than JavaScript", () => {
  it("leaves the rule and the validator of a project without one as they were", () => {
    const { rule, validator } = withPattern("^[A-Z]{3}$");
    expect(rule).toBe("['type' => 'string', 'regex' => '^[A-Z]{3}$']");
    expect(validator).toBe(emitStrapiValidator());
  });

  it.each([undefined, "strapi" as const])("is written apart for PHP (storage: %s)", (storage) => {
    const { rule, validator, gaps } = withPattern("^\\w+$", storage);
    expect(rule).toBe("['type' => 'string', 'regex' => '^\\\\w+$', 'pcre' => '^[A-Za-z0-9_]+$']");
    expect(validator).toBe(emitStrapiValidator({ pcre: true }));
    expect(validator).toContain("self::matches($rule['pcre'] ?? $rule['regex'], $value)");
    expect(gaps).toEqual([]);
  });

  it("is named in a refusal as Strapi names it", () => {
    expect(withPattern("^😀+$").rule).toBe(
      "['type' => 'string', 'regex' => '^(?:\\\\uD83D\\\\uDE00)+$', 'pcre' => '^😀+$']",
    );
  });

  it("is an error naming its field when it names half of a character", () => {
    expect(withPattern("[\\ud800-\\udbff]").gaps).toMatchObject([
      { severity: "error", location: { contentType: "Part", field: "code" } },
    ]);
  });
});

// PCRE's `$` matches before a final newline unless the pattern is anchored with D; JavaScript's
// does not, so without it a value the Strapi target refuses passes on strapi-php (#131).
describe.runIf(hasPhp())("a pattern under PHP, as JavaScript reads it", () => {
  it("refuses a value that ends with a newline after what the pattern matches", () => {
    const dir = mkdtempSync(join(tmpdir(), "camis-pattern-"));
    try {
      writeFileSync(join(dir, "StrapiValidator.php"), content("app/Support/StrapiValidator.php"));
      writeFileSync(
        join(dir, "run.php"),
        `<?php
require __DIR__.'/StrapiValidator.php';
$matches = new ReflectionMethod(App\\Support\\StrapiValidator::class, 'matches');
$out = [];
foreach (json_decode($argv[1], true) as [$pattern, $value]) {
    $out[] = $matches->invoke(null, $pattern, $value);
}
$email = (new ReflectionClassConstant(App\\Support\\StrapiValidator::class, 'EMAIL'))->getValue();
$out[] = preg_match($email, 'someone@example.com') === 1;
$out[] = preg_match($email, "someone@example.com\\n") === 1;
echo json_encode($out);
`,
      );
      const cases: [string, string][] = [
        ["^https://[a-z.]+$", "https://a.example.com"],
        ["^https://[a-z.]+$", "https://a.example.com\n"],
        ["^[A-Z]{3}-\\d+$", "ABC-12\n"],
        ["[0-9]$", "a1\n"],
        ["^a$", "a"],
      ];
      const seen = JSON.parse(
        execFileSync("php", [join(dir, "run.php"), JSON.stringify(cases)], { encoding: "utf8" }),
      ) as boolean[];
      expect(seen.slice(0, cases.length)).toEqual(
        cases.map(([pattern, value]) => new RegExp(pattern, "u").test(value)),
      );
      // The email check too, as yup's regex reads it.
      expect(seen).toEqual([true, false, false, false, true, true, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
