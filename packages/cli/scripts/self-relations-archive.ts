// Makes the archive SelfRelationsApiTest imports: the self-relations fixture as a Strapi project,
// with entries that link others of their own type, exported by Strapi itself. Not run by CI, which
// reads the archive committed; run it again when the fixture or Strapi's version changes:
// `pnpm --filter @camis/cli exec tsx scripts/self-relations-archive.ts <absolute path without .tar.gz>`.
//
// Every secret below is a placeholder for a throwaway temp-directory instance.
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "@camis/adapter-kernel";
import { strapiAdapter } from "@camis/adapter-strapi";
import { selfRelationsBundle } from "../../adapter-filament/src/strapi-api/__fixtures__/self-relations";

// Run in the project, on its own Strapi.
const ENTRIES = `const { compileStrapi, createStrapi } = require("@strapi/strapi");
const main = async () => {
  const strapi = await createStrapi(await compileStrapi()).load();
  const ids = {};
  const make = async (uid, title, data = {}) => {
    ids[title] = (await strapi.documents(uid).create({ data: { title, ...data } })).documentId;
  };
  const change = (uid, title, data) =>
    strapi.documents(uid).update({ documentId: ids[title], data });
  const all = (...titles) => titles.map((title) => ids[title]);
  for (const title of ["A", "B", "C", "D"]) await make("api::source.source", title);
  await change("api::source.source", "D", { kin: all("B") });
  await change("api::source.source", "A", { kin: all("C", "B"), peers: all("A", "C") });
  for (const title of ["One", "Two", "Three"]) await make("api::section.section", title);
  await change("api::section.section", "One", { children: all("Three", "Two") });
  await change("api::section.section", "Two", { follows: ids.Three });
  for (const title of ["Opening", "Middle", "Last"]) await make("api::story.story", title);
  await change("api::story.story", "Opening", { sequels: all("Last", "Middle") });
  for (const title of ["Middle", "Last", "Opening"])
    await strapi.documents("api::story.story").publish({ documentId: ids[title] });
  const folders = strapi.plugin("upload").service("folder");
  const outer = await folders.create({ name: "Outer" });
  await folders.create({ name: "Inner", parent: outer.id });
  await strapi.destroy();
};
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
`;

const [out] = process.argv.slice(2);
if (out === undefined) throw new Error("usage: self-relations-archive.ts <path without .tar.gz>");
const dir = await mkdtemp(join(tmpdir(), "camis-self-relations-"));
const placeholder = "self-relations-placeholder-secret-";
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: "test",
  APP_KEYS: "k1aaaaaaaaaaaaaaaaaaaa==,k2aaaaaaaaaaaaaaaaaaaa==",
  JWT_SECRET: placeholder,
  ADMIN_JWT_SECRET: placeholder,
  API_TOKEN_SALT: placeholder,
  TRANSFER_TOKEN_SALT: placeholder,
  ENCRYPTION_KEY: placeholder,
};
const run = (command: string, ...args: string[]): void => {
  if (spawnSync(command, args, { cwd: dir, stdio: "inherit", env }).status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed`);
};
try {
  await materialize(strapiAdapter.generate(selfRelationsBundle, { projectName: "kin" }), dir);
  run("npm", "install", "--no-audit", "--no-fund");
  await writeFile(join(dir, "entries.cjs"), ENTRIES);
  run("node", "entries.cjs");
  run("npx", "strapi", "export", "--no-encrypt", "--file", out);
} finally {
  await rm(dir, { recursive: true, force: true });
}
