import type { Value } from "@camis/expr";

// The content API's row-level decisions, copied into each generated Strapi project below the
// Ring 1 runtime as src/permissions/api-conditions.ts, then followed by the project's own rules.
// Pure: nothing here touches Strapi, so every decision is testable on its own.

export type RecordData = Record<string, Value>;

export type ConditionFilter =
  | {
      kind: "eq";
      variable: string;
      value: { kind: "literal"; value: Value } | { kind: "user"; variable: string };
    }
  /** A part that reads only the caller: Ring 1 decides it once per request. */
  | { kind: "caller"; test: (data: RecordData) => boolean }
  | { kind: "and" | "or"; args: ConditionFilter[] };

export interface Condition {
  /** Ring 1: whether the condition holds for a record and its caller; an error denies. */
  test: (data: RecordData) => boolean;
  /** The same condition as a filter over rows; null when it has none (then no list uses it). */
  filter: ConditionFilter | null;
}

/** A role holds an action outright, or only where one of its conditions holds. */
export type Holding = true | readonly Condition[];

export interface RoleRules {
  read?: Holding;
  create?: Holding;
  update?: Holding;
  delete?: Holding;
  /** Fields the server fills from the session user when the role creates an entry. */
  assign: readonly string[];
  /**
   * Relations the role's update conditions read a path through. They are checked on the entry
   * before the write, so an update writing one could move the entry where they would refuse it.
   */
  pathRelations?: readonly string[];
}

export interface RecordVariable {
  field: string;
  /** `record.<relation>Id`: the id of the entry an owning relation points at. */
  relation: boolean;
  /**
   * `record.<relation>.<field>`: read off the entry the relation `field` holds, as this names it
   * there. Absent where the relation holds none, so a condition reading it denies.
   */
  through?: { field: string; relation: boolean };
}

/** What a write through a relation attribute changes besides the entry written. */
export interface RelationWrite {
  target: string;
  /** Both sides declare the link, so it shows on the entry at the other end too. */
  mirrored: boolean;
  /** This side holds one entry at most: a write replaces its last link. */
  toOne: boolean;
  /** The other side holds one entry at most: linking it takes it from its last holder. */
  exclusive: boolean;
  /**
   * The roles that may not write it: an inverse that moves entries of a type the role does not
   * update, or updates under a condition reading the moved link, which only a check of the entry
   * as written would decide.
   */
  refusedTo?: readonly string[];
}

export interface TypeRules {
  /** The type has rules of its own; otherwise it is served only for what it reaches. */
  own: boolean;
  /** Field defaults Strapi fills on create when a field is omitted, by record variable. */
  defaults: Readonly<Record<string, Value>>;
  /** The relation attributes whose writes change another entry the rules guard. */
  relations: Readonly<Record<string, RelationWrite>>;
  /** The record variables the type's conditions read. */
  variables: Readonly<Record<string, RecordVariable>>;
  /** Core actions the router opens with `auth: false`: Strapi asks no role there. */
  open: readonly string[];
  /** Every field a grant on the type assigns: no caller writes one (`withoutAssigned`). */
  assign: readonly string[];
  /** Roles flagged admin, which no condition restricts. */
  admins: readonly string[];
  /**
   * What a custom API token may do here, within its own scopes; absent or empty, nothing. An action
   * a role holds under a condition is not among them, and a type that reaches entries no rule
   * narrows (a file's related ones, a polymorphic relation's) names none.
   */
  tokens?: readonly TokenAction[];
  roles: Readonly<Record<string, RoleRules>>;
}

export type TokenAction = "read" | "create" | "update" | "delete";

/**
 * How a type or component reaches a conditioned type: a relation, a component, a zone, or a media
 * field (whose file's `related` entries are every entry the file is attached to).
 */
export type HolderLink =
  | { relation: string }
  | { component: string }
  | { zone: readonly string[] }
  | { media: true }
  /** A polymorphic relation or inverse: its entries may be of any type. */
  | { polymorphic: true };

export interface Holder {
  /** Every attribute `populate=*` populates. */
  populatable: readonly string[];
  /**
   * The relations Strapi adds that the graph does not walk (an admin's createdBy, the user's
   * role): a filter on one answers what the caller may not read, whatever its value.
   */
  unwalked: readonly string[];
  /** The attributes that lead to a conditioned type, directly or further on. */
  links: Readonly<Record<string, HolderLink>>;
}

/** A type's or component's media fields, and its attributes that hold one further down. */
export interface MediaHolder {
  fields: readonly string[];
  nested: Readonly<Record<string, { component: string } | { zone: readonly string[] }>>;
}

/**
 * What the media checks read: present when a role the rules restrict (or an `auth: false` route)
 * writes a type with a media field, or a restricted role writes files.
 */
export interface Uploads {
  /** Roles flagged admin, which no check restricts. */
  admins: readonly string[];
  /** The upload extension records each file's uploader (a restricted role writes files). */
  uploaderRecorded: boolean;
  /** Every content type and component with a media field at some depth, by uid. */
  holders: Readonly<Record<string, MediaHolder>>;
  /**
   * Each content type with a media field, by uid: the roles holding read and update on it
   * outright, which decide on its entries when it has no rules of its own.
   */
  grants: Readonly<Record<string, { read: readonly string[]; update: readonly string[] }>>;
}

/**
 * How an attribute is written: a scalar (Strapi validates its value), a relation, a polymorphic
 * relation (whose items name their `__type`) or a media field, each to one entry at most or to
 * many; a component or a dynamic zone.
 */
export type AttributeShape =
  | "scalar"
  | "relation"
  | "toOneRelation"
  | "polymorphic"
  | "toOnePolymorphic"
  | "media"
  | "toOneMedia"
  | { component: string; repeatable: boolean }
  | { zone: readonly string[] };

/** The project's rules per type uid, and the holders (types and components) that reach. */
export interface Tables {
  rules: Readonly<Record<string, TypeRules>>;
  holders: Readonly<Record<string, Holder>>;
  /** The writable attributes of every type the controllers serve and every component they embed. */
  shapes: Readonly<Record<string, Readonly<Record<string, AttributeShape>>>>;
  uploads?: Uploads;
}

/** A result or why there is none; both sides name both fields, so either reads without narrowing. */
export type Checked<T> =
  | { ok: true; value: T; message?: undefined }
  | { ok: false; value?: undefined; message: string };

/** The entries of a conditioned type a write links, by document id or row id. */
export interface RelationRef {
  target: string;
  documentIds: string[];
  ids: number[];
}

export interface SessionUser {
  id: Value;
  documentId: string | null;
  email: Value;
  role: string;
}

export type Caller =
  | { kind: "unrestricted"; user: SessionUser | null; assign: readonly string[] }
  | {
      kind: "role";
      role: string;
      user: SessionUser | null;
      rules: RoleRules | null;
      assign: readonly string[];
    }
  /** A custom API token: Strapi holds it to its scopes, and camis to what the rules open to it. */
  | { kind: "token"; user: null; assign: readonly string[]; may: readonly TokenAction[] }
  | { kind: "refused" };

export type RecordAction = "read" | "update" | "delete";
export type Verdict = "allow" | "notFound" | "forbidden";

/** users-permissions' role for a request that carries no session. */
const GUEST_ROLE = "public";
/** A request users-permissions authenticated with no session: the public role's. */
const GUEST_STATE = { auth: { strategy: { name: "users-permissions" } } };
/**
 * A filter no row satisfies, not even the all-NULL row a LEFT JOIN gives an entry with no link:
 * `id IS NULL` alone would match that one.
 */
