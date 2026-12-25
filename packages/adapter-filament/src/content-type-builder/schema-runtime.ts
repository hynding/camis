import { runtimePhp } from "../runtime-php";

export const CONTENT_TYPE_BUILDER_SCHEMA_PATH = "app/Support/ContentTypeBuilderSchema.php";

/**
 * The Content-Type Builder's edits of the content model and roles, as pure PHP functions of their
 * decoded JSON.
 */
export const emitContentTypeBuilderSchema = (trims = false): string => {
  const php = runtimePhp(
    new URL(
      `../strapi-api/content-type-builder/php/${CONTENT_TYPE_BUILDER_SCHEMA_PATH}`,
      import.meta.url,
    ),
  );
  return trims ? withoutStrayTrim(php) : php;
};

/**
 * The builder for a model with a trimmed text: it keeps every key it has no input for, and a text
 * made another kind of field may not keep `trim`. Patched at its anchor, which occurs once.
 */
const withoutStrayTrim = (php: string): string => {
  const anchor =
    "        $field = ['type' => $type, 'name' => trim((string) ($state['name'] ?? '')), ...$field];\n";
  if (php.split(anchor).length !== 2)
    throw new Error("ContentTypeBuilderSchema.php must build a field's keys exactly once");
  return php.replace(
    anchor,
    () => `        if (! in_array($type, ['string', 'text', 'email', 'uid'], true)) {
            unset($field['trim']);
        }
${anchor}`,
  );
};
