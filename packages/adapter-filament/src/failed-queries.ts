import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "./runtime-php";

export const FAILED_QUERIES_PATH = "app/Support/CamisFailedQueries.php";

/** What reports a failed query without its values (#159), in every app. */
export const failedQueriesFile = (): GeneratedFile => ({
  path: FAILED_QUERIES_PATH,
  content: runtimePhp(new URL(`./php/${FAILED_QUERIES_PATH}`, import.meta.url)),
});