const NO_ROWS: Record<string, unknown> = {
  $and: [{ id: { $null: true } }, { id: { $notNull: true } }],
};
/**
 * Beside a scope on a joined relation: Strapi LEFT JOINs a filtered relation, so an entry with no
 * link joins an all-NULL row, which a scope may satisfy (`owner IS NULL`) as may the client's own
 * filter (`title IS NULL`); "none" and "one you cannot read" must answer alike.
 */
const LINKED: Record<string, unknown> = { id: { $notNull: true } };

const field = (source: unknown, key: string): unknown =>
  typeof source === "object" && source !== null
    ? (source as Record<string, unknown>)[key]
    : undefined;

/**
 * A table's own entry for a key a caller chose (a role name, an attribute name), never one
 * inherited from Object.prototype: a role named "constructor" names no rules.
 */
export const own = <T>(
  table: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined =>
  table !== undefined && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value as Ring 1 sees it: a date as its ISO string, anything without a form as null. */
const asValue = (raw: unknown): Value => {
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return raw;
  if (raw instanceof Date) return raw.toISOString();
  return null;
};

const strategyOf = (state: unknown): unknown =>
  field(field(field(state, "auth"), "strategy"), "name");

/**
 * The content API token strategy of Strapi 5.67 (@strapi/admin strategies/content-api-token),
 * whose ctx.state.auth.credentials is the stored token, its `type` one of TOKEN_TYPES.
 */
export const TOKEN_STRATEGY = "content-api-token";
/** The token types that read every type, so no polymorphic list is ever unreadable to them. */
const READING_TOKENS = ["full-access", "read-only"];

const tokenType = (state: unknown): unknown =>
  field(field(field(state, "auth"), "credentials"), "type");

/**
 * Whether the request carries a custom API token. Strapi checks one against its own scopes, but it
 * is no role or user a condition could be decided for: camis serves it only the actions of a type
 * the rules open to it (`TypeRules.tokens`), and the upload API not at all.
 */
export const customToken = (state: unknown): boolean =>
  strategyOf(state) === TOKEN_STRATEGY && tokenType(state) === "custom";

/** The 403 message for a custom API token whose action the rules do not open to it, or whose type. */
export const CUSTOM_TOKEN_REFUSAL =
  "A custom API token may not do this here, whatever its scopes: use an account whose role may, or a full-access token (or a read-only one, to read)";

/**
 * Who is asking, from Strapi's ctx.state. A route opened with `auth: false` and a content API
 * token that reads every type (full-access, read-only; it stands for no role and no user) read
 * every row, as Strapi's own do; a custom token is held to what the rules open to it, and refused
 * where that is nothing, as one of a type Strapi does not issue is; a session acts as its
 * users-permissions role, an admin role unrestricted; a request with no session acts as the public
 * role. Anything else — a session whose role was not loaded, an unknown strategy — is
 * refused rather than guessed at.
 */
export const callerOf = (rules: TypeRules, state: unknown, action: string): Caller => {
  if (rules.open.includes(action))
    return { kind: "unrestricted", user: null, assign: rules.assign };
  if (customToken(state))
    return (rules.tokens ?? []).length > 0
      ? { kind: "token", user: null, assign: [], may: rules.tokens! }
      : { kind: "refused" };
  if (strategyOf(state) === TOKEN_STRATEGY)
    return READING_TOKENS.includes(tokenType(state) as string)
      ? { kind: "unrestricted", user: null, assign: rules.assign }
      : { kind: "refused" };
  const sessionUser = field(state, "user");
  if (sessionUser !== undefined && sessionUser !== null) {
    const role = field(field(sessionUser, "role"), "type");
    if (typeof role !== "string") return { kind: "refused" };
    const documentId = field(sessionUser, "documentId");
    const user: SessionUser = {
      id: asValue(field(sessionUser, "id")),
      documentId: typeof documentId === "string" ? documentId : null,
      email: asValue(field(sessionUser, "email")),
      role,
    };
    const roleRules = own(rules.roles, role) ?? null;
    const assign = roleRules?.assign ?? [];
    if (rules.admins.includes(role)) return { kind: "unrestricted", user, assign };
    return { kind: "role", role, user, rules: roleRules, assign };
  }
  if (strategyOf(state) === "users-permissions") {
    const roleRules = own(rules.roles, GUEST_ROLE) ?? null;
    return {
      kind: "role",
      role: GUEST_ROLE,
      user: null,
      rules: roleRules,
      assign: roleRules?.assign ?? [],
    };
  }
  return { kind: "refused" };
};

/** The caller's user variables; none for a guest, so a condition naming one denies. */
const userData = (user: SessionUser | null): RecordData =>
  user === null ? {} : { "user.id": user.id, "user.email": user.email, "user.role": user.role };

/** The record variables of one stored row (as loaded by `recordQuery`). */
export const recordData = (rules: TypeRules, row: unknown): RecordData => {
  const data: RecordData = {};
  for (const [name, variable] of Object.entries(rules.variables)) {
    const raw = field(row, variable.field);
    if (variable.through !== undefined) {
      if (!isRecord(raw)) continue;
      const read = field(raw, variable.through.field);
      data[name] = variable.through.relation ? asValue(field(read, "id") ?? null) : asValue(read);
      continue;
    }
    data[name] = variable.relation ? asValue(field(raw, "id") ?? null) : asValue(raw);
  }
  return data;
};

const holds = (holding: Holding, data: RecordData): boolean =>
  holding === true || holding.some((condition) => condition.test(data));

const strapiFilter = (
  node: ConditionFilter,
  rules: TypeRules,
  user: SessionUser | null,
): Record<string, unknown> | boolean => {
  if (node.kind === "caller") return node.test(userData(user));
  if (node.kind === "eq") {
    let value: Value;
    if (node.value.kind === "user") {
      // A guest has no user value; Ring 1 denies the comparison, so it matches no row.
      if (user === null) return false;
      value = userData(user)[node.value.variable] ?? null;
    } else value = node.value.value;
    const variable = rules.variables[node.variable];
    if (variable === undefined) return false;
    const test = value === null ? { $null: true } : { $eq: value };
    // A relation path meets only an entry its relation holds, as Ring 1 leaves it unbound otherwise.
    if (variable.through !== undefined)
      return {
        [variable.field]: {
          ...LINKED,
          [variable.through.field]: variable.through.relation ? { id: test } : test,
        },
      };
    return { [variable.field]: variable.relation ? { id: test } : test };
  }
  const args = node.args.map((a) => strapiFilter(a, rules, user));
  const absorbing = node.kind === "or";
  if (args.includes(absorbing)) return absorbing;
  const rest = args.filter((a): a is Record<string, unknown> => typeof a !== "boolean");
  if (rest.length === 0) return !absorbing;
  return rest.length === 1 ? rest[0]! : { [node.kind === "and" ? "$and" : "$or"]: rest };
};

/**
 * The filter that narrows a list to the rows the caller may read, or null when nothing narrows
 * it. A role reading under several conditions reads the rows any of them lets through.
 */
export const listFilter = (rules: TypeRules, caller: Caller): Record<string, unknown> | null => {
  if (caller.kind === "unrestricted" || !rules.own) return null;
  if (caller.kind === "refused") return NO_ROWS;
  if (caller.kind === "token") return caller.may.includes("read") ? null : NO_ROWS;
  const holding = caller.rules?.read;
  if (holding === undefined) return NO_ROWS;
  if (holding === true) return null;
  const branches: ConditionFilter[] = [];
  for (const condition of holding) {
    // Generation refuses a read condition with no filter; should one arrive, it lists nothing.
    if (condition.filter === null) return NO_ROWS;
    branches.push(condition.filter);
  }
  const filter = strapiFilter({ kind: "or", args: branches }, rules, caller.user);
  if (filter === true) return null;
  return filter === false ? NO_ROWS : filter;
};

/** The client's filters, narrowed by the scope: `$and`, so no filter of the client's can widen it. */
export const scopedFilters = (
  clientFilters: unknown,
  scope: Record<string, unknown>,
): Record<string, unknown> => {
  const empty =
    clientFilters === undefined ||
    clientFilters === null ||
    (typeof clientFilters === "object" && Object.keys(clientFilters).length === 0);
  return empty ? scope : { $and: [clientFilters, scope] };
};

/** What to load of an entry's rows (every version and locale) to decide on it. */
export const recordQuery = (rules: TypeRules, documentId: string): Record<string, unknown> => {
  const variables = Object.values(rules.variables);
  const scalars = variables.filter((v) => !v.relation).map((v) => v.field);
  // Each relation read: its id, and the fields and relations of its entry a path reads.
  const populate = new Map<string, { select: string[]; populate: Record<string, unknown> }>();
  for (const v of variables.filter((x) => x.relation)) {
    const entry = populate.get(v.field) ?? { select: ["id"], populate: {} };
    if (v.through?.relation === true) entry.populate[v.through.field] = { select: ["id"] };
    else if (v.through !== undefined && !entry.select.includes(v.through.field))
      entry.select.push(v.through.field);
    populate.set(v.field, entry);
  }
  return {
    where: { documentId },
    select: ["id", ...scalars],
    ...(populate.size > 0
      ? {
          populate: Object.fromEntries(
            [...populate].map(([relation, entry]) => [
              relation,
              Object.keys(entry.populate).length > 0 ? entry : { select: entry.select },
            ]),
          ),
        }
      : {}),
  };
};

/**
 * Whether the caller may act on an entry, given every row it has. An entry the caller may not
 * read is not found, as on a list; one it may read but not change is forbidden. Every row must
 * pass, so no version or locale of an entry slips through on another's account.
 */
export const recordVerdict = (
  rules: TypeRules,
  caller: Caller,
  action: RecordAction,
  rows: readonly unknown[],
): Verdict => {
  if (caller.kind === "unrestricted" || !rules.own) return "allow";
  if (caller.kind === "refused") return "forbidden";
  if (rows.length === 0) return "notFound";
  if (caller.kind === "token") return caller.may.includes(action) ? "allow" : "forbidden";
  const user = userData(caller.user);
  const data = rows.map((row) => ({ ...recordData(rules, row), ...user }));
  const read = caller.rules?.read;
  if (action === "read") {
    return read !== undefined && data.every((d) => holds(read, d)) ? "allow" : "notFound";
  }
  if (read !== undefined && !data.every((d) => holds(read, d))) return "notFound";
  const holding = caller.rules?.[action];
  return holding !== undefined && data.every((d) => holds(holding, d)) ? "allow" : "forbidden";
};

/** A field as a create sends it, or the default Strapi fills when it is omitted. */
const sentOrDefault = (rules: TypeRules, name: string, data: unknown, key: string): Value => {
  const sent = isRecord(data) ? own(data, key) : undefined;
  if (sent !== undefined) return asValue(sent);
  return own(rules.defaults, name) ?? null;
};

/**
 * Whether the caller may create an entry from `data` (assigned fields already removed): its
 * fields as sent (an omitted one as its default), and each assigned relation as the caller's id.
 */
export const createVerdict = (
  rules: TypeRules,
  caller: Caller,
  data: unknown,
): "allow" | "forbidden" => {
  if (caller.kind === "unrestricted" || !rules.own) return "allow";
  if (caller.kind === "refused") return "forbidden";
  if (caller.kind === "token") return caller.may.includes("create") ? "allow" : "forbidden";
  const holding = caller.rules?.create;
  if (holding === undefined) return "forbidden";
  if (holding === true) return "allow";
  const record: RecordData = {};
  for (const [name, variable] of Object.entries(rules.variables)) {
    // No entry is written yet for a relation path to be read off: unbound, it denies.
    if (variable.through !== undefined) continue;
    record[name] = variable.relation
      ? caller.assign.includes(variable.field)
        ? (caller.user?.id ?? null)
        : null
      : sentOrDefault(rules, name, data, variable.field);
  }
  return holds(holding, { ...record, ...userData(caller.user) }) ? "allow" : "forbidden";
};

/**
 * The request's data without the fields any grant on the type assigns, whoever writes: each names
 * who made the row, so a caller whose own role assigns nothing (an admin role included) can neither
 * set nor move one, or a row could be taken from its owner and go with the taker's account.
 */
export const withoutAssigned = (
  rules: TypeRules,
  data: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([key]) => !rules.assign.includes(key)));

