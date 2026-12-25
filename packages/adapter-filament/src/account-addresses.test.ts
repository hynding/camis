import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EMAIL_ADDRESS_VECTORS } from "@camis/adapter-kernel";
import { ACCOUNT_ADDRESSES_PATH } from "./account-addresses";
import { filamentAdapter } from "./generate";
import { strapiApiBundle } from "./strapi-api/__fixtures__/strapi-api";
import { storageBundle } from "./strapi-api/storage/__fixtures__/storage";

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

// AccountAddressesTest sends them to the running app.
describe("the addresses an account may be given (#159)", () => {
  it.skipIf(!hasPhp())("are those of the shared vectors", () => {
    const source = fileURLToPath(new URL(`./php/${ACCOUNT_ADDRESSES_PATH}`, import.meta.url));
    const out = execFileSync(
      "php",
      [
        "-r",
        `require ${JSON.stringify(source)}; echo json_encode(array_map([App\\Support\\CamisAccountAddresses::class, 'stored'], json_decode(stream_get_contents(STDIN))));`,
      ],
      { encoding: "utf8", input: JSON.stringify(EMAIL_ADDRESS_VECTORS.map((v) => v.address)) },
    );
    expect(JSON.parse(out)).toEqual(EMAIL_ADDRESS_VECTORS.map((v) => v.stored));
  });

  it.each([
    [
      "the Strapi API",
      strapiApiBundle,
      { apiStyle: "strapi" as const },
      [
        "app/Http/Controllers/Auth/AuthController.php",
        "app/Filament/Resources/Users/UserResource.php",
      ],
    ],
    [
      "the Strapi storage layout",
      storageBundle,
      { apiStyle: "strapi" as const, storageLayout: "strapi" as const },
      ["app/Http/Controllers/Auth/AuthController.php"],
    ],
  ])("are what %s registers", (_, bundle, options, checked) => {
    const { files } = filamentAdapter.generate(bundle, { projectName: "app", ...options });
    const content = (path: string): string => files.find((f) => f.path === path)?.content ?? "";
    expect(content(ACCOUNT_ADDRESSES_PATH)).toContain("@camis:generated");
    for (const path of checked)
      expect(content(path), path).toMatch(/CamisAccountAddresses::|'address'/);
  });
});
