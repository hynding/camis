import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "./runtime-php";

export const ACCOUNT_LIMITS_PATH = "app/Support/CamisAccountLimits.php";

/** The limits an hour per account (#159), in every app that signs accounts in. */
export const accountLimitsFile = (): GeneratedFile => ({
  path: ACCOUNT_LIMITS_PATH,
  content: runtimePhp(new URL(`./php/${ACCOUNT_LIMITS_PATH}`, import.meta.url)),
});
