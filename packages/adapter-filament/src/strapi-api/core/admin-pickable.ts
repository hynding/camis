import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "../../runtime-php";

export const ADMIN_PICKABLE_PATH = "app/Support/AdminPickable.php";

/** What the admin's pickers offer of the types an admin role reads under a condition, if any. */
export const emitAdminPickable = (adminScoped: ReadonlySet<string>): GeneratedFile[] =>
  adminScoped.size === 0
    ? []
    : [
        {
          path: ADMIN_PICKABLE_PATH,
          content: runtimePhp(new URL(`./php/${ADMIN_PICKABLE_PATH}`, import.meta.url)),
        },
      ];