/** Whether an update's data writes a relation the caller's update conditions read a path through. */
export const movesPath = (caller: Caller, data: Record<string, unknown>): boolean =>
  caller.kind === "role" &&
  (caller.rules?.pathRelations ?? []).some((relation) => own(data, relation) !== undefined);

/**
 * Whether the data writes an inverse the caller's role may not write; a custom token none that any
 * role may not, since what it may update at the other end is not read off its scopes here.
 */
export const writesRefusedInverse = (
  rules: TypeRules,
  caller: Caller,
  data: Record<string, unknown>,
): boolean =>
  Object.entries(rules.relations).some(([attribute, write]) => {
    const refusedTo = write.refusedTo ?? [];
    const refused =
      caller.kind === "token"
        ? refusedTo.length > 0
        : caller.kind === "role" && refusedTo.includes(caller.role);
    return refused && own(data, attribute) !== undefined;
  });

/** Each relation the caller's role assigns set to the session user; left unset when there is none. */
export const assignedValues = (caller: Caller): Record<string, unknown> => {
  if (caller.kind === "refused" || caller.user === null || caller.user.documentId === null)
    return {};
  const documentId = caller.user.documentId;
  return Object.fromEntries(caller.assign.map((f) => [f, { set: [{ documentId }] }]));
};

/** The caller as a type it reaches sees it: no route of that type is open to it here. */
const reachCaller = (tables: Tables, uid: string, state: unknown): Caller | undefined => {
  const rules = own(tables.rules, uid);
  return rules === undefined || !rules.own ? undefined : callerOf(rules, state, "");
};

/** The filter a populate or a relation filter into `uid` carries for the caller; null: none. */
const reachScope = (
  tables: Tables,
  uid: string,
  state: unknown,
): Record<string, unknown> | null => {
  const caller = reachCaller(tables, uid, state);
  return caller === undefined ? null : listFilter(own(tables.rules, uid)!, caller);
};

const both = (
  a: unknown,
  scope: Record<string, unknown> | null,
): Record<string, unknown> | undefined => {
  const present = a !== undefined && a !== null && !(isRecord(a) && Object.keys(a).length === 0);
  if (scope === null) return present ? (a as Record<string, unknown>) : undefined;
  return present ? { $and: [a, scope] } : scope;
};

