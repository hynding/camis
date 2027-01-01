// The fleet manifest (`fleet.json`): every deployed instance of one project, in priority order.
// It holds no secrets: tokens come from each instance's environment.

export const RUNTIMES = ["camis", "strapi", "strapi-php"] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const DATABASES = ["sqlite", "mysql", "pgsql"] as const;
export type Database = (typeof DATABASES)[number];

export const ROUTER_KINDS = ["cloudflare-worker"] as const;
export type RouterKind = (typeof ROUTER_KINDS)[number];

export interface FleetInstance {
  id: string;
  runtime: Runtime;
  /** The database group: instances of one group read and write the same database. */
  group: string;
  /** The instance's own origin, which the router and the CLI reach it at. */
  url: string;
  /** A request with no response headers after this long has failed. */
  timeoutMs: number;
  /** An instance whose usual time to first byte is above this goes behind the faster ones. */
  slowMs: number;
  /** False for an instance that takes writes only. */
  reads: boolean;
  /** True for an instance that serves only when every other one is out. */
  standby: boolean;
}

export interface FleetHealthSettings {
  /** The path of the health report, the same on every runtime. */
  path: string;
  probeMinutes: number;
  /** This many failures in a row take an instance out. */
  failureThreshold: number;
  /** How long a failed instance stays out before one request tries it again. */
  openSeconds: number;
}

export interface FleetManifest {
  project: string;
  router: { kind: RouterKind; host: string };
  health: FleetHealthSettings;
  groups: Record<string, { database: Database }>;
  /** In priority order: the first healthy one serves. */
  instances: FleetInstance[];
}

export type ParsedFleetManifest =
  | { ok: true; manifest: FleetManifest }
  | { ok: false; problems: string[] };

export const DEFAULT_HEALTH: FleetHealthSettings = {
  path: "/api/_fleet/health",
  probeMinutes: 1,
  failureThreshold: 3,
  openSeconds: 30,
};

