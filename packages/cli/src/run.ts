import { fileURLToPath } from "node:url";
import type { Io } from "./io";
import { httpProbe } from "@camis/fleet";
import { developCommand } from "./commands/develop";
import { fleetCommand } from "./commands/fleet";
import { generateCommand } from "./commands/generate";
import { importCommand } from "./commands/import";
import { newCommand } from "./commands/new";
import { scaffoldCommand } from "./commands/scaffold";
import { upgradeCommand } from "./commands/upgrade";
import { validateCommand } from "./commands/validate";

const USAGE = `camis — content-model build tool

Usage:
  camis new <dir> [--template vanilla|example | --from-strapi <strapiProjectDir>
                  [--roles-from <strapiExport.tar.gz[.enc]> [--key <key>]]
                  [--admin-roles-from <strapi .tmp/data.db | mysql:// | postgres:// URL>]
                  [--custom-field <uid>=<strapi type> ...]]
                  [--targets strapi,filament,express] [--dialect sqlite|mysql|pgsql]
                  [--skip-scaffold] [--skip-build]
                                                 (create a project, then scaffold and build it)
  camis validate <ir.json>
  camis import <strapi|express> <projectDir> [--out ir.json] [--upsert-by <field>]
               [--roles-from <strapiExport.tar.gz[.enc]> [--key <key>]]
               [--admin-roles-from <strapi .tmp/data.db | mysql:// | postgres:// URL>] [--roles-out roles.json]
               [--env-out deployment.env]  (Strapi: the Laravel env for its config/*)
               [--custom-field <uid>=<strapi type> ...]  (Strapi: the type a plugin's custom field stores)
  camis scaffold filament <dir> [--storage laravel|strapi] [--graphql] [--name <app name>]
                  [--laravel <constraint>] [--filament <constraint>] [--lock <composer.lock>]
                                                 (create the Laravel host app for the overlay)
  camis generate [--config camis.config.json]   (dry-run: lists files + gaps)
  camis build    [--config camis.config.json]   (writes the project to each out)
  camis develop  [--config camis.config.json] [--no-serve] [--target <out>]
                                                 (build, let every Strapi-style Filament app's
                                                  Content-Type Builder edit the content model, and
                                                  serve one: --target's, or the first)
  camis upgrade  [--config camis.config.json] [--dry] [--from <version>] [--migrate]
                                                 (bring an app up to this camis: changelog,
                                                  scaffold patches, packages, rebuild, version
                                                  record in .camis/version.json; --dry shows the
                                                  file diff; --from names the version an app with
                                                  no record was built by)
  camis fleet status|doctor|router [--fleet fleet.json] [--out fleet-router]
                                                 (the deployed instances of one project: status
                                                  asks each for its health report; doctor compares
                                                  secrets, content model, database and clocks, with
                                                  FLEET_TOKEN set; router writes the Cloudflare
                                                  Worker that sends each request to the first
                                                  healthy instance)`;

const flag = (args: string[], name: string, fallback: string): string => {
  const i = args.indexOf(name);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v ?? fallback;
};

const optionalFlag = (args: string[], name: string): string | undefined => {
  const value = flag(args, name, "");
  return value === "" ? undefined : value;
};

/** Every `--custom-field <uid>=<type>`, or the first value that is not one. */
const customFieldFlags = (args: string[]): { named: Record<string, string>; invalid?: string } => {
  const named: Record<string, string> = {};
  for (const [i, arg] of args.entries()) {
    if (arg !== "--custom-field") continue;
    const value = args[i + 1] ?? "";
    const match = /^(.+)=([a-z]+)$/.exec(value);
    if (match === null) return { named, invalid: value };
    named[match[1]!] = match[2]!;
  }
  return { named };
};