/** A populate in any of Strapi's forms as `{ attribute: true | options }`. */
const normalisePopulate = (
  tables: Tables,
  holder: string,
  populate: unknown,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const add = (path: string[], entry: unknown): void => {
    const [head, ...rest] = path;
    if (head === undefined || head === "") return;
    if (rest.length === 0) {
      out[head] = merge(own(out, head), entry);
      return;
    }
    const existing = own(out, head);
    const options = isRecord(existing) ? existing : {};
    out[head] = { ...options, populate: merge(options.populate, toPaths(rest)) };
  };
  const toPaths = (path: string[]): Record<string, unknown> =>
    path.length === 1 ? { [path[0]!]: true } : { [path[0]!]: { populate: toPaths(path.slice(1)) } };
  const fromString = (text: string): void => {
    for (const part of text.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "*") {
        for (const attribute of own(tables.holders, holder)?.populatable ?? [])
          add([attribute], true);
      } else add(trimmed.split("."), true);
    }
  };
  if (populate === true) fromString("*");
  else if (typeof populate === "string") fromString(populate);
  else if (Array.isArray(populate)) {
    for (const item of populate) if (typeof item === "string") fromString(item);
  } else if (isRecord(populate)) {
    for (const [key, entry] of Object.entries(populate)) {
      if (entry === false) continue;
      add([key], entry === "*" ? true : entry);
    }
  }
  return out;
};

/** Two populate entries for one attribute as one: options merged, nested populates merged. */
const merge = (a: unknown, b: unknown): unknown => {
  if (a === undefined || a === true)
    return b === undefined ? a : b === true && a === true ? true : b;
  if (b === undefined || b === true) return a;
  if (isRecord(a) && isRecord(b)) {
    const merged: Record<string, unknown> = { ...a, ...b };
    if (a.populate !== undefined && b.populate !== undefined)
      merged.populate = { ...asObject(a.populate), ...asObject(b.populate) };
    return merged;
  }
  return b;
};
const asObject = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : { "*": value };

/** The paths a sort names, each as its attribute segments. */
const sortPaths = (sort: unknown): string[][] => {
  if (typeof sort === "string")
    return sort
      .split(",")
      .map((s) => s.trim().split(":")[0]!.split("."))
      .filter((p) => p[0] !== "");
  if (Array.isArray(sort)) return sort.flatMap(sortPaths);
  if (isRecord(sort))
    return Object.entries(sort).flatMap(([key, value]) =>
      isRecord(value) ? sortPaths(value).map((p) => [key, ...p]) : [[key]],
    );
  return [];
};

/** Whether a sort path crosses a relation into a type the caller reads under a condition. */
const sortLeaks = (tables: Tables, holder: string, path: string[], state: unknown): boolean => {
  const [head, ...rest] = path;
  if (head === undefined || rest.length === 0) return false;
  const known = own(tables.holders, holder);
  const link = own(known?.links, head);
  // Through an attribute camis does not know (the user's role), the order is an oracle on it.
  if (link === undefined) return known !== undefined && !known.populatable.includes(head);
  if ("relation" in link) {
    if (reachScope(tables, link.relation, state) !== null) return true;
    return sortLeaks(tables, link.relation, rest, state);
  }
  if ("component" in link) return sortLeaks(tables, link.component, rest, state);
  return false;
};

const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });

/**
 * A filter with every relation into a conditioned type narrowed to the rows the caller reads.
 * Each relation or component filter becomes its own item of an `$and` at its level, with the
 * scope beside the client's filter on that same relation (so both share its join): Strapi merges
 * a relation's processed where into its parent with Object.assign, so two of them side by side,
 * or one beside the client's own `$and`, would otherwise overwrite each other.
 *
 * Under a client's `$not` (`negated`) a relation into a conditioned type is refused: SQL's NOT of
 * an unknown is unknown, so a row whose scope reads a NULL (an entry with no owner) would drop out
 * of a right guess and stay in a wrong one. Everywhere else the scope sits in a positive `$and`
 * (a client's `$or`, `$ne`, `$notIn` or `$null` included), where an unknown never matches.
 */
const scopeFilters = (
  tables: Tables,
  holder: string,
  filters: unknown,
  state: unknown,
  negated = false,
): Checked<unknown> => {
  if (Array.isArray(filters)) {
    const items: unknown[] = [];
    for (const item of filters) {
      const scoped = scopeFilters(tables, holder, item, state, negated);
      if (!scoped.ok) return scoped;
      items.push(scoped.value);
    }
    return { ok: true, value: items };
  }
  if (!isRecord(filters)) return { ok: true, value: filters };
  const rest: Record<string, unknown> = {};
  const lifted: Record<string, unknown>[] = [];
  const known = own(tables.holders, holder);
  for (const [key, value] of Object.entries(filters)) {
    const link = key.startsWith("$") ? undefined : own(known?.links, key);
    // Strapi checks neither a populate's filters nor a relation filter's inner ones against the
    // caller's grants: on a relation camis does not walk (the user's role) any filter, `role: 3`
    // as much as `role.name`, would answer what the caller may not read.
    if (link === undefined && known?.unwalked.includes(key) === true)
      return refuse(`Invalid filter through ${key}`);
    let scoped: Checked<unknown> = { ok: true, value };
    if (key === "$and" || key === "$or" || key === "$not") {
      scoped = scopeFilters(tables, holder, value, state, negated || key === "$not");
    } else if (link !== undefined && "relation" in link) {
      scoped = relationFilter(tables, link.relation, key, value, state, negated);
    } else if (link !== undefined && "component" in link) {
      scoped = scopeFilters(tables, link.component, value, state, negated);
    }
    if (!scoped.ok) return scoped;
    if (link !== undefined && ("relation" in link || "component" in link))
      lifted.push({ [key]: scoped.value });
    else rest[key] = scoped.value;
  }
  if (lifted.length === 0) return { ok: true, value: rest };
  return {
    ok: true,
    value: { $and: [...(Object.keys(rest).length > 0 ? [rest] : []), ...lifted] },
  };
};

/** One relation's filter, scoped to the rows of `target` the caller reads. */
const relationFilter = (
  tables: Tables,
  target: string,
  key: string,
  value: unknown,
  state: unknown,
  negated: boolean,
): Checked<unknown> => {
  const scope = reachScope(tables, target, state);
  if (negated && scope !== null) return refuse(`Invalid $not around the relation filter ${key}`);
  const client = relationTest(key, value, scope !== null);
  if (!client.ok) return client;
  const inner = scopeFilters(tables, target, client.value, state, negated);
  if (!inner.ok) return inner;
  if (scope === null) return inner;
  const present = both(inner.value, null);
  return {
    ok: true,
    value: { $and: [...(present === undefined ? [] : [present]), LINKED, scope] },
  };
};

const GROUPS = ["$and", "$or", "$not"];

/** A boolean as Strapi's parseType reads one from a query string; undefined for anything else. */
const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === "boolean") return value;
  if (["true", "t", "1", 1].includes(value as string | number)) return true;
  if (["false", "f", "0", 0].includes(value as string | number)) return false;
  return undefined;
};

