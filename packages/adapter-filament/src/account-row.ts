import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "./runtime-php";

const ACCOUNT_ROW_PATH = "app/Support/CamisAccountRow.php";

/** How an account's row is held (#159), for either storage layout of the Strapi API style. */
export const accountRowFile = (): GeneratedFile => ({
  path: ACCOUNT_ROW_PATH,
  content: runtimePhp(new URL(`./php/${ACCOUNT_ROW_PATH}`, import.meta.url)),
});
