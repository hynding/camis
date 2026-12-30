import { runtimePhp } from "../runtime-php";

export const CONTENT_TYPE_BUILDER_SCHEMA_PATH = "app/Support/ContentTypeBuilderSchema.php";

/**
 * The Content-Type Builder's edits of the content model and roles, as pure PHP functions of their
 * decoded JSON.
 */
export const emitContentTypeBuilderSchema = (trims = false, emailChange = false): string => {
  const php = runtimePhp(
    new URL(
      `../strapi-api/content-type-builder/php/${CONTENT_TYPE_BUILDER_SCHEMA_PATH}`,
      import.meta.url,
    ),
  );
  const trimmed = trims ? withoutStrayTrim(php) : php;
  return emailChange ? withEmptyOption(trimmed) : trimmed;
};

/** The lines put before their anchor, which must occur exactly once. */
const before = (php: string, anchor: string, lines: string): string => {
  if (php.split(anchor).length !== 2)
    throw new Error(`ContentTypeBuilderSchema.php must contain "${anchor.trim()}" exactly once`);
  return php.replace(anchor, () => `${lines}${anchor}`);
};

/**
 * The builder for a model with a trimmed text: it keeps every key it has no input for, and a text
 * made another kind of field may not keep `trim`.
 */
const withoutStrayTrim = (php: string): string =>
  before(
    php,
    "        $field = ['type' => $type, 'name' => trim((string) ($state['name'] ?? '')), ...$field];\n",
    `        if (! in_array($type, ['string', 'text', 'email', 'uid'], true)) {
            unset($field['trim']);
        }
`,
  );

/** The builder for a model with accounts.emailChange, whose {} is the option at its defaults. */
const withEmptyOption = (php: string): string =>
  before(
    php,
    "            $value[$key] = self::dropEmptyObjects($item);\n",
    `            if (in_array($key, ['emailChange', 'mails'], true) && $item === []) {
                $value[$key] = new \\stdClass();

                continue;
            }
`,
  );