/**
 * A relation's filter as one on the related rows' attributes. Strapi reads a bare value, or a
 * lone operator, on the relation itself as a test of the related id; written so, it can sit
 * beside the scope. "Has none" (`$null`) across a conditioned relation is refused: it would count
 * an entry the caller cannot read as none, and only a negation could ask for "none readable".
 * `$notNull` asks for a readable entry. Either operator's value is read as Strapi's parseType reads
 * a boolean ("true", "t", "1", "false", "f", "0"); anything else is refused rather than guessed.
 */
const relationTest = (key: string, value: unknown, conditioned: boolean): Checked<unknown> => {
  if (!isRecord(value)) return { ok: true, value: { id: value } };
  const keys = Object.keys(value);
  const operators = keys.filter((k) => k.startsWith("$"));
  if (operators.length === 0) return { ok: true, value };
  if (operators.length !== keys.length || operators.length > 1)
    return refuse(`Invalid filter on the relation ${key}: one operator, or attributes`);
  const operator = operators[0]!;
  if (GROUPS.includes(operator)) return { ok: true, value };
  if (operator === "$null" || operator === "$notNull") {
    if (!conditioned) return { ok: true, value: { id: value } };
    const flag = parseBoolean(value[operator]);
    if (flag === undefined) return refuse(`Invalid ${operator} on the relation ${key}`);
    const none = operator === "$null" ? flag : !flag;
    if (none) return refuse(`Invalid $null on the relation ${key}`);
    return { ok: true, value: { id: { $notNull: true } } };
  }
  return { ok: true, value: { id: value } };
};

/**
 * Whether a file's populate asks for its `related` entries, in any form and at any depth: a
 * `related` or `*` anywhere in a string, an array item or a key, an entry's own populate or a
 * zone's `on`. Conservative past the file: a `*` under its folder is refused as well.
 */
export const populatesRelated = (populate: unknown): boolean => {
  if (populate === true) return true;
  if (typeof populate === "string")
    return populate.split(",").some((part) =>
      part
        .trim()
        .split(".")
        .some((segment) => segment === "related" || segment === "*"),
    );
  if (Array.isArray(populate)) return populate.some(populatesRelated);
  if (!isRecord(populate)) return false;
  return Object.entries(populate).some(([key, entry]) => {
    if (entry === false || entry === "false") return false;
    if (populatesRelated(key)) return true;
    if (typeof entry === "string" && entry !== "true") return populatesRelated(entry);
    if (Array.isArray(entry)) return populatesRelated(entry);
    if (!isRecord(entry)) return false;
    return (
      populatesRelated(entry.populate ?? false) ||
      (isRecord(entry.on) && Object.values(entry.on).some((f) => populatesRelated({ [key]: f })))
    );
  });
};

/** One populate entry for an attribute of `holder`, scoped; a message when it cannot be. */
const scopeEntry = (
  tables: Tables,
  link: HolderLink,
  entry: unknown,
  state: unknown,
): Checked<unknown> => {
  const options = isRecord(entry) ? entry : {};
  if ("polymorphic" in link) return refuse("Invalid populate of a polymorphic relation");
  if ("media" in link) {
    // A file's related entries are polymorphic: no filter of one type's narrows them.
    return populatesRelated(options.populate)
      ? { ok: false, message: "Invalid populate of a file's related entries" }
      : { ok: true, value: entry };
  }
  if ("zone" in link) {
    const fragments: Record<string, unknown> = {};
    const shared = options.populate;
    const on = isRecord(options.on) ? options.on : {};
    if (shared === undefined && !isRecord(options.on)) return { ok: true, value: entry };
    for (const component of link.zone) {
      const fragment =
        own(on, component) ?? (shared === undefined ? undefined : { populate: shared });
      if (fragment === undefined) continue;
      const unknown = unknownParameter(fragment, POPULATE_PARAMETERS);
      if (unknown !== undefined) return refuse(`Invalid populate parameter ${unknown}`);
      const scoped = scopeEntry(tables, { component }, fragment, state);
      if (!scoped.ok) return { ok: false, message: scoped.message };
      fragments[component] = scoped.value;
    }
    const rest = Object.fromEntries(
      Object.entries(options).filter(([key]) => key !== "populate" && key !== "on"),
    );
    return { ok: true, value: { ...rest, on: fragments } };
  }
  const target = "relation" in link ? link.relation : link.component;
  const out: Record<string, unknown> = { ...options };
  if (options.populate !== undefined) {
    const nested = scopePopulate(tables, target, options.populate, state);
    if (!nested.ok) return { ok: false, message: nested.message };
    out.populate = nested.value;
  }
  // A component's rows are its holder's, so only its own relations take a scope; its filters and
  // sort cross them all the same.
  if (sortPaths(options.sort).some((p) => sortLeaks(tables, target, p, state)))
    return refuse("Invalid sort through a relation in populate");
  const filters =
    options.filters === undefined
      ? undefined
      : scopeFilters(tables, target, options.filters, state);
  if (filters !== undefined && !filters.ok) return filters;
  const scoped = both(
    filters?.value,
    "relation" in link ? reachScope(tables, target, state) : null,
  );
  if (scoped !== undefined) out.filters = scoped;
  return { ok: true, value: Object.keys(out).length === 0 ? true : out };
};

/**
 * The query parameters Strapi 5.67's content API accepts (ALLOWED_QUERY_PARAM_KEYS) that a
 * restricted caller may send: all but `publicationFilter` and `hasPublishedVersion`, whose cohorts
 * compile to an EXISTS over the document's other version, one the caller may not read. Anything
 * else, a parameter a later Strapi adds included, is refused until reviewed.
 */
const QUERY_PARAMETERS = [
  "filters",
  "sort",
  "fields",
  "populate",
  "status",
  "locale",
  "page",
  "pageSize",
  "start",
  "limit",
  "_q",
  "pagination",
  "count",
  "ordering",
];
/** A populate's options Strapi 5.67 reads (convertNestedPopulate, and a zone's `on`). */
const POPULATE_PARAMETERS = [
  "sort",
  "filters",
  "fields",
  "populate",
  "count",
  "ordering",
  "page",
  "pageSize",
  "start",
  "limit",
  "on",
];

const unknownParameter = (options: unknown, known: readonly string[]): string | undefined =>
  isRecord(options) ? Object.keys(options).find((key) => !known.includes(key)) : undefined;

const scopePopulate = (
  tables: Tables,
  holder: string,
  populate: unknown,
  state: unknown,
): Checked<Record<string, unknown>> => {
  const normalised = normalisePopulate(tables, holder, populate);
  const known = own(tables.holders, holder);
  for (const [key, entry] of Object.entries(normalised)) {
    const unknown = unknownParameter(entry, POPULATE_PARAMETERS);
    if (unknown !== undefined) return refuse(`Invalid populate parameter ${unknown}`);
    const link = own(known?.links, key);
    if (link === undefined) {
      // Beneath an attribute the reach graph does not know (the user's role, an admin's
      // createdBy) nothing is known of what the populate meets: it is not passed on unchecked.
      const nested = isRecord(entry) && (entry.populate !== undefined || entry.on !== undefined);
      if (nested && known !== undefined && !known.populatable.includes(key))
        return refuse(`Invalid populate beneath ${key}`);
      continue;
    }
    const scoped = scopeEntry(tables, link, entry, state);
    if (!scoped.ok) return { ok: false, message: scoped.message };
    normalised[key] = scoped.value;
  }
  return { ok: true, value: normalised };
};

