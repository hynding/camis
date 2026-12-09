import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { catalog } from "../../__fixtures__/catalog";
import { forStrapiApiStyle } from "../../__fixtures__/strapi-api-style";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { emitCamisTokenCommand, TOKEN_COMMAND_PATH } from "./token-command";

// `php artisan camis:token`: a deployment makes or rotates an API token from a script, without the
// admin panel, and captures its key from stdout. Its behaviour runs in ProductionSettingsTest.php.
describe("camis:token", () => {
  const php = emitCamisTokenCommand();

  it("is emitted with API tokens, and not for a project without roles", () => {
    const secured = filamentAdapter.generate(strapiApiBundle, {
      projectName: "oyl",
      apiStyle: "strapi",
    });
    expect(secured.files.find((f) => f.path === TOKEN_COMMAND_PATH)?.content).toBe(php);
    const open = filamentAdapter.generate(forStrapiApiStyle(catalog), {
      projectName: "blog",
      apiStyle: "strapi",
    });
    expect(open.files.map((f) => f.path)).not.toContain(TOKEN_COMMAND_PATH);
    expect(php).toContain("@camis:generated");
  });

  it("takes the admin's settings, and no role, which a token does not have", () => {
    for (const option of [
      "{name ",
      "{--type= ",
      "{--permissions= ",
      "{--lifespan= ",
      "{--description= ",
      "{--regenerate ",
    ])
      expect(php).toContain(option);
    expect(php).not.toContain("--role");
  });

  // The same row, hash and encrypted copy as the admin's API Tokens page makes.
  it("makes and rotates the token as the admin does", () => {
    expect(php).toContain("StrapiApiTokens::create(");
    expect(php).toContain("StrapiApiTokens::regenerate(");
  });

  // The migration's name and description are 255-character strings, which MySQL and PostgreSQL
  // refuse beyond: the command says so before it writes anything.
  it("refuses a name or description longer than its column", () => {
    expect(php).toContain("private const MAX_LENGTH = 255;");
    expect(php).toContain("mb_strlen($value) > self::MAX_LENGTH");
  });

  it("checks each action against those a custom token can be given", () => {
    expect(php).toContain("StrapiApiTokens::actions()");
  });

  it("prints the key alone on stdout, even with --quiet, and every message on stderr", () => {
    expect(php).toContain("OutputInterface::VERBOSITY_QUIET");
    expect(php).toContain("getErrorStyle()");
  });
});
