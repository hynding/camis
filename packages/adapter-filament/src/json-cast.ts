import type { GeneratedFile } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import { hasJsonFields } from "./json-editor";
import { runtimePhp } from "./runtime-php";

export const JSON_CAST_PATH = "app/Casts/JsonCast.php";

/**
 * The cast a json field's column is stored through (see `emitField`), on either API style and
 * storage layout: emitted only for a project with a json field.
 */
export const jsonCastFiles = (doc: IrDocument): GeneratedFile[] =>
  hasJsonFields(doc)
    ? [
        {
          path: JSON_CAST_PATH,
          content: runtimePhp(new URL(`./php/${JSON_CAST_PATH}`, import.meta.url)),
        },
      ]
    : [];