/**
 * A sanitized query of `uid` with every relation into a conditioned type narrowed for the
 * caller: each populate of one carries that type's filter (`$and` with the client's), at any
 * depth and whatever form the populate takes; each relation filter through one is narrowed the
 * same way, a component's populate filters included, so it is no oracle; a sort through one is
 * refused, since its join carries no filter, and so is a `$not` around one or a `$null` on one;
 * so is any parameter outside QUERY_PARAMETERS (or POPULATE_PARAMETERS in a populate), on every
 * type with rules or a reach; a populate of a polymorphic relation or of a file's related entries
 * is refused. A caller no role restricts gets the query back as it is.
 */
export const scopeQuery = (
  tables: Tables,
  uid: string,
  state: unknown,
  query: Record<string, unknown>,
): Checked<Record<string, unknown>> => {
  const rules = own(tables.rules, uid);
  if (rules === undefined) return { ok: true, value: query };
  const caller = callerOf(rules, state, "");
  if (caller.kind === "unrestricted") return { ok: true, value: query };
  const unknown = unknownParameter(query, QUERY_PARAMETERS);
  if (unknown !== undefined) return refuse(`Invalid query parameter ${unknown}`);
  if (own(tables.holders, uid) === undefined) return { ok: true, value: query };
  if (sortPaths(query.sort).some((p) => sortLeaks(tables, uid, p, state)))
    return { ok: false, message: "Invalid sort through a relation" };
  const out: Record<string, unknown> = { ...query };
  if (query.populate !== undefined) {
    const populate = scopePopulate(tables, uid, query.populate, state);
    if (!populate.ok) return { ok: false, message: populate.message };
    out.populate = populate.value;
  }
  if (query.filters !== undefined) {
    const filters = scopeFilters(tables, uid, query.filters, state);
    if (!filters.ok) return refuse(filters.message);
    out.filters = filters.value;
  }
  return { ok: true, value: out };
};

export interface Linked {
  documentIds: string[];
  ids: number[];
}

const noEntries = (): Linked => ({ documentIds: [], ids: [] });
const count = (entries: Linked): number => entries.documentIds.length + entries.ids.length;
const joined = (...lists: Linked[]): Linked => ({
  documentIds: lists.flatMap((l) => l.documentIds),
  ids: lists.flatMap((l) => l.ids),
});

/** A positive row id, as a number or the plain digits a query string or a JSON string carries. */
export const rowId = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? value : null;
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : null;
};

/**
 * One entry named as Strapi's document service reads a shorthand: a number or plain digits as a
 * row id, any other string as a documentId. A string parseInt reads a number from ("5abc", " 5",
 * "-5") is refused: no documentId Strapi makes starts like one, and MySQL compares such a string
 * with a row id as its leading number.
 */
const shorthand = (value: unknown, into: Linked): boolean => {
  const id = rowId(value);
  if (id !== null) {
    into.ids.push(id);
    return true;
  }
  if (typeof value !== "string" || value === "" || !Number.isNaN(Number.parseInt(value, 10)))
    return false;
  into.documentIds.push(value);
  return true;
};

/**
 * The keys of a relation item Strapi 5.67 reads to pick the entry and its place: the document
 * service maps `documentId` (with `locale` and `status`) to row ids and `position` to anchors; the
 * database layer reads `id`, `position`, and also spreads `__pivot` into the join row after the
 * ids, so a `__pivot` would name another entry than the one checked. Only these pass; a media
 * item, which the document service does not map, is a row id alone.
 */
const ITEM_KEYS = ["id", "documentId", "locale", "status", "position"];
const POSITION_KEYS = ["before", "after", "start", "end", "locale", "status"];
const STATUSES = ["draft", "published"];
const OPERATIONS = ["connect", "set", "disconnect", "options"];

/** How an attribute's items are named: a relation, a polymorphic relation, or a media field. */
export type ItemForm = "relation" | "polymorphic" | "media";

const isNil = (value: unknown): boolean => value === undefined || value === null;

const localeAndStatus = (value: Record<string, unknown>): boolean => {
  const locale = own(value, "locale");
  const status = own(value, "status");
  return (
    (locale === undefined || typeof locale === "string") &&
    (status === undefined || STATUSES.includes(status as string))
  );
};

/**
 * A relation item's position: `before`/`after` an entry (an anchor), or `start`/`end`; the
 * `locale` and `status` Strapi looks the anchor up in, and on a polymorphic relation its `__type`.
 * An anchor is read on every row of its document, so whichever locale and status it names.
 */
const positionOf = (value: unknown, polymorphic: boolean, anchors: Linked): boolean => {
  if (value === undefined) return true;
  const keys = polymorphic ? [...POSITION_KEYS, "__type"] : POSITION_KEYS;
  if (!isRecord(value) || !Object.keys(value).every((k) => keys.includes(k))) return false;
  for (const key of ["before", "after"])
    if (own(value, key) !== undefined && !shorthand(own(value, key), anchors)) return false;
  const type = own(value, "__type");
  return (
    ["start", "end"].every(
      (k) => own(value, k) === undefined || typeof own(value, k) === "boolean",
    ) &&
    localeAndStatus(value) &&
    (type === undefined || (typeof type === "string" && type !== ""))
  );
};

/** One item: a shorthand, or an object of exactly the keys Strapi reads (and `__type`). */
const itemOf = (value: unknown, form: ItemForm, entries: Linked, anchors: Linked): boolean => {
  if (form === "media") {
    const id = isRecord(value)
      ? Object.keys(value).length === 1
        ? rowId(own(value, "id"))
        : null
      : rowId(value);
    if (id === null) return false;
    entries.ids.push(id);
    return true;
  }
  const polymorphic = form === "polymorphic";
  if (!isRecord(value)) return !polymorphic && shorthand(value, entries);
  const keys = polymorphic ? [...ITEM_KEYS, "__type"] : ITEM_KEYS;
  if (!Object.keys(value).every((k) => keys.includes(k))) return false;
  const id = own(value, "id");
  const documentId = own(value, "documentId");
  if ((id === undefined) === (documentId === undefined)) return false;
  if (id !== undefined) {
    const row = rowId(id);
    if (row === null) return false;
    entries.ids.push(row);
  } else if (typeof documentId === "string" && documentId !== "") {
    entries.documentIds.push(documentId);
  } else return false;
  const type = own(value, "__type");
  return (
    localeAndStatus(value) &&
    (!polymorphic || (typeof type === "string" && type !== "")) &&
    positionOf(own(value, "position"), polymorphic, anchors)
  );
};

/** A list of items, or one item, into `entries`; nothing for null. */
const itemsOf = (value: unknown, form: ItemForm, entries: Linked, anchors: Linked): boolean => {
  if (isNil(value)) return true;
  const items = Array.isArray(value) ? value : [value];
  return items.every((item) => itemOf(item, form, entries, anchors));
};

/**
 * A relation or media value as the change Strapi 5.67 makes to the attribute: on "replace" it
 * holds exactly `connect` afterwards, on "change" `connect` is added to what it holds and
 * `disconnect` taken from it. The only reading of a value camis has: the body check and the
 * write plan both take it, so neither can read a value otherwise than Strapi applies it.
 */
export interface RelationChange {
  mode: "replace" | "change";
  connect: Linked;
  disconnect: Linked;
  /** The entries a position places a link before or after. */
  anchors: Linked;
}

