import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogSection } from "./changelog-section";
import { setManifestVersion } from "./manifest-version";
import { checkReleaseTag, parseReleaseTag, type ReleaseProduct } from "./release-tag";
import {
  checkReleaseVersions,
  type PackageManifest,
  type ReleaseManifests,
} from "./release-versions";

const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));
const ROOT_MANIFEST = "package.json";
const STRAPI_PLUGIN_DIRECTORY = "integrations/strapi-plugin-camis";
const WORKSPACE_DIRECTORIES = ["packages", "apps"];

const USAGE = `Usage: pnpm release <command>
  check [--tag <tag>]          every manifest's version follows the release rules (and the tag's)
  notes <tag>                  the changelog section a tag releases
  version <product> <version>  set camis's (every workspace package) or strapi-plugin-camis's version`;

function readManifest(path: string): PackageManifest {
  const json = JSON.parse(readFileSync(join(REPOSITORY, path), "utf8")) as {
    name: string;
    version: string;
    peerDependencies?: Record<string, string>;
  };
  return {
    path,
    name: json.name,
    version: json.version,
    ...(json.peerDependencies === undefined ? {} : { peerDependencies: json.peerDependencies }),
  };
}

function workspaceManifestPaths(): string[] {
  return WORKSPACE_DIRECTORIES.flatMap((directory) =>
    existsSync(join(REPOSITORY, directory))
      ? readdirSync(join(REPOSITORY, directory))
          .map((name) => `${directory}/${name}/package.json`)
          .filter((path) => existsSync(join(REPOSITORY, path)))
      : [],
  ).sort();
}

function readManifests(): ReleaseManifests {
  return {
    root: readManifest(ROOT_MANIFEST),
    workspace: workspaceManifestPaths().map(readManifest),
    strapiPlugin: readManifest(`${STRAPI_PLUGIN_DIRECTORY}/package.json`),
  };
}

function changelogPath(product: ReleaseProduct): string {
  return product === "camis" ? "CHANGELOG.md" : `${STRAPI_PLUGIN_DIRECTORY}/CHANGELOG.md`;
}

function check(tag: string | undefined): number {
  const manifests = readManifests();
  const problems = [
    ...checkReleaseVersions(manifests),
    ...(tag === undefined ? [] : checkReleaseTag(tag, manifests)),
  ];
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) return 1;
  console.log(
    `camis ${manifests.root.version} (${manifests.workspace.length + 1} manifests), strapi-plugin-camis ${manifests.strapiPlugin.version}`,
  );
  return 0;
}

function notes(tag: string): number {
  const { product, version } = parseReleaseTag(tag);
  const changelog = readFileSync(join(REPOSITORY, changelogPath(product)), "utf8");
  console.log(changelogSection(changelog, version));
  return 0;
}

function setVersion(product: string, version: string): number {
  const paths =
    product === "camis"
      ? [ROOT_MANIFEST, ...workspaceManifestPaths()]
      : product === "strapi-plugin-camis"
        ? [`${STRAPI_PLUGIN_DIRECTORY}/package.json`]
        : undefined;
  if (paths === undefined) {
    console.error(`Unknown product "${product}": camis or strapi-plugin-camis`);
    return 1;
  }
  for (const path of paths) {
    const file = join(REPOSITORY, path);
    writeFileSync(file, setManifestVersion(readFileSync(file, "utf8"), version));
  }
  if (product === "strapi-plugin-camis")
    setLockfileVersion(`${STRAPI_PLUGIN_DIRECTORY}/package-lock.json`, version);
  return check(undefined);
}

// npm writes its lockfile as two-space JSON, so a parse and rewrite leaves no other change.
function setLockfileVersion(path: string, version: string): void {
  const file = join(REPOSITORY, path);
  const lockfile = JSON.parse(readFileSync(file, "utf8")) as {
    version: string;
    packages: Record<string, { version?: string }>;
  };
  lockfile.version = version;
  const own = lockfile.packages[""];
  if (own !== undefined) own.version = version;
  writeFileSync(file, `${JSON.stringify(lockfile, null, 2)}\n`);
}

function main(args: readonly string[]): number {
  const [command, first, second] = args;
  if (command === "check" && (first === undefined || (first === "--tag" && second !== undefined))) {
    return check(second);
  }
  if (command === "notes" && first !== undefined) return notes(first);
  if (command === "version" && first !== undefined && second !== undefined) {
    return setVersion(first, second);
  }
  console.error(USAGE);
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
