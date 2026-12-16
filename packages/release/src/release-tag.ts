import type { ReleaseManifests } from "./release-versions";

export type ReleaseProduct = "camis" | "strapi-plugin-camis";

export interface ReleaseTag {
  readonly product: ReleaseProduct;
  readonly version: string;
}

const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
const CAMIS_TAG = new RegExp(`^v(${VERSION})$`);
const STRAPI_PLUGIN_TAG = new RegExp(`^strapi-plugin-camis@(${VERSION})$`);

/** camis is tagged vX.Y.Z; the plugin, versioned apart from it, strapi-plugin-camis@X.Y.Z. */
export function parseReleaseTag(tag: string): ReleaseTag {
  const camis = CAMIS_TAG.exec(tag)?.[1];
  if (camis !== undefined) return { product: "camis", version: camis };
  const strapiPlugin = STRAPI_PLUGIN_TAG.exec(tag)?.[1];
  if (strapiPlugin !== undefined) return { product: "strapi-plugin-camis", version: strapiPlugin };
  throw new Error(`Tag "${tag}" is neither vX.Y.Z (camis) nor strapi-plugin-camis@X.Y.Z`);
}

/** A tag is pushed after the version bump it releases; refuse one that names another version. */
export function checkReleaseTag(tag: string, manifests: ReleaseManifests): string[] {
  const { product, version } = parseReleaseTag(tag);
  const manifest = product === "camis" ? manifests.root : manifests.strapiPlugin;
  return manifest.version === version
    ? []
    : [`Tag ${tag} is ${product} ${version}, but ${manifest.path} says ${manifest.version}`];
}