export const run = async (argv: string[], io: Io): Promise<number> => {
  const [cmd, ...rest] = argv;
  const customFields = customFieldFlags(rest);
  if (customFields.invalid !== undefined) {
    io.out(`✗ --custom-field takes <uid>=<strapi type>, not "${customFields.invalid}"`);
    return 1;
  }
  const namedCustomFields =
    Object.keys(customFields.named).length > 0 ? { customFields: customFields.named } : {};
  switch (cmd) {
    case "new": {
      if (!rest[0] || rest[0].startsWith("--")) {
        io.out("✗ new needs <dir>");
        return 1;
      }
      const template = optionalFlag(rest, "--template");
      const targets = optionalFlag(rest, "--targets");
      const dialect = optionalFlag(rest, "--dialect");
      const fromStrapi = optionalFlag(rest, "--from-strapi");
      const rolesFrom = optionalFlag(rest, "--roles-from");
      const adminRolesFrom = optionalFlag(rest, "--admin-roles-from");
      const key = optionalFlag(rest, "--key");
      return newCommand(rest[0], io, {
        ...namedCustomFields,
        ...(adminRolesFrom !== undefined ? { strapiAdminRoles: adminRolesFrom } : {}),
        ...(template !== undefined ? { template } : {}),
        ...(targets !== undefined ? { targets: targets.split(",") } : {}),
        ...(dialect !== undefined ? { dialect } : {}),
        ...(fromStrapi !== undefined ? { fromStrapi } : {}),
        ...(rolesFrom !== undefined
          ? { strapiRoles: { archive: rolesFrom, ...(key !== undefined ? { key } : {}) } }
          : {}),
        skipScaffold: rest.includes("--skip-scaffold"),
        skipBuild: rest.includes("--skip-build"),
      });
    }
    case "validate": {
      if (!rest[0]) {
        io.out("✗ validate needs <ir.json>");
        return 1;
      }
      return validateCommand(rest[0], io);
    }
    case "import": {
      if (!rest[0] || !rest[1]) {
        io.out("✗ import needs <target> <projectDir>");
        return 1;
      }
      const upsertBy = flag(rest, "--upsert-by", "");
      const rolesFrom = optionalFlag(rest, "--roles-from");
      const key = optionalFlag(rest, "--key");
      const envOut = optionalFlag(rest, "--env-out");
      const adminRolesFrom = optionalFlag(rest, "--admin-roles-from");
      const rolesOut = optionalFlag(rest, "--roles-out");
      return importCommand(rest[0], rest[1], flag(rest, "--out", "camis.json"), io, {
        ...namedCustomFields,
        ...(adminRolesFrom !== undefined ? { adminRoles: adminRolesFrom } : {}),
        ...(rolesOut !== undefined ? { rolesOut } : {}),
        ...(upsertBy ? { upsertBy } : {}),
        ...(envOut !== undefined ? { envOut } : {}),
        ...(rolesFrom !== undefined
          ? {
              roles: {
                archive: rolesFrom,
                out: flag(rest, "--roles-out", "roles.json"),
                ...(key !== undefined ? { key } : {}),
              },
            }
          : {}),
      });
    }
    case "scaffold": {
      if (!rest[0] || !rest[1]) {
        io.out("✗ scaffold needs <target> <dir>");
        return 1;
      }
      const storage = flag(rest, "--storage", "laravel");
      if (storage !== "laravel" && storage !== "strapi") {
        io.out("✗ scaffold --storage must be laravel or strapi");
        return 1;
      }
      const appName = optionalFlag(rest, "--name");
      const laravel = optionalFlag(rest, "--laravel");
      const filament = optionalFlag(rest, "--filament");
      const lock = optionalFlag(rest, "--lock");
      return scaffoldCommand(rest[0], rest[1], io, {
        storage,
        graphql: rest.includes("--graphql"),
        ...(appName === undefined ? {} : { appName }),
        versions: {
          ...(laravel === undefined ? {} : { laravel }),
          ...(filament === undefined ? {} : { filament }),
        },
        ...(lock === undefined ? {} : { lock }),
      });
    }
    case "generate":
      return generateCommand(flag(rest, "--config", "camis.config.json"), io, { write: false });
    case "build":
      return generateCommand(flag(rest, "--config", "camis.config.json"), io, { write: true });
    case "develop": {
      const target = optionalFlag(rest, "--target");
      return developCommand(flag(rest, "--config", "camis.config.json"), io, {
        node: process.execPath,
        bin: fileURLToPath(new URL("../bin/camis.mjs", import.meta.url)),
        serve: !rest.includes("--no-serve"),
        ...(target === undefined ? {} : { target }),
      });
    }
    case "upgrade": {
      const from = optionalFlag(rest, "--from");
      return upgradeCommand(flag(rest, "--config", "camis.config.json"), io, {
        dry: rest.includes("--dry"),
        migrate: rest.includes("--migrate"),
        ...(from === undefined ? {} : { from }),
      });
    }
    case "fleet": {
      if (!rest[0] || rest[0].startsWith("--")) {
        io.out("✗ fleet needs status, doctor or router");
        return 1;
      }
      const token = process.env.FLEET_TOKEN;
      const out = optionalFlag(rest, "--out");
      return fleetCommand(rest[0], flag(rest, "--fleet", "fleet.json"), io, {
        probe: httpProbe(),
        ...(token === undefined ? {} : { token }),
        ...(out === undefined ? {} : { out }),
      });
    }
    default:
      io.out(USAGE);
      return cmd === "help" || cmd === "--help" ? 0 : 1;
  }
};
