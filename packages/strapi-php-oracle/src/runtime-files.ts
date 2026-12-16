// A strapi-php change can alter an API answer only through its PHP sources or its dependencies.
// Tests, docs, CI and the admin's JS are left out of the watcher's list of changed files.
const NOT_RUNTIME = [/(^|\/)tests?\//, /^docs\//, /^\.github\//, /^scripts\//, /(^|\/)admin\//];

export const isRuntimeFile = (path: string): boolean => {
  if (NOT_RUNTIME.some((pattern) => pattern.test(path))) return false;
  const name = path.split("/").at(-1) ?? path;
  return path.endsWith(".php") || name === "composer.json" || name === "composer.lock";
};
