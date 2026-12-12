// Builds the oracle: a strapi-php project inside a strapi-php checkout, serving camis's fixture
// content types (`strapiApiBundle`, the IR the Filament adapter's vectors run against) with only the
// `strapi::` middlewares, as the vectors were recorded.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strapiAdapter } from "@camis/adapter-strapi";
// The fixture the vectors were recorded with. A script may reach across packages for it;
// shipping code may not.
import { strapiApiBundle } from "../../adapter-filament/src/strapi-api/__fixtures__/strapi-api";

export const ORACLE_DIR = "examples/_camis-oracle";

const PHP_HEADER = "<?php\n\ndeclare(strict_types=1);\n\n";

const factoryFile = (factory: string, uid: string): string =>
  `${PHP_HEADER}use Strapi\\Core\\Factories;\n\nreturn Factories::${factory}('${uid}');\n`;

const MIDDLEWARES = `${PHP_HEADER}return [\n${[
  "strapi::logger",
  "strapi::errors",
  "strapi::security",
  "strapi::cors",
  "strapi::poweredBy",
  "strapi::query",
  "strapi::body",
  "strapi::session",
  "strapi::favicon",
  "strapi::public",
]
  .map((name) => `    '${name}',`)
  .join("\n")}\n];\n`;

// strictRelations: the validation and constraint vectors were recorded with it on.
const API = `${PHP_HEADER}return [
    'rest' => ['defaultLimit' => 25, 'maxLimit' => 100, 'withCount' => true],
    'documents' => ['strictRelations' => true],
];
`;

const writeContentTypes = async (project: string): Promise<void> => {
  const generated = strapiAdapter.generate(strapiApiBundle, { projectName: "camis-oracle" });
  for (const file of generated.files) {
    const schema = /^src\/api\/([^/]+)\/content-types\/\1\/schema\.json$/.exec(file.path);
    const component = /^src\/components\/.+\.json$/.test(file.path);
    if (schema === null && !component) continue;
    await mkdir(join(project, file.path, ".."), { recursive: true });
    await writeFile(join(project, file.path), file.content);
    if (schema === null) continue;
    const name = schema[1] ?? "";
    const uid = `api::${name}.${name}`;
    for (const [folder, factory] of [
      ["controllers", "createCoreController"],
      ["services", "createCoreService"],
      ["routes", "createCoreRouter"],
    ] as const) {
      await mkdir(join(project, "src/api", name, folder), { recursive: true });
      await writeFile(
        join(project, "src/api", name, folder, `${name}.php`),
        factoryFile(factory, uid),
      );
    }
  }
};

const PORT_LINE = "    'port' => $env->int('PORT', 1337),\n";

// The replay serves the oracle on 127.0.0.1, and its OAuth redirects must name that origin.
const patchServerUrl = async (file: string): Promise<void> => {
  const server = await readFile(file, "utf8");
  if (server.split(PORT_LINE).length !== 2)
    throw new Error(`${file}: expected one line ${PORT_LINE.trim()}`);
  await writeFile(
    file,
    server.replace(PORT_LINE, `${PORT_LINE}    'url' => $env('PUBLIC_URL', ''),\n`),
  );
};

/** Writes the oracle project and installs its dependencies; returns its directory. */
export const buildOracleProject = async (strapiPhp: string): Promise<string> => {
  const project = join(strapiPhp, ORACLE_DIR);
  const getstarted = join(strapiPhp, "examples/getstarted");
  await rm(project, { recursive: true, force: true });
  await mkdir(project, { recursive: true });
  for (const entry of ["bin", "config", "database", "public", "composer.json", "favicon.png"])
    await cp(join(getstarted, entry), join(project, entry), { recursive: true });
  const composer = JSON.parse(await readFile(join(project, "composer.json"), "utf8")) as Record<
    string,
    unknown
  >;
  composer.name = "camis/strapi-php-oracle";
  await writeFile(join(project, "composer.json"), `${JSON.stringify(composer, null, 4)}\n`);
  await writeFile(join(project, "config/middlewares.php"), MIDDLEWARES);
  await patchServerUrl(join(project, "config/server.php"));
  await writeFile(join(project, "config/api.php"), API);
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(join(project, "src/index.php"), `${PHP_HEADER}return [];\n`);
  await writeContentTypes(project);
  execFileSync("composer", ["install", "--no-interaction", "--no-progress"], {
    cwd: project,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, COMPOSER_ALLOW_SUPERUSER: "1" },
  });
  return project;
};
