// Only the two-space-indented key is the package's own version: deeper ones belong to nested objects.
const TOP_LEVEL_VERSION = /^( {2}"version": )"[^"]*"/m;

/** Rewrites a package.json's version by text, so a bump leaves the rest of the file byte-identical. */
export function setManifestVersion(manifest: string, version: string): string {
  if (!TOP_LEVEL_VERSION.test(manifest)) {
    throw new Error("The manifest has no top-level version to set");
  }
  return manifest.replace(TOP_LEVEL_VERSION, `$1"${version}"`);
}
