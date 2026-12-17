import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { authorRoleBundle } from "../__fixtures__/author-role";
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
    expect(controller).toContain("'code' => ['type' => 'string', 'regex' => '^[A-Z]{3}-\\\\d+$'],");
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
