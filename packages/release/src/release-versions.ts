import { rangeMajor, semanticMajor } from "./semantic-version";

export interface PackageManifest {
  readonly path: string;
  readonly name: string;
  readonly version: string;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

export interface ReleaseManifests {
  /** The workspace root: its version is camis's version. */
  readonly root: PackageManifest;
  readonly workspace: readonly PackageManifest[];
  readonly strapiPlugin: PackageManifest;
}

const CAMIS_MAJOR = 0;
const STRAPI_PEER = "@strapi/strapi";

/**
 * Every camis package shares one version, at major 0; strapi-plugin-camis is versioned on its own,
 * on the major of the Strapi it plugs into, so `npm install strapi-plugin-camis@5` reads right.
 */
export function checkReleaseVersions(manifests: ReleaseManifests): string[] {
  const { root, workspace, strapiPlugin } = manifests;
  const malformed = [root, ...workspace, strapiPlugin].filter(
    (manifest) => semanticMajor(manifest.version) === undefined,
  );
  if (malformed.length > 0) return malformed.map(malformedVersion);
  return [
    ...camisMajorProblems(root),
    ...workspace
      .filter((manifest) => manifest.version !== root.version)
      .map(
        (manifest) =>
          `${manifest.path}: ${manifest.name} is ${manifest.version}, but camis is ${root.version} (${root.path}); every camis package shares one version`,
      ),
    ...strapiPluginProblems(strapiPlugin),
  ];
}

function malformedVersion(manifest: PackageManifest): string {
  return `${manifest.path}: ${manifest.name} has version "${manifest.version}", which is not MAJOR.MINOR.PATCH[-PRERELEASE]`;
}

function camisMajorProblems(root: PackageManifest): string[] {
  return semanticMajor(root.version) === CAMIS_MAJOR
    ? []
    : [
        `${root.path}: ${root.name} is ${root.version}; camis stays at major ${CAMIS_MAJOR} until a 1.0 is decided`,
      ];
}

function strapiPluginProblems(plugin: PackageManifest): string[] {
  const peerRange = plugin.peerDependencies?.[STRAPI_PEER];
  const strapiMajor = peerRange === undefined ? undefined : rangeMajor(peerRange);
  if (peerRange === undefined || strapiMajor === undefined) {
    return [
      `${plugin.path}: ${plugin.name} has no peerDependencies ${STRAPI_PEER} to take Strapi's major from`,
    ];
  }
  return semanticMajor(plugin.version) === strapiMajor
    ? []
    : [
        `${plugin.path}: ${plugin.name} is ${plugin.version}, but its major must be Strapi's, ${strapiMajor} (peerDependencies ${STRAPI_PEER} ${peerRange})`,
      ];
}
