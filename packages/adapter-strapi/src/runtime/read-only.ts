// The fields a content type states as writable: false (the server alone writes them) or
// writable: "create" (given when the entry is created), held to on Strapi's own ways in (issue
// #160), copied into each generated project that states one as src/safeguards/read-only.ts.
// Strapi's content API already refuses a body naming a non-writable attribute, and knows nothing of
// one given only on create; its Content Manager lets an editor change either.
//
// Every write of the Content Manager (its forms, its single types, a clone, the MCP tools over it)
// reaches the document service through its document-manager service, after the editor's permissions
// were applied. Its form sends every attribute, changed or not, so a value equal to the stored one
// is left out of the write and any other refused. Server code calling strapi.documents() itself
// (a hook issuing a key) does not pass through here and writes what it likes.

import { errors } from "@strapi/utils";

/** A content type's read-only attributes. */
export interface ReadOnlyFields {
  /** Written by the server alone. */
  server: readonly string[];
  /** Given when the entry is created, and unchanged after. */
  creation: readonly string[];
}

/** A content type's uid → its read-only attributes. */
export type ReadOnlyRules = Readonly<Record<string, ReadOnlyFields>>;

type Values = Record<string, unknown>;

interface Attribute {
  type?: string;
  default?: unknown;
  pluginOptions?: { i18n?: { localized?: boolean } };
}

interface WriteOptions {
  data?: Values;
  locale?: unknown;
  [option: string]: unknown;
}

/** The Content Manager's document-manager service, as its controllers and MCP tools call it. */
export interface DocumentManager {
  create(uid: string, options?: WriteOptions): Promise<unknown>;
  update(id: string, uid: string, options?: WriteOptions): Promise<unknown>;
  clone(id: string, body: Values | undefined, uid: string): Promise<unknown>;
}

interface Registry {
  extend<Current>(uid: string, wrap: (current: Current) => object): unknown;
}

/** Strapi's query builder, which runs in the transaction under way. */
interface RowQuery {
  select(columns: string[]): RowQuery;
  where(where: Values): RowQuery;
  forUpdate(): RowQuery;
  execute(): Promise<Values[]>;
}

/** The parts of Strapi the guard uses. */
export interface ReadOnlyStrapi {
  get(name: "services" | "controllers"): Registry;
  contentTypes: Record<
    string,
    {
      kind?: string;
      options?: { draftAndPublish?: boolean };
      attributes: Record<string, Attribute>;
    }
  >;
  db: {
    dialect: { client: string };
    inTransaction(): boolean;
    transaction<T>(
      work: (scope: { trx: { raw(sql: string): Promise<unknown> } }) => Promise<T>,
    ): Promise<T>;
    queryBuilder(uid: string): RowQuery;
  };
  documents(uid: string): {
    findOne(params: object): Promise<Values | null | undefined>;
    findMany(params: object): Promise<Values[]>;
  };
  requestContext: { get(): { state?: { userAbility?: unknown } } | undefined };
  plugin(name: "i18n"): {
    service(name: "locales"): { getDefaultLocale(): Promise<string> };
  };
  plugin(name: "content-manager"): {
    service(name: "permission-checker"): {
      create(of: { userAbility: unknown; model: string }): {
        cannot: { read(entity: null, field?: string): boolean };
      };
    };
  };
}

export const SERVER_MESSAGE = "is written by the server alone and cannot be changed here";
export const CREATION_MESSAGE = "is given when the entry is created and cannot be changed after";

const refusal = (attribute: string, why: string): Error => {
  const message = `${attribute} ${why}`;
  return new errors.ValidationError(message, {
    errors: [{ path: [attribute], message, name: "ValidationError" }],
  });
};

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null || value instanceof Date) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, held]) => [key, sorted(held)]),
  );
};

const parsedJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const isoDate = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);

