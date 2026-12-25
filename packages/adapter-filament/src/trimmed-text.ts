import type { GeneratedFile } from "@camis/adapter-kernel";
import { isTrimmed, type IrDocument } from "@camis/ir-schema";
import { runtimePhp } from "./runtime-php";

export const TRIMMED_TEXT_PATH = "app/Casts/TrimmedText.php";

/** Whether the app keeps a text stated as trimmed; the builtin user's are the app's own. */
export const hasTrimmedText = (doc: IrDocument): boolean =>
  [...doc.contentTypes.filter((ct) => ct.builtin === undefined), ...doc.components].some((holder) =>
    holder.fields.some(isTrimmed),
  );

/** The cast a trimmed text's column is stored through (see `emitField`), where there is one. */
export const trimmedTextFiles = (doc: IrDocument): GeneratedFile[] =>
  hasTrimmedText(doc)
    ? [
        {
          path: TRIMMED_TEXT_PATH,
          content: runtimePhp(new URL(`./php/${TRIMMED_TEXT_PATH}`, import.meta.url)),
        },
      ]
    : [];
