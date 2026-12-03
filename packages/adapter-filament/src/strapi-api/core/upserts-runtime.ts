import type { ContentType } from "@camis/ir-schema";
import { runtimePhp } from "../../runtime-php";

export const UPSERTS_PATH = "app/Support/StrapiUpserts.php";

/** Whether a type's PUT may create its entry, and so takes its key's lock in StrapiUpserts. */
export const upserts = (ct: ContentType): boolean => ct.options?.upsertBy !== undefined;

/** One write of a key at a time, for a PUT that creates its entry when none has the key. */
export const emitStrapiUpserts = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiUpserts.php", import.meta.url));
