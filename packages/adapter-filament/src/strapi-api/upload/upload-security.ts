import { runtimePhp } from "../../runtime-php";
import { RUN_EXTENSIONS } from "../../upload-names";

// The line the shared list of extensions a host runs replaces (RUN_EXTENSIONS).
const EXECUTABLE_LINE = /^ {4}private const EXECUTABLE = '[^'\n]*';$/m;

/**
 * Strapi's upload security (`upload.config.security` in config/plugins): the MIME types an
 * upload may have (`allowedTypes`, patterns such as `image/*`) and the ones it may not
 * (`deniedTypes`). A port of the upload plugin's mime-validation, in its order: a denied declared,
 * extension or detected type refuses the file; otherwise the allow list must match the type the
 * file settles on, which is the detected one when it agrees with the extension, else the
 * extension's, else the declared one. Strapi detects by file signature (file-type), which never
 * names a text format, so a text file is typed by its extension here too.
 */
export const emitStrapiMimeTypes = (): string => {
  const php = runtimePhp(new URL("./php/app/Support/StrapiMimeTypes.php", import.meta.url));
  if (php.split("\n").filter((line) => EXECUTABLE_LINE.test(line)).length !== 1) {
    throw new Error("StrapiMimeTypes.php must hold exactly one EXECUTABLE line");
  }
  return php.replace(
    EXECUTABLE_LINE,
    () => `    private const EXECUTABLE = '/^(${RUN_EXTENSIONS})$/';`,
  );
};
