import {
  assignedValues,
  callerOf,
  createVerdict,
  customToken,
  CUSTOM_TOKEN_REFUSAL,
  currentLinksQuery,
  documentsQuery,
  droppedLinks,
  holdersQuery,
  holdersVerdict,
  listFilter,
  movesPath,
  reachState,
  recordQuery,
  recordVerdict,
  refsQuery,
  refsVerdict,
  scopeQuery,
  scopedFilters,
  withDocuments,
  withoutAssigned,
  writePlan,
  writeShape,
  writesRefusedInverse,
  type Caller,
  type Linked,
  type RecordAction,
  type RelationRef,
  type Tables,
  type TokenAction,
  type TypeRules,
} from "./api-conditions";
import { loadFile } from "./api-upload-controller";
import { attachVerdict, mediaFileIds } from "./api-uploads";

// The core controller methods a content type with row conditions, assigned fields or a relation
// into a conditioned type is served by, copied into each generated Strapi project as
// src/permissions/api-controller.ts. A type's generated controller passes them to
// factories.createCoreController, which puts Strapi's own core controller under them as their
// prototype: `super` is that core controller.

interface RequestContext {
  params?: { id?: unknown };
  query?: Record<string, unknown>;
  state?: unknown;
  request?: { body?: unknown };
  status?: number;
  notFound: () => unknown;
  forbidden: (message?: string) => unknown;
  badRequest: (message?: string) => unknown;
}

/** The parts of Strapi's core controller these methods build on. */
interface CoreController {
  validateQuery(ctx: RequestContext): Promise<void>;
  sanitizeQuery(ctx: RequestContext): Promise<Record<string, unknown>>;
  validateInput?(data: unknown, ctx: RequestContext): Promise<void>;
  sanitizeInput(data: unknown, ctx: RequestContext): Promise<Record<string, unknown>>;
  sanitizeOutput(data: unknown, ctx: RequestContext): Promise<unknown>;
  transformResponse(data: unknown, meta?: unknown): unknown;
}