/**
 * The change a value makes, every item exact; null for anything else. Strapi's document service
 * (mapRelation) wraps a shorthand (an id, a documentId, an item, a list, null) in a set; its
 * database layer (toAssocs) replaces the relation for that or for any truthy `set`, ignoring
 * `connect` and `disconnect` beside it, and otherwise connects and disconnects. A set beside a
 * connect or a disconnect is refused: Strapi would not apply what they name, yet still look up
 * their entries. `options` takes only `strict`.
 */
export const relationChange = (value: unknown, form: ItemForm): RelationChange | null => {
  const anchors = noEntries();
  const connect = noEntries();
  const disconnect = noEntries();
  const isOperation =
    isRecord(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((k) => OPERATIONS.includes(k));
  if (!isOperation)
    return itemsOf(value, form, connect, anchors)
      ? { mode: "replace", connect, disconnect, anchors }
      : null;
  const options = own(value, "options");
  const strictOptions =
    isNil(options) ||
    (isRecord(options) &&
      Object.keys(options).every((k) => k === "strict") &&
      ["undefined", "boolean"].includes(typeof own(options, "strict")));
  if (!strictOptions) return null;
  const set = own(value, "set");
  if (!isNil(set)) {
    if (!isNil(own(value, "connect")) || !isNil(own(value, "disconnect"))) return null;
    return itemsOf(set, form, connect, anchors)
      ? { mode: "replace", connect, disconnect, anchors }
      : null;
  }
  return itemsOf(own(value, "connect"), form, connect, anchors) &&
    itemsOf(own(value, "disconnect"), form, disconnect, noEntries())
    ? { mode: "change", connect, disconnect, anchors }
    : null;
};

/**
 * The row ids a media value links, or null for a value of any other form: a documentId, a
 * `position` (whose anchors Strapi reads raw), or any other key, `__pivot` above all, which the
 * database layer spreads into the files_related_mph row over file_id, related_id and related_type.
 */
export const mediaIds = (value: unknown): number[] | null =>
  relationChange(value, "media")?.connect.ids ?? null;

/**
 * The entries of conditioned types a write's data links, through relations at any depth of its
 * components and zones, for those the caller reads under a condition; a message for a relation
 * value of a shape it cannot read.
 */
export const relationRefs = (
  tables: Tables,
  uid: string,
  state: unknown,
  data: Record<string, unknown>,
): Checked<RelationRef[]> => {
  const refs = new Map<string, RelationRef>();
  const walk = (holder: string, values: unknown): string | undefined => {
    if (!isRecord(values)) return undefined;
    const links = own(tables.holders, holder)?.links;
    for (const [key, value] of Object.entries(values)) {
      const link = own(links, key);
      if (link === undefined) continue;
      if ("relation" in link) {
        if (reachScope(tables, link.relation, state) === null) continue;
        const change = relationChange(value, "relation");
        if (change === null) return `Invalid relation value for ${key}`;
        // An anchor is looked up as an entry is: its error would tell whether it exists.
        const entries = joined(change.connect, change.anchors);
        if (count(entries) === 0) continue;
        const ref = refs.get(link.relation) ?? { target: link.relation, documentIds: [], ids: [] };
        ref.documentIds.push(...entries.documentIds);
        ref.ids.push(...entries.ids);
        refs.set(link.relation, ref);
      } else if ("component" in link) {
        for (const item of Array.isArray(value) ? value : [value]) {
          const problem = walk(link.component, item);
          if (problem !== undefined) return problem;
        }
      } else if ("zone" in link && Array.isArray(value)) {
        for (const item of value) {
          const component = isRecord(item) ? own(item, "__component") : undefined;
          if (typeof component !== "string" || !link.zone.includes(component)) continue;
          const problem = walk(component, item);
          if (problem !== undefined) return problem;
        }
      }
    }
    return undefined;
  };
  const problem = walk(uid, data);
  return problem === undefined
    ? { ok: true, value: [...refs.values()] }
    : { ok: false, message: problem };
};

/** How each link shape's items are named, and whether it holds one entry at most. */
const LINK_SHAPES: Record<
  Exclude<AttributeShape, "scalar" | object>,
  { form: ItemForm; toOne: boolean }
> = {
  relation: { form: "relation", toOne: false },
  toOneRelation: { form: "relation", toOne: true },
  polymorphic: { form: "polymorphic", toOne: false },
  toOnePolymorphic: { form: "polymorphic", toOne: true },
  media: { form: "media", toOne: false },
  toOneMedia: { form: "media", toOne: true },
};

/**
 * Whether a restricted caller's write names only what the type's rules decide on: every key, at
 * every depth of its components and dynamic zones, is a writable attribute of camis's (a component
 * item may also name its `id`, which Strapi only keeps if the entry already holds it, and a zone
 * item its `__component`), and every relation and media value takes one of Strapi's forms with
 * exactly the keys it documents. Anything else Strapi or its database layer reads from a body
 * (`id`, `documentId`, `locale`, `publishedAt`, `createdBy`, `localizations`, `__pivot`, ...) is
 * refused before any other decision.
 */
export const writeShape = (
  tables: Tables,
  uid: string,
  data: Record<string, unknown>,
): Checked<true> => {
  const walk = (
    holder: string,
    values: Record<string, unknown>,
    path: string,
    extra: readonly string[],
  ): string | undefined => {
    const shapes = own(tables.shapes, holder);
    for (const [key, value] of Object.entries(values)) {
      const at = `${path}${key}`;
      if (extra.includes(key)) {
        if (key === "id" && rowId(value) === null) return `Invalid key ${at}`;
        continue;
      }
      const shape = own(shapes, key);
      if (shape === undefined) return `Invalid key ${at}`;
      if (shape === "scalar") continue;
      if (typeof shape === "string") {
        const { form, toOne } = LINK_SHAPES[shape];
        const what = form === "media" ? "media" : "relation";
        const change = relationChange(value, form);
        if (change === null) return `Invalid ${what} value for ${at}`;
        // Strapi keeps the last entry of a to-one write: the others would go unread as written.
        if (toOne && count(change.connect) > 1)
          return `Invalid ${what} value for ${at}: one entry at most`;
      } else if ("component" in shape) {
        // Strapi clears a component or a dynamic zone written as null.
        if (value === null) continue;
        const items = shape.repeatable ? value : [value];
        if (!Array.isArray(items) || (!shape.repeatable && Array.isArray(value)))
          return `Invalid component value for ${at}`;
        for (const item of items) {
          if (!isRecord(item)) return `Invalid component value for ${at}`;
          const problem = walk(shape.component, item, `${at}.`, ["id"]);
          if (problem !== undefined) return problem;
        }
      } else {
        if (value === null) continue;
        if (!Array.isArray(value)) return `Invalid dynamic zone value for ${at}`;
        for (const item of value) {
          const component = isRecord(item) ? own(item, "__component") : undefined;
          if (typeof component !== "string" || !shape.zone.includes(component))
            return `Invalid dynamic zone value for ${at}`;
          const problem = walk(component, item as Record<string, unknown>, `${at}.`, [
            "id",
            "__component",
          ]);
          if (problem !== undefined) return problem;
        }
      }
    }
    return undefined;
  };
  const problem = walk(uid, data, "", []);
  return problem === undefined ? { ok: true, value: true } : refuse(problem);
};

/** What to load of the rows a write names by row id: the document each is a version of. */
export const documentsQuery = (ids: readonly number[]): Record<string, unknown> => ({
  where: { id: { $in: ids } },
  select: ["id", "documentId"],
});

/**
 * The entries a write names, each row id with its document (`rows` as `documentsQuery` loads
 * them). Where both types draft, Strapi links a row id to the version of its document in the
 * written entry's own status, so the row linked can be another than the one named.
 */
export const withDocuments = <T extends Linked>(entries: T, rows: readonly unknown[]): T => {
  const documents = rows
    .map((row) => field(row, "documentId"))
    .filter((d) => typeof d === "string");
  return { ...entries, documentIds: [...new Set([...entries.documentIds, ...documents])] };
};

/** What to load of the rows a write links, to decide on them. */
export const refsQuery = (tables: Tables, ref: RelationRef): Record<string, unknown> => {
  const query = recordQuery(own(tables.rules, ref.target)!, "");
  return {
    ...query,
    select: [...(query.select as string[]), "documentId"],
    where: { $or: [{ documentId: { $in: ref.documentIds } }, { id: { $in: ref.ids } }] },
  };
};

/**
 * Whether the caller may link every entry `ref` names: each must exist and be one the caller may
 * read, or update where the link shows on it. A document id is decided on every row `refsQuery`
 * loads of it (each version and locale), and so is a row id, whose document `withDocuments` adds.
 * One it cannot find is refused the same way, so the answer tells nothing of what exists.
 */
export const refsVerdict = (
  tables: Tables,
  state: unknown,
  ref: RelationRef,
  rows: readonly unknown[],
  action: "read" | "update" = "read",
): "allow" | "forbidden" => {
  const rules = own(tables.rules, ref.target);
  const caller = reachCaller(tables, ref.target, state);
  if (rules === undefined || caller === undefined) return "allow";
  const documents = new Map<unknown, unknown[]>();
  for (const row of rows) {
    const documentId = field(row, "documentId");
    documents.set(documentId, [...(documents.get(documentId) ?? []), row]);
  }
  const named = [
    ...ref.documentIds,
    ...ref.ids.map((id) =>
      field(
        rows.find((row) => field(row, "id") === id),
        "documentId",
      ),
    ),
  ];
  return named.every((documentId) => {
    const entry = documentId === undefined ? undefined : documents.get(documentId);
    return entry !== undefined && recordVerdict(rules, caller, action, entry) === "allow";
  })
    ? "allow"
    : "forbidden";
};

/**
 * The state a request's reach is decided for: on an action the router opens with `auth: false`,
 * which Strapi authenticates no one for, the public role's; otherwise the request's own.
 */
export const reachState = (rules: TypeRules, state: unknown, action: string): unknown =>
  rules.open.includes(action) ? GUEST_STATE : state;

/** The checks a relation write needs beyond the entry written, before it is made. */
export interface WritePlan {
  /** Entries the write links or unlinks, each to be read, or updated where the link shows. */
  refs: (RelationRef & { action: "read" | "update" })[];
  /** Mirrored attributes the write replaces: each entry it drops (not kept) must be updatable. */
  replaced: { attribute: string; target: string; kept: Linked }[];
  /** Exclusive attributes: each linked entry's last holder (of this type) must be updatable. */
  stolen: ({ attribute: string } & Linked)[];
}

/**
 * What a write's data asks of the entries it changes besides its own: every entry a reach links
 * must be readable (`relationRefs`); every entry a mirrored link adds or drops must be updatable,
 * since the link shows on it; and every entry an exclusive link takes from its last holder of a
 * type with rules leaves a holder that must be updatable. A caller no role restricts needs none.
 */
export const writePlan = (
  tables: Tables,
  uid: string,
  state: unknown,
  data: Record<string, unknown>,
): Checked<WritePlan> => {
  const plan: WritePlan = { refs: [], replaced: [], stolen: [] };
  const rules = own(tables.rules, uid);
  if (rules === undefined || callerOf(rules, state, "").kind === "unrestricted")
    return { ok: true, value: plan };
  const reads = relationRefs(tables, uid, state, data);
  if (!reads.ok) return { ok: false, message: reads.message };
  plan.refs.push(...reads.value.map((ref) => ({ ...ref, action: "read" as const })));
  for (const [attribute, write] of Object.entries(rules.relations)) {
    const value = own(data, attribute);
    if (value === undefined) continue;
    const change = relationChange(value, "relation");
    if (change === null) return { ok: false, message: `Invalid relation value for ${attribute}` };
    // Strapi keeps the last entry of a to-one write: a list there would hide the entries dropped.
    if (write.toOne && count(change.connect) > 1)
      return { ok: false, message: `Invalid relation value for ${attribute}: one entry at most` };
    // A to-one connect replaces the link it holds, as a replacement does.
    const kept =
      change.mode === "replace" || (write.toOne && count(change.connect) > 0)
        ? change.connect
        : null;
    const target = own(tables.rules, write.target);
    if (write.mirrored && target?.own === true) {
      const touched = joined(change.connect, change.disconnect);
      if (count(touched) > 0)
        plan.refs.push({ target: write.target, ...touched, action: "update" });
      if (kept !== null) plan.replaced.push({ attribute, target: write.target, kept });
    }
    if (write.exclusive && rules.own && count(change.connect) > 0)
      plan.stolen.push({ attribute, ...change.connect });
  }
  return { ok: true, value: plan };
};

/** What to load of an entry's current links through one attribute. */
export const currentLinksQuery = (
  attribute: string,
  documentId: string,
): Record<string, unknown> => ({
  where: { documentId },
  select: ["id"],
  populate: { [attribute]: { select: ["id", "documentId"] } },
});

/** The document ids an entry's rows link through `attribute` that a replacement does not keep. */
export const droppedLinks = (
  rows: readonly unknown[],
  attribute: string,
  kept: Linked,
): string[] => {
  const dropped = new Set<string>();
  for (const row of rows) {
    const value = field(row, attribute);
    for (const item of Array.isArray(value)
      ? value
      : value === null || value === undefined
        ? []
        : [value]) {
      const documentId = field(item, "documentId");
      const id = field(item, "id");
      if (typeof documentId !== "string") continue;
      if (
        kept.documentIds.includes(documentId) ||
        (typeof id === "number" && kept.ids.includes(id))
      )
        continue;
      dropped.add(documentId);
    }
  }
  return [...dropped];
};

/** What to load of the entries of this type that hold an entry an exclusive link takes. */
export const holdersQuery = (
  rules: TypeRules,
  stolen: { attribute: string } & Linked,
  except: string | null,
): Record<string, unknown> => {
  const query = recordQuery(rules, "");
  const linkedHere = {
    [stolen.attribute]: {
      $or: [{ documentId: { $in: stolen.documentIds } }, { id: { $in: stolen.ids } }],
    },
  };
  return {
    ...query,
    select: [...(query.select as string[]), "documentId"],
    where: except === null ? linkedHere : { $and: [linkedHere, { documentId: { $ne: except } }] },
  };
};

/** Whether the caller may update every entry (each of its rows) among `rows`. */
export const holdersVerdict = (
  rules: TypeRules,
  caller: Caller,
  rows: readonly unknown[],
): "allow" | "forbidden" => {
  const documents = new Map<unknown, unknown[]>();
  for (const row of rows) {
    const documentId = field(row, "documentId");
    documents.set(documentId, [...(documents.get(documentId) ?? []), row]);
  }
  return [...documents.values()].every(
    (entry) => recordVerdict(rules, caller, "update", entry) === "allow",
  )
    ? "allow"
    : "forbidden";
};
