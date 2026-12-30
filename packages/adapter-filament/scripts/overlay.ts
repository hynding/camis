// Materializes the Filament overlay (content + relations + permissions) into an already-scaffolded
// Laravel app dir (argv[2]). Runs only in the gated adapter-filament-boot job; not in unit tests.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMAIL_CHANGE_PASSWORD,
  EMAIL_CHANGE_VECTORS,
  EMAIL_CHANGE_VECTORS_BUNDLE,
  EMAIL_CHANGE_VECTORS_URL,
  materialize,
} from "@camis/adapter-kernel";
import { EMAIL_CHANGE_MAILS } from "@camis/ir-schema";
import { filamentAdapter } from "../src/generate";
import { bootBundle } from "../src/__fixtures__/boot";
import { authorRoleBundle } from "../src/strapi-api/__fixtures__/author-role";
import { strapiApiBundle } from "../src/strapi-api/__fixtures__/strapi-api";
import { uniqueComponentsBundle } from "../src/strapi-api/__fixtures__/unique-components";
import { textSizesBundle } from "../src/__fixtures__/text-sizes";
import { stringSizesBundle } from "../src/__fixtures__/string-sizes";
import { trimmedTextsBundle } from "../src/__fixtures__/trimmed-texts";
import { nullClearsBundle } from "../src/strapi-api/__fixtures__/null-clears";
import { accountDeletionBundle } from "../src/strapi-api/__fixtures__/account-deletion";
import { jsonObjectsBundle } from "../src/strapi-api/__fixtures__/json-objects";
import { onDeleteBundle } from "../src/strapi-api/__fixtures__/on-delete";
import { mediaTypesBundle } from "../src/strapi-api/__fixtures__/media-types";
import { relationConditionsBundle } from "../src/strapi-api/__fixtures__/relation-conditions";
import { inverseWritesBundle } from "../src/strapi-api/__fixtures__/inverse-writes";
import {
  selfRelationsBundle,
  selfRelationsStep,
} from "../src/strapi-api/__fixtures__/self-relations";
import { morphRelationsBundle } from "../src/strapi-api/__fixtures__/morph-relations";
import { storageBundle } from "../src/strapi-api/storage/__fixtures__/storage";
import { decimalsBundle } from "../src/__fixtures__/decimals";

const [dest, ...flags] = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = flags.indexOf(name);
  return at === -1 ? undefined : flags[at + 1];
};
const style = flag("--style");
const storage = flag("--storage");
// A fixture of its own for the Strapi API style, in place of the strapi-api one; `anyStyle` says the
// Laravel API style takes it too, in place of the boot one.
const BUNDLES = {
  "author-role": { bundle: authorRoleBundle, projectName: "press" },
  "unique-components": { bundle: uniqueComponentsBundle, projectName: "fest" },
  // MorphRelationsTest reads the links over GraphQL as well as REST.
  "morph-relations": { bundle: morphRelationsBundle, projectName: "notes", graphql: true },
  // DecimalsTest round trips the decimals over GraphQL as well as REST.
  decimals: { bundle: decimalsBundle, projectName: "ledger", graphql: true },
  "text-sizes": { bundle: textSizesBundle, projectName: "docs" },
  "string-sizes": { bundle: stringSizesBundle, projectName: "docs" },
  "trimmed-texts": { bundle: trimmedTextsBundle, projectName: "stations" },
  "null-clears": { bundle: nullClearsBundle, projectName: "brand" },
  "account-deletion": { bundle: accountDeletionBundle, projectName: "diary" },
  "json-objects": { bundle: jsonObjectsBundle, projectName: "boards" },
  "relation-conditions": { bundle: relationConditionsBundle, projectName: "estates" },
  "inverse-writes": { bundle: inverseWritesBundle, projectName: "estates" },
  // SelfRelationsApiTest links entries over GraphQL as well as REST.
  "self-relations": {
    bundle: selfRelationsBundle,
    projectName: "kin",
    graphql: true,
    anyStyle: true,
  },
  // What scripts/self-relations-steps.sh builds one over the other.
  "self-relations-first": {
    bundle: selfRelationsStep("first"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-inserted": {
    bundle: selfRelationsStep("inserted"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-swapped": {
    bundle: selfRelationsStep("swapped"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-removed": {
    bundle: selfRelationsStep("removed"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-renamed": {
    bundle: selfRelationsStep("renamed"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-preceded": {
    bundle: selfRelationsStep("preceded"),
    projectName: "kin",
    anyStyle: true,
  },
  "self-relations-dropped": {
    bundle: selfRelationsStep("dropped"),
    projectName: "kin",
    anyStyle: true,
  },
  "on-delete": { bundle: onDeleteBundle, projectName: "estates" },
  "media-types": { bundle: mediaTypesBundle, projectName: "claims" },
  // EmailChangeTest asks, resends and confirms over GraphQL as well as REST.
  "email-change": { bundle: EMAIL_CHANGE_VECTORS_BUNDLE, projectName: "notes", graphql: true },
} as const;
const bundle = flag("--bundle");
const own = bundle === undefined ? undefined : BUNDLES[bundle as keyof typeof BUNDLES];
if (
  !dest ||
  (storage !== undefined && style !== "strapi") ||
  (bundle !== undefined &&
    (own === undefined || (style !== "strapi" && !("anyStyle" in own)) || storage !== undefined))
) {
  console.error(
    "usage: tsx scripts/overlay.ts <laravel-app-dir> [--style strapi [--storage strapi | --bundle author-role|unique-components|morph-relations|decimals|text-sizes|string-sizes|trimmed-texts|null-clears|account-deletion|json-objects|relation-conditions|inverse-writes|self-relations[-first|-inserted|-swapped|-removed|-renamed|-preceded|-dropped]|on-delete|media-types|email-change] | --bundle self-relations[-first|-inserted|-swapped|-removed|-renamed|-preceded|-dropped]]",
  );
  process.exit(1);
}
const result =
  storage === "strapi"
    ? filamentAdapter.generate(storageBundle, {
        projectName: "oyl",
        apiStyle: "strapi",
        storageLayout: "strapi",
      })
    : own !== undefined
      ? filamentAdapter.generate(own.bundle, {
          projectName: own.projectName,
          apiStyle: style === "strapi" ? "strapi" : "laravel",
          graphql: "graphql" in own && style === "strapi",
        })
      : style === "strapi"
        ? filamentAdapter.generate(strapiApiBundle, {
            projectName: "oyl",
            apiStyle: "strapi",
            graphql: true,
            documentation: true,
          })
        : filamentAdapter.generate(bootBundle, { projectName: "blog" });
await materialize(result, dest);
// The scenarios both targets answer alike, for EmailChangeTest to read.
if (bundle === "email-change") {
  const fixtures = join(dest, "tests", "Fixtures");
  mkdirSync(fixtures, { recursive: true });
  writeFileSync(
    join(fixtures, "email-change-vectors.json"),
    JSON.stringify({
      url: EMAIL_CHANGE_VECTORS_URL,
      password: EMAIL_CHANGE_PASSWORD,
      subjects: Object.fromEntries(
        Object.entries(EMAIL_CHANGE_MAILS).map(([kind, { subject }]) => [kind, subject]),
      ),
      scenarios: EMAIL_CHANGE_VECTORS,
    }),
  );
}
const described = [
  style && `apiStyle ${style}`,
  storage && `storageLayout ${storage}`,
  bundle && `bundle ${bundle}`,
].filter(Boolean);
console.log(
  `overlay materialized into ${dest}${described.length ? ` (${described.join(", ")})` : ""}`,
);