const DEFAULT_TIMEOUT_MS = 4000;
const DEFAULT_SLOW_MS = 1500;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const listed = (values: readonly string[]): string =>
  `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;

/** Reads one object's fields, collecting a problem for each it cannot take. */
class Reader {
  constructor(
    private readonly where: string,
    private readonly fields: Fields,
    private readonly problems: string[],
  ) {}

  problem(message: string): void {
    this.problems.push(`${this.where}: ${message}`);
  }

  unknownKeys(known: readonly string[]): void {
    for (const key of Object.keys(this.fields)) {
      if (!known.includes(key)) this.problem(`unknown key "${key}"`);
    }
  }

  text(key: string): string | undefined {
    const value = this.fields[key];
    if (typeof value === "string" && value !== "") return value;
    this.problem(`${key} must be a non-empty string`);
    return undefined;
  }

  oneOf<T extends string>(key: string, values: readonly T[], fallback?: T): T | undefined {
    const value = this.fields[key];
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value === "string" && (values as readonly string[]).includes(value)) {
      return value as T;
    }
    this.problem(`${key} must be ${listed(values)}`);
    return undefined;
  }

  wholeNumber(key: string, fallback: number): number | undefined {
    const value = this.fields[key];
    if (value === undefined) return fallback;
    if (typeof value === "number" && Number.isInteger(value) && value >= 1) return value;
    this.problem(`${key} must be a whole number of at least 1`);
    return undefined;
  }

  flag(key: string, fallback: boolean): boolean | undefined {
    const value = this.fields[key];
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    this.problem(`${key} must be true or false`);
    return undefined;
  }

  object(key: string): Fields | undefined {
    const value = this.fields[key];
    if (isObject(value)) return value;
    this.problem(`${key} must be an object`);
    return undefined;
  }
}

const originProblem = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "url must be an origin such as https://cms.example.com";
  }
  const local = LOCAL_HOSTS.includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
    return "url must be https (http only for localhost and 127.0.0.1)";
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    return "url must be an origin with no path, query or fragment";
  }
  return undefined;
};

/** What could be read of one instance; the later checks name a refused one's id and group too. */
interface ReadInstance {
  id?: string | undefined;
  group?: string | undefined;
  instance?: FleetInstance;
}

const readInstance = (value: unknown, position: number, problems: string[]): ReadInstance => {
  if (!isObject(value)) {
    problems.push(`instance ${position + 1}: must be an object`);
    return {};
  }
  const named = typeof value.id === "string" && value.id !== "";
  const reader = new Reader(
    named ? `instance "${String(value.id)}"` : `instance ${position + 1}`,
    value,
    problems,
  );
  const before = problems.length;
  reader.unknownKeys(["id", "runtime", "group", "url", "timeoutMs", "slowMs", "reads", "standby"]);
  const id = reader.text("id");
  const runtime = reader.oneOf("runtime", RUNTIMES);
  const group = reader.text("group");
  const url = reader.text("url");
  const timeoutMs = reader.wholeNumber("timeoutMs", DEFAULT_TIMEOUT_MS);
  const slowMs = reader.wholeNumber("slowMs", DEFAULT_SLOW_MS);
  const reads = reader.flag("reads", true);
  const standby = reader.flag("standby", false);
  if (url !== undefined) {
    const problem = originProblem(url);
    if (problem !== undefined) reader.problem(problem);
  }
  if (timeoutMs !== undefined && slowMs !== undefined && slowMs >= timeoutMs) {
    reader.problem(`slowMs (${slowMs}) must be under timeoutMs (${timeoutMs})`);
  }
  if (
    problems.length > before ||
    id === undefined ||
    runtime === undefined ||
    group === undefined ||
    url === undefined ||
    timeoutMs === undefined ||
    slowMs === undefined ||
    reads === undefined ||
    standby === undefined
  ) {
    return { id, group };
  }
  return {
    id,
    group,
    instance: { id, runtime, group, url: new URL(url).origin, timeoutMs, slowMs, reads, standby },
  };
};

const readGroups = (
  value: Fields | undefined,
  problems: string[],
): Record<string, { database: Database }> => {
  const groups: Record<string, { database: Database }> = {};
  for (const [name, group] of Object.entries(value ?? {})) {
    if (!isObject(group)) {
      problems.push(`group "${name}": must be an object`);
      continue;
    }
    const reader = new Reader(`group "${name}"`, group, problems);
    reader.unknownKeys(["database"]);
    const database = reader.oneOf("database", DATABASES);
    if (database !== undefined) groups[name] = { database };
  }
  return groups;
};

const readHealth = (value: unknown, problems: string[]): FleetHealthSettings | undefined => {
  if (value === undefined) return DEFAULT_HEALTH;
  if (!isObject(value)) {
    problems.push("health: must be an object");
    return undefined;
  }
  const reader = new Reader("health", value, problems);
  reader.unknownKeys(["path", "probeMinutes", "failureThreshold", "openSeconds"]);
  const path = value.path === undefined ? DEFAULT_HEALTH.path : reader.text("path");
  if (path !== undefined && !path.startsWith("/")) reader.problem("path must start with /");
  const probeMinutes = reader.wholeNumber("probeMinutes", DEFAULT_HEALTH.probeMinutes);
  const failureThreshold = reader.wholeNumber("failureThreshold", DEFAULT_HEALTH.failureThreshold);
  const openSeconds = reader.wholeNumber("openSeconds", DEFAULT_HEALTH.openSeconds);
  if (
    path === undefined ||
    probeMinutes === undefined ||
    failureThreshold === undefined ||
    openSeconds === undefined
  ) {
    return undefined;
  }
  return { path, probeMinutes, failureThreshold, openSeconds };
};

/** Reads a `fleet.json`, or says what is wrong with it: which instance, which field. */
export const parseFleetManifest = (input: unknown): ParsedFleetManifest => {
  if (!isObject(input)) return { ok: false, problems: ["fleet manifest: must be an object"] };
  const problems: string[] = [];
  const reader = new Reader("fleet manifest", input, problems);
  reader.unknownKeys(["project", "router", "health", "groups", "instances"]);
  const project = reader.text("project");

  const routerFields = reader.object("router");
  const routerReader = new Reader("router", routerFields ?? {}, problems);
  routerReader.unknownKeys(["kind", "host"]);
  const kind = routerFields && routerReader.oneOf("kind", ROUTER_KINDS, "cloudflare-worker");
  const host = routerFields && routerReader.text("host");

  const health = readHealth(input.health, problems);
  const groups = readGroups(reader.object("groups"), problems);

  const listedInstances = Array.isArray(input.instances) ? input.instances : undefined;
  if (listedInstances === undefined || listedInstances.length === 0) {
    reader.problem("instances must be a list of at least one instance");
  }
  const read = (listedInstances ?? []).map((value, position) =>
    readInstance(value, position, problems),
  );

  const counts = new Map<string, number>();
  for (const { id } of read) {
    if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    if (count > 1) problems.push(`instance "${id}": the id is used by ${count} instances`);
  }
  for (const { id, group } of read) {
    if (
      id !== undefined &&
      group !== undefined &&
      isObject(input.groups) &&
      !(group in input.groups)
    ) {
      problems.push(`instance "${id}": group "${group}" is not declared in groups`);
    }
  }
  for (const name of Object.keys(groups)) {
    if (!read.some(({ group }) => group === name)) {
      problems.push(`group "${name}": no instance is in it`);
    }
  }
  const instances = read.flatMap(({ instance }) => (instance === undefined ? [] : [instance]));
  if (problems.length === 0 && !instances.some((instance) => instance.reads)) {
    reader.problem("no instance serves reads");
  }

  if (
    problems.length > 0 ||
    project === undefined ||
    kind === undefined ||
    host === undefined ||
    health === undefined
  ) {
    return { ok: false, problems: [...new Set(problems)] };
  }
  return {
    ok: true,
    manifest: { project, router: { kind, host }, health, groups, instances },
  };
};

/** The group that takes writes: the first instance's. */
export const writeGroup = (manifest: FleetManifest): string => manifest.instances[0]!.group;