const time = (value: string): string => {
  const parts = /^(\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/.exec(value);
  return parts === null
    ? value
    : `${parts[1]}:${parts[2] ?? "00"}.${(parts[3] ?? "").padEnd(3, "0")}`;
};

/** A value as compared: one the form sends back unchanged equals the one Strapi read. */
const comparable = (value: unknown, type: string | undefined): string | null => {
  if (value === null || value === undefined || value === "") return null;
  switch (type) {
    case "integer":
    case "float":
    case "decimal":
      return String(Number(value));
    case "boolean":
      return String(value === true || value === 1 || value === "true");
    case "datetime":
    case "timestamp": {
      const at = new Date(value as string).getTime();
      return Number.isNaN(at) ? String(value) : String(at);
    }
    case "date":
      return isoDate(value).slice(0, 10);
    case "time":
      return time(String(value));
    case "json":
    case "blocks":
      return JSON.stringify(sorted(parsedJson(value)));
    default:
      return String(value);
  }
};

const same = (attribute: Attribute | undefined, a: unknown, b: unknown): boolean =>
  comparable(a, attribute?.type) === comparable(b, attribute?.type);

const without = (data: Values, attributes: readonly string[]): Values =>
  Object.fromEntries(Object.entries(data).filter(([key]) => !attributes.includes(key)));

/** Whether each locale keeps its own of an attribute; Strapi's i18n always has it so for a uid. */
const isLocalized = (attribute: Attribute | undefined): boolean =>
  attribute?.type === "uid" || attribute?.pluginOptions?.i18n?.localized === true;

/**
 * What a lookup finds among the drafts, else among the published versions: Strapi keeps a draft
 * beside each, but rows written past it may lack one.
 */
const draftElsePublished = async (
  strapi: ReadOnlyStrapi,
  uid: string,
  find: (status: "draft" | "published") => Promise<Values | null | undefined>,
): Promise<Values | undefined> =>
  (await find("draft")) ??
  (strapi.contentTypes[uid]?.options?.draftAndPublish === true
    ? await find("published")
    : undefined) ??
  undefined;

/**
 * A version of an entry in whichever locale, or of a type's any entry. `locale: "*"` is every
 * locale to Strapi's findMany, while findFirst and findOne look for a locale of that name.
 */
const anyVersion = (
  strapi: ReadOnlyStrapi,
  uid: string,
  params: object,
): Promise<Values | undefined> =>
  draftElsePublished(
    strapi,
    uid,
    async (status) =>
      (await strapi.documents(uid).findMany({ ...params, status, locale: "*", limit: 1 }))[0],
  );

/**
 * Runs a write that gives an entry its first version in a locale, or throws `taken` where another
 * request gave it one meanwhile: its value given on create would otherwise be overwritten. The
 * entry's rows are locked for the write, so that of two at a time the second waits for the first,
 * and read again under the lock, as the read that waited does not see the first's new row. On
 * PostgreSQL its own transaction is at read committed, whatever the server's default, to see it.
 * SQLite runs one write at a time, and has no such lock.
 */
const asFirstVersion = <T>(
  strapi: ReadOnlyStrapi,
  uid: string,
  documentId: unknown,
  locale: unknown,
  taken: () => Error,
  write: () => Promise<T>,
): Promise<T> => {
  const { client } = strapi.db.dialect;
  const own = !strapi.db.inTransaction();
  const lockedRows = (): Promise<Values[]> => {
    const rows = strapi.db.queryBuilder(uid).select(["id", "locale"]).where({ documentId });
    return (client === "sqlite" ? rows : rows.forUpdate()).execute();
  };
  return strapi.db.transaction(async ({ trx }) => {
    if (own && client === "postgres")
      await trx.raw("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    const asked = locale || (await strapi.plugin("i18n").service("locales").getDefaultLocale());
    await lockedRows();
    if ((await lockedRows()).some((row) => row.locale === asked)) throw taken();
    return write();
  });
};

const rulesOf = (rules: ReadOnlyRules, uid: string): ReadOnlyFields | undefined =>
  Object.prototype.hasOwnProperty.call(rules, uid) ? rules[uid] : undefined;

/**
 * The document-manager service with each read-only attribute held to: left out of a write that
 * sends it back as it is, refused (400, ValidationError) in one that changes it.
 */
export const guardedDocumentManager = <S extends DocumentManager>(
  strapi: ReadOnlyStrapi,
  service: S,
  rules: ReadOnlyRules,
): S => {
  const attributeOf = (uid: string, key: string) => strapi.contentTypes[uid]?.attributes[key];

  /**
   * Whether the editor may not read a field: a value equal to the stored one is then refused as
   * any other, or the answer would tell which is right. Strapi shows a non-writable attribute to
   * whoever may read any of the type, so only no such permission hides one the server writes.
   *
   * Two things still tell: a permission is asked for the type and not for the entry, so one that a
   * condition gives on some entries counts for all; and the MCP tools' permissions are not on the
   * request, so none is asked.
   */
  const unreadable = (uid: string, { creation }: ReadOnlyFields): ((key: string) => boolean) => {
    const userAbility = strapi.requestContext.get()?.state?.userAbility;
    if (userAbility === undefined) return () => false;
    const { cannot } = strapi
      .plugin("content-manager")
      .service("permission-checker")
      .create({ userAbility, model: uid });
    return (key) => (creation.includes(key) ? cannot.read(null, key) : cannot.read(null));
  };

  /** The data without the attributes `held` answers for, each refused if it answers another. */
  const checked = (
    uid: string,
    data: Values,
    attributes: readonly string[],
    held: (key: string) => unknown,
    why: string,
    hidden: (key: string) => boolean = () => false,
  ): Values => {
    const sent = attributes.filter((key) => Object.prototype.hasOwnProperty.call(data, key));
    for (const key of sent)
      if (hidden(key) || !same(attributeOf(uid, key), data[key], held(key)))
        throw refusal(key, why);
    return without(data, sent);
  };

  /** What a create's form sends for an attribute no one filled in: nothing, or its default. */
  const created = (uid: string, data: Values, attributes: readonly string[]): Values =>
    checked(
      uid,
      data,
      attributes.filter((key) => comparable(data[key], undefined) !== null),
      (key) => attributeOf(uid, key)?.default,
      SERVER_MESSAGE,
    );

  /**
   * The data an update may write, and, where it gives the entry its first version in a locale, an
   * attribute given with it.
   */
  const updated = async (
    uid: string,
    documentId: string,
    options: WriteOptions,
    fields: ReadOnlyFields,
  ): Promise<{ data: Values; first?: string | undefined }> => {
    const data = options.data ?? {};
    const all = [...fields.server, ...fields.creation];
    const sent = all.filter((key) => Object.prototype.hasOwnProperty.call(data, key));
    if (sent.length === 0) return { data };
    const params = { fields: sent };
    const hidden = unreadable(uid, fields);
    let drafted = true;
    const stored = await draftElsePublished(strapi, uid, (status) => {
      drafted = status === "draft";
      const { locale } = options;
      return strapi
        .documents(uid)
        .findOne({ ...params, status, documentId, ...(locale ? { locale } : {}) });
    });
    if (stored) {
      const read = (key: string): unknown => stored[key];
      const rest = checked(uid, data, fields.server, read, SERVER_MESSAGE, hidden);
      const kept = checked(uid, rest, fields.creation, read, CREATION_MESSAGE, hidden);
      // Strapi makes the draft a published version lacks, copying what the locales share alone.
      const own = drafted ? [] : sent.filter((key) => isLocalized(attributeOf(uid, key)));
      return { data: { ...kept, ...Object.fromEntries(own.map((key) => [key, data[key]])) } };
    }
    // The entry's first version in this locale: a value each locale keeps is given now, and one
    // they share is the entry's already.
    const other = await anyVersion(strapi, uid, { ...params, filters: { documentId } });
    const shared = (key: string): boolean =>
      other !== undefined && !isLocalized(attributeOf(uid, key));
    const read = (key: string): unknown => other?.[key];
    const rest = checked(uid, data, fields.server.filter(shared), read, SERVER_MESSAGE, hidden);
    return {
      data: created(
        uid,
        checked(uid, rest, fields.creation.filter(shared), read, CREATION_MESSAGE, hidden),
        fields.server.filter((key) => !shared(key)),
      ),
      // The one a second first version of the locale is refused at.
      first:
        other === undefined
          ? undefined
          : fields.creation.find((key) => sent.includes(key) && !shared(key)),
    };
  };

  return {
    ...service,
    async create(uid: string, options: WriteOptions = {}) {
      const fields = rulesOf(rules, uid);
      return service.create(
        uid,
        fields === undefined || options.data === undefined
          ? options
          : { ...options, data: created(uid, options.data, fields.server) },
      );
    },
    async update(id: string, uid: string, options: WriteOptions = {}) {
      const fields = rulesOf(rules, uid);
      if (fields === undefined) return service.update(id, uid, options);
      const { data, first } = await updated(uid, id, options, fields);
      const write = () => service.update(id, uid, { ...options, data });
      return first === undefined
        ? write()
        : asFirstVersion(
            strapi,
            uid,
            id,
            options.locale,
            () => refusal(first, CREATION_MESSAGE),
            write,
          );
    },
    // A clone is a new entry: one given on create may be given again, and the server's own come
    // from the entry cloned, as Strapi copies them.
    async clone(id: string, body: Values | undefined, uid: string) {
      const fields = rulesOf(rules, uid);
      return service.clone(
        id,
        fields === undefined || body === undefined
          ? body
          : (
              await updated(
                uid,
                id,
                { data: body, locale: body.locale },
                { ...fields, creation: [] },
              )
            ).data,
        uid,
      );
    },
  };
};

interface Configuration {
  metadatas?: Record<string, { edit?: Values; [part: string]: unknown }>;
  [part: string]: unknown;
}

interface ConfigurationService {
  findConfiguration(contentType: { uid: string }): Promise<Configuration>;
}

/**
 * The Content Manager's content-types service answering with each attribute the server alone
 * writes as one its form does not edit, whatever the view's stored configuration says. One given
 * on create stays editable, as the configuration cannot tell a create from an edit.
 */
export const readOnlyConfiguration = <S extends ConfigurationService>(
  service: S,
  rules: ReadOnlyRules,
): S => ({
  ...service,
  async findConfiguration(contentType: { uid: string }) {
    const configuration = await service.findConfiguration.call(this, contentType);
    const fields = rulesOf(rules, contentType.uid);
    if (fields === undefined || configuration.metadatas === undefined) return configuration;
    const metadatas = { ...configuration.metadatas };
    for (const key of fields.server) {
      const held = metadatas[key];
      if (held !== undefined) metadatas[key] = { ...held, edit: { ...held.edit, editable: false } };
    }
    return { ...configuration, metadatas };
  },
});

type UpdateAction = (ctx: UpdateContext, next?: unknown) => unknown;

interface UpdateContext {
  params?: { id?: string };
  query?: { locale?: unknown };
  request?: { body?: { data?: unknown } };
}

/**
 * A content API controller whose update refuses a body naming an attribute given only on create,
 * as Strapi refuses a non-writable one. An update that creates may give one: a single type's that
 * makes its entry, and the first version of an entry in a locale, of what each locale keeps.
 */
export const creationOnlyController = (
  strapi: ReadOnlyStrapi,
  uid: string,
  controller: { update?: UpdateAction },
  attributes: readonly string[],
): object => {
  const { update } = controller;
  if (typeof update !== "function") return controller;

  /** Whether the update gives an entry its first version in the locale asked for. */
  const startsLocale = async (documentId: unknown, locale: unknown = ""): Promise<boolean> =>
    typeof locale === "string" &&
    locale !== "*" &&
    // No locale is the default one.
    (await draftElsePublished(strapi, uid, (status) =>
      strapi.documents(uid).findOne({ documentId, locale, status, fields: ["documentId"] }),
    )) === undefined;

  /** The attributes of the body this update may not give, and the entry it starts a locale of. */
  const judged = async (
    ctx: UpdateContext,
    sent: readonly string[],
  ): Promise<{ refused: readonly string[]; starts?: unknown }> => {
    const type = strapi.contentTypes[uid];
    const id = type?.kind === "singleType" ? undefined : String(ctx.params?.id ?? "");
    const existing = await anyVersion(strapi, uid, {
      fields: ["documentId"],
      ...(id === undefined ? {} : { filters: { documentId: id } }),
    });
    // Strapi makes a single type's entry, and answers 404 to an update of any other missing one.
    if (existing === undefined) return { refused: id === undefined ? [] : sent };
    return (await startsLocale(existing.documentId, ctx.query?.locale))
      ? {
          refused: sent.filter((key) => !isLocalized(type?.attributes[key])),
          starts: existing.documentId,
        }
      : { refused: sent };
  };

  const invalidKey = (key: string): Error =>
    new errors.ValidationError(`Invalid key ${key}`, { key, path: key, source: "body" });

  // Strapi's core actions may be on the controller's prototype, so it is extended; but each is the
  // result's own too, or users-permissions deletes its permissions at the next boot.
  const extended = Object.create(controller) as Record<string, unknown>;
  for (const name in controller) extended[name] = (controller as Record<string, unknown>)[name];
  return Object.assign(extended, {
    async update(ctx: UpdateContext, next?: unknown) {
      const data = ctx.request?.body?.data;
      const [first, ...others] =
        typeof data === "object" && data !== null
          ? attributes.filter((name) => Object.prototype.hasOwnProperty.call(data, name))
          : [];
      const write = async () => update.call(controller, ctx, next);
      if (first === undefined) return write();
      const { refused, starts } = await judged(ctx, [first, ...others]);
      if (refused[0] !== undefined) throw invalidKey(refused[0]);
      return starts === undefined
        ? write()
        : asFirstVersion(strapi, uid, starts, ctx.query?.locale, () => invalidKey(first), write);
    },
  });
};

/** Holds Strapi's Content Manager and content API to the rules; called as Strapi registers. */
export const guardReadOnlyFields = (strapi: ReadOnlyStrapi, rules: ReadOnlyRules): void => {
  const services = strapi.get("services");
  services.extend("plugin::content-manager.document-manager", (service: DocumentManager) =>
    guardedDocumentManager(strapi, service, rules),
  );
  services.extend("plugin::content-manager.content-types", (service: ConfigurationService) =>
    readOnlyConfiguration(service, rules),
  );
  for (const [uid, { creation }] of Object.entries(rules))
    if (creation.length > 0)
      strapi
        .get("controllers")
        .extend(uid, (controller: { update?: UpdateAction }) =>
          creationOnlyController(strapi, uid, controller, creation),
        );
};
