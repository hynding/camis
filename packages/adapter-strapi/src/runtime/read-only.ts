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

/** The parts of Strapi the guard uses. */
export interface ReadOnlyStrapi {
  get(name: "services" | "controllers"): Registry;
  contentTypes: Record<string, { kind?: string; attributes: Record<string, Attribute> }>;
  documents(uid: string): {
    findOne(params: object): Promise<Values | null | undefined>;
    findFirst(params: object): Promise<Values | null | undefined>;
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

  /** The data without the attributes `held` answers for, each refused if it answers another. */
  const checked = (
    uid: string,
    data: Values,
    attributes: readonly string[],
    held: (key: string) => unknown,
    why: string,
  ): Values => {
    const sent = attributes.filter((key) => Object.prototype.hasOwnProperty.call(data, key));
    for (const key of sent)
      if (!same(attributeOf(uid, key), data[key], held(key))) throw refusal(key, why);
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

  const updated = async (
    uid: string,
    documentId: string,
    options: WriteOptions,
    fields: ReadOnlyFields,
  ): Promise<Values> => {
    const data = options.data ?? {};
    const all = [...fields.server, ...fields.creation];
    const sent = all.filter((key) => Object.prototype.hasOwnProperty.call(data, key));
    if (sent.length === 0) return data;
    const params = { fields: sent, status: "draft" };
    const stored = await strapi
      .documents(uid)
      .findOne({ ...params, documentId, ...(options.locale ? { locale: options.locale } : {}) });
    if (stored) {
      const read = (key: string): unknown => stored[key];
      const rest = checked(uid, data, fields.server, read, SERVER_MESSAGE);
      return checked(uid, rest, fields.creation, read, CREATION_MESSAGE);
    }
    // The entry's first version in this locale: a value each locale keeps is given now, and one
    // they share is the entry's already.
    const other = await strapi
      .documents(uid)
      .findFirst({ ...params, filters: { documentId }, locale: "*" });
    const shared = (key: string): boolean =>
      other !== null &&
      other !== undefined &&
      attributeOf(uid, key)?.pluginOptions?.i18n?.localized !== true;
    const read = (key: string): unknown => other?.[key];
    const rest = checked(uid, data, fields.server.filter(shared), read, SERVER_MESSAGE);
    return created(
      uid,
      checked(uid, rest, fields.creation.filter(shared), read, CREATION_MESSAGE),
      fields.server.filter((key) => !shared(key)),
    );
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
      return service.update(
        id,
        uid,
        fields === undefined
          ? options
          : { ...options, data: await updated(uid, id, options, fields) },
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
          : await updated(
              uid,
              id,
              { data: body, locale: body.locale },
              { ...fields, creation: [] },
            ),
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
  request?: { body?: { data?: unknown } };
}

/**
 * A content API controller whose update refuses a body naming an attribute given only on create,
 * as Strapi refuses a non-writable one. A single type's update that makes its entry is a create.
 */
export const creationOnlyController = (
  strapi: ReadOnlyStrapi,
  uid: string,
  controller: { update?: UpdateAction },
  attributes: readonly string[],
): object => {
  const { update } = controller;
  if (typeof update !== "function") return controller;
  // Strapi's core actions are on the controller's prototype, so it is extended, not copied.
  return Object.assign(Object.create(controller) as object, {
    async update(ctx: UpdateContext, next?: unknown) {
      const data = ctx.request?.body?.data;
      const key =
        typeof data === "object" && data !== null
          ? attributes.find((name) => Object.prototype.hasOwnProperty.call(data, name))
          : undefined;
      const creates =
        key !== undefined &&
        strapi.contentTypes[uid]?.kind === "singleType" &&
        !(await strapi.documents(uid).findFirst({ fields: ["documentId"], locale: "*" }));
      if (key !== undefined && !creates)
        throw new errors.ValidationError(`Invalid key ${key}`, { key, path: key, source: "body" });
      return update.call(controller, ctx, next);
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