/** The parts of Strapi itself they use: the type's document service and the query engine. */
interface StrapiServices {
  db: { query(uid: string): { findMany(params: object): Promise<unknown[]> } };
  service(uid: string): {
    find(params: object): Promise<{ results: unknown; pagination: unknown }>;
    findOne(documentId: string, params: object): Promise<unknown>;
    create(params: object): Promise<unknown>;
    update(documentId: string, params: object): Promise<unknown>;
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The body's data when it is an object; undefined for a missing or malformed payload. */
const requestData = (ctx: RequestContext): Record<string, unknown> | undefined => {
  const body = ctx.request?.body;
  return isObject(body) && isObject(body.data) ? body.data : undefined;
};

/**
 * The query parameters a restricted caller's delete may carry. Strapi's deleteDocument reads
 * every other one into its where (filters) or its selection (populate, fields), so a filter
 * through a relation would decide whether the entry is deleted; the verdict has already checked
 * every row of the entry, whichever locale or status these pick.
 */
const DELETE_QUERY = ["locale", "status"];

/** The first query parameter a restricted caller's delete may not carry, if any. */
const unexpectedDeleteQuery = (ctx: RequestContext): string | undefined =>
  Object.keys(ctx.query ?? {}).find((key) => !DELETE_QUERY.includes(key));

/** The body with its data replaced, so Strapi's own methods read the data as decided here. */
const replaceData = (ctx: RequestContext, data: Record<string, unknown>): void => {
  if (ctx.request !== undefined) ctx.request.body = { ...(ctx.request.body as object), data };
};

type Method = (this: CoreController, ctx: RequestContext) => Promise<unknown>;

/** The action of the rules each core method takes. */
const METHOD_ACTION: Record<"find" | "findOne" | "create" | "update" | "delete", TokenAction> = {
  find: "read",
  findOne: "read",
  create: "create",
  update: "update",
  delete: "delete",
};

/**
 * The methods, each refusing (403) a custom API token whose action the rules do not open to it,
 * before anything else. Wrapped in place, since each method's `super` is the object Strapi puts its
 * core controller under.
 */
const refusingClosedTokens = <T extends Partial<Record<keyof typeof METHOD_ACTION, Method>>>(
  rules: TypeRules,
  methods: T,
): T => {
  const wrapped: Partial<Record<keyof typeof METHOD_ACTION, Method>> = methods;
  for (const name of Object.keys(METHOD_ACTION) as (keyof typeof METHOD_ACTION)[]) {
    const method = wrapped[name];
    if (method === undefined || (rules.tokens ?? []).includes(METHOD_ACTION[name])) continue;
    wrapped[name] = async function (ctx) {
      return customToken(ctx.state) ? ctx.forbidden(CUSTOM_TOKEN_REFUSAL) : method.call(this, ctx);
    };
  }
  return methods;
};

/**
 * The type's find, findOne, create, update and delete, each deciding on the caller's role before
 * Strapi's own: a list narrowed in the query (so paging and counts hold only what the caller may
 * read), an entry checked before it is read, changed or deleted, assigned fields filled from the
 * session on create and left out of an update, every relation into a conditioned type narrowed
 * in populate and filters, and every entry a relation write changes checked.
 */
export const enforcedController = (strapiInstance: unknown, uid: string, tables: Tables) => {
  const strapi = strapiInstance as StrapiServices;
  const rules = tables.rules[uid]!;
  // A type with no rules, no reach and no mirrored link is served only so a restricted write's
  // body is checked: its reads and deletes are Strapi's own, exactly as without camis.
  const bodyOnly =
    !rules.own && tables.holders[uid] === undefined && Object.keys(rules.relations).length === 0;

  const verdict = async (caller: Caller, ctx: RequestContext, as: RecordAction) => {
    if (caller.kind === "unrestricted" || !rules.own) return "allow";
    if (caller.kind === "refused") return "forbidden";
    const rows = await strapi.db
      .query(uid)
      .findMany(recordQuery(rules, String(ctx.params?.id ?? "")));
    return recordVerdict(rules, caller, as, rows);
  };

  /**
   * The state a request's reach (populate, relation filters and writes) is decided for: the
   * session's, a custom token's, or the public role's on an `auth: false` route; null for a caller
   * no rule restricts (an admin role, a token that reads every type), whose request Strapi's own
   * methods serve.
   */
  const reachOf = (caller: Caller, ctx: RequestContext, action: string): unknown =>
    caller.kind === "role" || caller.kind === "token"
      ? ctx.state
      : rules.open.includes(action)
        ? reachState(rules, ctx.state, action)
        : null;

  /** The validated, sanitized query, narrowed for `state`; a 400 when it cannot be. */
  const query = async (
    controller: CoreController,
    ctx: RequestContext,
    state: unknown,
  ): Promise<Record<string, unknown> | { refused: unknown }> => {
    await controller.validateQuery(ctx);
    const sanitized = await controller.sanitizeQuery(ctx);
    const scoped = scopeQuery(tables, uid, state, sanitized);
    return scoped.ok ? scoped.value : { refused: ctx.badRequest(scoped.message) };
  };

  /** The entries a write names in `target`, each row id with every version of its document. */
  const named = async <T extends Linked>(target: string, entries: T): Promise<T> =>
    entries.ids.length === 0
      ? entries
      : withDocuments(entries, await strapi.db.query(target).findMany(documentsQuery(entries.ids)));

  /** A 403 unless the caller may act as `action` on every entry `ref` names. */
  const refused = async (
    ctx: RequestContext,
    state: unknown,
    ref: RelationRef,
    action: "read" | "update",
  ): Promise<boolean> => {
    const entries = await named(ref.target, ref);
    const rows = await strapi.db.query(ref.target).findMany(refsQuery(tables, entries));
    if (refsVerdict(tables, state, entries, rows, action) === "allow") return false;
    ctx.forbidden();
    return true;
  };

  /**
   * Whether the write is refused, the response already set: a 403 when the data links an entry
   * of a conditioned type the caller may not read (or one that does not exist), changes an entry
   * through a link it shows that the caller may not update (adding, dropping or replacing it),
   * takes an entry from a last holder the caller may not update, or links a stored file through a
   * media field that the caller neither uploaded nor may read on an entry it is attached to; a 400
   * for a relation or media value it cannot read. A boolean, since Strapi's response helpers
   * return nothing.
   */
  const writeRefused = async (
    ctx: RequestContext,
    state: unknown,
    data: Record<string, unknown>,
    documentId: string | null,
  ): Promise<boolean> => {
    const plan = writePlan(tables, uid, state, data);
    if (!plan.ok) {
      ctx.badRequest(plan.message);
      return true;
    }
    for (const ref of plan.value.refs) if (await refused(ctx, state, ref, ref.action)) return true;
    if (documentId !== null) {
      for (const r of plan.value.replaced) {
        const rows = await strapi.db
          .query(uid)
          .findMany(currentLinksQuery(r.attribute, documentId));
        const dropped = droppedLinks(rows, r.attribute, r.kept);
        const ref = { target: r.target, documentIds: dropped, ids: [] };
        if (dropped.length > 0 && (await refused(ctx, state, ref, "update"))) return true;
      }
    }
    for (const stolen of plan.value.stolen) {
      const taken = await named(rules.relations[stolen.attribute]!.target, stolen);
      const rows = await strapi.db.query(uid).findMany(holdersQuery(rules, taken, documentId));
      if (holdersVerdict(rules, callerOf(rules, state, ""), rows) === "forbidden") {
        ctx.forbidden();
        return true;
      }
    }
    const files = mediaFileIds(tables, uid, state, data);
    if (!files.ok) {
      ctx.badRequest(files.message);
      return true;
    }
    for (const id of files.value) {
      if (!attachVerdict(tables, state, await loadFile(strapi, tables, id))) {
        ctx.forbidden();
        return true;
      }
    }
    return false;
  };

  return refusingClosedTokens(rules, {
    async find(this: CoreController, ctx: RequestContext) {
      if (bodyOnly) return super.find(ctx);
      const caller = callerOf(rules, ctx.state, "find");
      if (caller.kind === "refused") return ctx.forbidden();
      const reach = reachOf(caller, ctx, "find");
      if (reach === null) return super.find(ctx);
      const scoped = await query(this, ctx, reach);
      if ("refused" in scoped) return scoped.refused;
      const scope = listFilter(rules, caller);
      const filters = scope === null ? scoped.filters : scopedFilters(scoped.filters, scope);
      const { results, pagination } = await strapi
        .service(uid)
        .find({ ...scoped, ...(filters === undefined ? {} : { filters }) });
      const sanitized = await this.sanitizeOutput(results, ctx);
      return this.transformResponse(sanitized, { pagination });
    },

    async findOne(this: CoreController, ctx: RequestContext) {
      if (bodyOnly) return super.findOne(ctx);
      const caller = callerOf(rules, ctx.state, "findOne");
      if (caller.kind === "refused") return ctx.forbidden();
      const reach = reachOf(caller, ctx, "findOne");
      if (reach === null) return super.findOne(ctx);
      const answer = await verdict(caller, ctx, "read");
      if (answer === "notFound") return ctx.notFound();
      if (answer === "forbidden") return ctx.forbidden();
      const scoped = await query(this, ctx, reach);
      if ("refused" in scoped) return scoped.refused;
      const entity = await strapi.service(uid).findOne(String(ctx.params?.id ?? ""), scoped);
      if (entity === null || entity === undefined) return ctx.notFound();
      const sanitized = await this.sanitizeOutput(entity, ctx);
      return this.transformResponse(sanitized);
    },

    async create(this: CoreController, ctx: RequestContext) {
      const caller = callerOf(rules, ctx.state, "create");
      if (caller.kind === "refused") return ctx.forbidden();
      const reach = reachOf(caller, ctx, "create");
      const sent = requestData(ctx);
      if (sent === undefined) {
        // A restricted caller's create is decided here, so a payload it cannot read is refused
        // here; Strapi's own create answers anyone else's.
        return reach !== null ? ctx.badRequest("Missing or invalid data") : super.create(ctx);
      }
      if (reach !== null) {
        const shape = writeShape(tables, uid, sent);
        if (!shape.ok) return ctx.badRequest(shape.message);
      }
      const data = withoutAssigned(rules, sent);
      if (createVerdict(rules, caller, data) === "forbidden") return ctx.forbidden();
      if (writesRefusedInverse(rules, caller, data)) return ctx.forbidden();
      if (reach !== null && (await writeRefused(ctx, reach, data, null))) return undefined;
      replaceData(ctx, data);
      const assigned = assignedValues(caller);
      if (reach === null && Object.keys(assigned).length === 0) return super.create(ctx);
      // The assigned relation is added after validation: the role need not read the user type,
      // which Strapi's validator would demand of a relation the client wrote.
      const scoped = await query(this, ctx, reach ?? ctx.state);
      if ("refused" in scoped) return scoped.refused;
      if (this.validateInput !== undefined) await this.validateInput(data, ctx);
      const input = await this.sanitizeInput(data, ctx);
      const entity = await strapi
        .service(uid)
        .create({ ...scoped, data: { ...input, ...assigned } });
      const sanitized = await this.sanitizeOutput(entity, ctx);
      ctx.status = 201;
      return this.transformResponse(sanitized);
    },

    async update(this: CoreController, ctx: RequestContext) {
      const caller = callerOf(rules, ctx.state, "update");
      if (caller.kind === "refused") return ctx.forbidden();
      const reach = reachOf(caller, ctx, "update");
      const sent = requestData(ctx);
      if (reach === null) {
        if (sent !== undefined) replaceData(ctx, withoutAssigned(rules, sent));
        return super.update(ctx);
      }
      if (sent === undefined) return ctx.badRequest("Missing or invalid data");
      const shape = writeShape(tables, uid, sent);
      if (!shape.ok) return ctx.badRequest(shape.message);
      // Strapi 5.67's update ignores filters (only delete reads them into its where); they are
      // refused all the same, so the check holds whatever a later Strapi does with them.
      if (ctx.query?.filters !== undefined) return ctx.badRequest("Invalid filters on an update");
      const answer = await verdict(caller, ctx, "update");
      if (answer === "notFound") return ctx.notFound();
      if (answer === "forbidden") return ctx.forbidden();
      const documentId = String(ctx.params?.id ?? "");
      const data = withoutAssigned(rules, sent);
      if (movesPath(caller, data) || writesRefusedInverse(rules, caller, data))
        return ctx.forbidden();
      if (await writeRefused(ctx, reach, data, documentId)) return undefined;
      replaceData(ctx, data);
      const scoped = await query(this, ctx, reach);
      if ("refused" in scoped) return scoped.refused;
      if (this.validateInput !== undefined) await this.validateInput(data, ctx);
      const input = await this.sanitizeInput(data, ctx);
      const entity = await strapi.service(uid).update(documentId, { ...scoped, data: input });
      if (entity === null || entity === undefined) return ctx.notFound();
      const sanitized = await this.sanitizeOutput(entity, ctx);
      return this.transformResponse(sanitized);
    },

    async delete(ctx: RequestContext) {
      if (bodyOnly) return super.delete(ctx);
      const caller = callerOf(rules, ctx.state, "delete");
      if (caller.kind === "refused") return ctx.forbidden();
      if (reachOf(caller, ctx, "delete") !== null) {
        const unexpected = unexpectedDeleteQuery(ctx);
        if (unexpected !== undefined) return ctx.badRequest(`Invalid ${unexpected} on a delete`);
      }
      const answer = await verdict(caller, ctx, "delete");
      if (answer === "notFound") return ctx.notFound();
      if (answer === "forbidden") return ctx.forbidden();
      return super.delete(ctx);
    },
  });
};

/**
 * A single type's controller methods over Strapi's single type controller: for a restricted
 * caller (a session's role, the public role, a custom token, or anyone on an `auth: false` route) the query is
 * checked by `scopeQuery` (a populate of a file's related entries, or a parameter Strapi has not
 * documented, is a 400) and an update's body by `writeShape`; the request then goes to Strapi's
 * own method as it came. Every other request and action is Strapi's, but a custom API token's
 * where the rules do not open the action to it, which is refused.
 */
export const checkedSingle = (uid: string, tables: Tables) => {
  const rules = tables.rules[uid]!;
  /** The state the request is checked for; null for a caller no role restricts. */
  const checkedAs = (ctx: RequestContext, action: string): unknown =>
    rules.open.includes(action)
      ? reachState(rules, ctx.state, action)
      : callerOf(rules, ctx.state, action).kind === "unrestricted"
        ? null
        : ctx.state;
  const refusedQuery = (ctx: RequestContext, state: unknown): string | undefined => {
    const scoped = scopeQuery(tables, uid, state, ctx.query ?? {});
    return scoped.ok ? undefined : scoped.message;
  };
  return refusingClosedTokens(rules, {
    async find(this: CoreController, ctx: RequestContext) {
      const state = checkedAs(ctx, "find");
      const refused = state === null ? undefined : refusedQuery(ctx, state);
      return refused === undefined ? super.find(ctx) : ctx.badRequest(refused);
    },
    async update(this: CoreController, ctx: RequestContext) {
      const state = checkedAs(ctx, "update");
      if (state !== null) {
        const sent = requestData(ctx);
        if (sent === undefined) return ctx.badRequest("Missing or invalid data");
        const shape = writeShape(tables, uid, sent);
        if (!shape.ok) return ctx.badRequest(shape.message);
        const refused = refusedQuery(ctx, state);
        if (refused !== undefined) return ctx.badRequest(refused);
      }
      return super.update(ctx);
    },
    async delete(this: CoreController, ctx: RequestContext) {
      return super.delete(ctx);
    },
  });
};
