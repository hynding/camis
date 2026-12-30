import type { CapabilityGapReport } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";

export type FileMode = "overwrite" | "seed";

export interface GeneratedFile {
  path: string; // relative to project root, POSIX separators
  content: string;
  mode?: FileMode; // default "overwrite"
}

export interface ManifestEntry {
  path: string;
  mode: FileMode;
  sha256: string;
}

export interface Manifest {
  generator: string;
  files: ManifestEntry[];
}

export type ApiStyle = "laravel" | "strapi";

/** Filament only: which app owns the schema/database. Default "laravel". */
export type StorageLayout = "laravel" | "strapi";

/**
 * Filament only: write just an admin panel into a Laravel app that already exists, over its own
 * models and tables, instead of generating an app.
 */
export interface EmbedOptions {
  /** The panel's id and the path it is served at. */
  panel: string;
  /** The host's middleware aliases every panel page passes after signing in, in order. */
  middleware: readonly string[];
  /** The host user's attribute holding the name of the role they hold (a string or backed enum). */
  roleAttribute: string;
}

export interface GenerateOptions {
  projectName: string;
  /** Filament only: shape of the generated JSON API. Default "laravel". */
  apiStyle?: ApiStyle;
  /** Filament only: run atop a Strapi-owned database instead of a Laravel-owned one. */
  storageLayout?: StorageLayout;
  /**
   * Filament, Strapi API style only: send components without `populate` asking for them, as
   * camis did before it matched Strapi 5. Default false. A deployment can still flip it with
   * CAMIS_REST_ALWAYS_POPULATE_COMPONENTS.
   */
  alwaysPopulateComponents?: boolean;
  /** Filament, Strapi API style only: serve Strapi 5's GraphQL content API at /graphql. Default false. */
  graphql?: boolean;
  /**
   * Filament, Strapi API style only: write Strapi 5's OpenAPI 3.1 document and serve Swagger UI
   * at /documentation. Default false.
   */
  documentation?: boolean;
  /**
   * Strapi only: the files of the protected folder, which replace the generated ones of the same
   * path once written. What camis registers in one it registers elsewhere instead, and a copy of a
   * file whose work nothing else can do is an `error` gap.
   */
  protectedPaths?: readonly string[];
  /**
   * Filament only: the project's own traits each generated model uses, by content type, in order
   * (hand-written in the protected folder: scopes, helpers, an initializer that merges casts).
   */
  modelTraits?: Readonly<Record<string, readonly string[]>>;
  /** Strapi only: the protected files the project says do all the generated ones do. */
  keptRegistrations?: readonly string[];
  /** Filament only: embed a panel in an existing Laravel app. */
  embed?: EmbedOptions;
}

export interface GenerationResult {
  files: GeneratedFile[];
  manifest: Manifest;
  gaps: CapabilityGapReport;
  /**
   * What the build tells a project to do that is no gap in the target (a step before an existing
   * project takes the output), each a sentence; `camis build` prints each as a warning.
   */
  notices?: readonly string[];
}

export interface GenerateAdapter {
  target: string;
  generate(ir: IrBundle, options: GenerateOptions): GenerationResult;
}
