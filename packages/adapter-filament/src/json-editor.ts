import type { GeneratedFile } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import { runtimePhp } from "./runtime-php";

/** Whether any content type or component holds a json field, so the admin needs its editor. */
export const hasJsonFields = (doc: IrDocument): boolean =>
  [...doc.contentTypes, ...doc.components].some((t) => t.fields.some((f) => f.type === "json"));

const JSON_EDITOR_FILES = ["app/Support/JsonText.php", "app/Filament/Forms/JsonEditor.php"];

/** The admin's json editor and the text it edits, static runtime PHP. */
export const emitJsonEditorFiles = (): GeneratedFile[] =>
  JSON_EDITOR_FILES.map((path) => ({
    path,
    content: runtimePhp(new URL(`./php/${path}`, import.meta.url)),
  }));
