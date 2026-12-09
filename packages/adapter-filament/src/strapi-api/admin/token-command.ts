import { runtimePhp } from "../../runtime-php";

/** `php artisan camis:token`: an API token made or rotated from a script (StrapiApiTokens). */
export const TOKEN_COMMAND_PATH = "app/Console/Commands/CamisToken.php";

export const emitCamisTokenCommand = (): string =>
  runtimePhp(new URL("./php/app/Console/Commands/CamisToken.php", import.meta.url));
