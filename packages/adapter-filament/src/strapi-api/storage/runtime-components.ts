import { runtimePhp } from "../../runtime-php";

/**
 * `App\Support\StrapiComponents` — the reader/writer for Strapi's component storage.
 *
 * Split out of `runtime.ts` purely for file size: it is one class, and it is the only one of the
 * five runtime files with real algorithmic weight.
 */
export const emitStrapiComponents = (trim = false): string => {
  const php = runtimePhp(new URL("./php/app/Support/StrapiComponents.php", import.meta.url));
  return trim ? withTrim(php) : php;
};

const STORED = `            $values[$s['column']] = self::toStorage($columns[$s['flatAttribute']] ?? null, $s['type'], $driver);
`;

/** A trimmed text (a scalar's `trim`) stored as its cast would, which no component row passes. */
const withTrim = (php: string): string => {
  if (php.split(STORED).length !== 2)
    throw new Error("StrapiComponents.php must store a component's scalar exactly once");
  return php.replace(
    STORED,
    () => `            $value = $columns[$s['flatAttribute']] ?? null;
            if ($s['trim'] ?? false) {
                $value = \\App\\Casts\\TrimmedText::of($value);
            }
            $values[$s['column']] = self::toStorage($value, $s['type'], $driver);
`,
  );
};
