import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "./runtime-php";

export const ACCOUNT_ADDRESSES_PATH = "app/Support/CamisAccountAddresses.php";

/** The addresses an account may be given (#159), in every app that registers accounts. */
export const accountAddressesFile = (): GeneratedFile => ({
  path: ACCOUNT_ADDRESSES_PATH,
  content: runtimePhp(new URL(`./php/${ACCOUNT_ADDRESSES_PATH}`, import.meta.url)),
});
