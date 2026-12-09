import { runtimePhp } from "../../runtime-php";

export const JSON_PATH = "app/Support/StrapiJson.php";

/** A json field's value as the body sent it and as its column stores it, `{}` kept apart from `[]`. */
export const emitStrapiJson = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiJson.php", import.meta.url));
