// A text stated as trim: true (issue #160), copied into each generated project that states one as
// src/safeguards/trim.ts. Strapi has no such property, and stores what it is given. Each write
// through its document service (the content API's, the Content Manager's and its MCP tools', code
// calling strapi.documents()) is trimmed here, components and dynamic zones included, before
// Strapi's validator checks it; and the content API's body once more ahead of its controllers, so
// that a grant's conditions read the values that will be stored. Strapi's admin form checks a text
// in the browser, as typed: it is told of no check there that white space at its ends could fail,
// and shows the server's answer in its place.

import { trimmedText } from "./trimmed-text";

/** The uid of each content type and component with a trimmed text → the attributes that are. */
export type TrimmedAttributes = Readonly<Record<string, readonly string[]>>;

type Values = Record<string, unknown>;

interface Attribute {
  type?: string;
  component?: string;
}

interface DocumentContext {
  uid: string;
  params: { data?: unknown; [param: string]: unknown };
}

type Action = (ctx: { request?: { body?: { data?: unknown } } }, next?: unknown) => unknown;

/** The parts of Strapi the trimming uses. */
export interface TrimStrapi {
  getModel(uid: string): { attributes: Record<string, Attribute> } | undefined;
  documents: { use(middleware: (ctx: DocumentContext, next: () => unknown) => unknown): unknown };
  get(name: "controllers" | "services"): {
    extend(uid: string, wrap: (current: Record<string, unknown>) => object): unknown;
  };
}

/** A content type or component as the Content Manager describes it to its form. */
interface FormModel {
  uid?: string;
  attributes?: Record<string, Values>;
}

const isValues = (value: unknown): value is Values =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const attributesOf = (trimmed: TrimmedAttributes, uid: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(trimmed, uid) ? trimmed[uid]! : [];

/** A write's data with each trimmed text as it is stored; everything else as it was given. */
export const trimmedData = (
  strapi: TrimStrapi,
  uid: string,
  data: unknown,
  trimmed: TrimmedAttributes,
): unknown => {
  if (!isValues(data)) return data;
  const own = attributesOf(trimmed, uid);
  const attributes = strapi.getModel(uid)?.attributes ?? {};
  const held = (item: unknown, component: unknown): unknown =>
    typeof component === "string" ? trimmedData(strapi, component, item, trimmed) : item;
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => {
      if (typeof value === "string") return [key, own.includes(key) ? trimmedText(value) : value];
      const attribute = Object.prototype.hasOwnProperty.call(attributes, key)
        ? attributes[key]!
        : {};
      if (attribute.type === "component")
        return [
          key,
          Array.isArray(value)
            ? value.map((item) => held(item, attribute.component))
            : held(value, attribute.component),
        ];
      if (attribute.type === "dynamiczone" && Array.isArray(value))
        return [
          key,
          value.map((item: unknown) => held(item, isValues(item) ? item.__component : undefined)),
        ];
      return [key, value];
    }),
  );
};

/** The model without the checks of a trimmed text that must not run on it as typed. */
export const formModel = (model: FormModel, trimmed: TrimmedAttributes): FormModel => {
  const own = attributesOf(trimmed, model.uid ?? "");
  if (own.length === 0 || model.attributes === undefined) return model;
  return {
    ...model,
    attributes: Object.fromEntries(
      Object.entries(model.attributes).map(([key, attribute]) => {
        if (!own.includes(key)) return [key, attribute];
        const rest = Object.fromEntries(
          Object.entries(attribute).filter(([check]) => check !== "regex" && check !== "maxLength"),
        );
        // A uid stating no expression is held to Strapi's own.
        return [key, attribute.type === "uid" ? { ...rest, regex: "[\\s\\S]*" } : rest];
      }),
    ),
  };
};

/** Trims every write of Strapi's; `types` are the content types that hold a trimmed text. */
export const trimTexts = (
  strapi: TrimStrapi,
  trimmed: TrimmedAttributes,
  types: readonly string[],
): void => {
  strapi.documents.use((ctx, next) => {
    if (types.includes(ctx.uid) && isValues(ctx.params?.data))
      ctx.params = { ...ctx.params, data: trimmedData(strapi, ctx.uid, ctx.params.data, trimmed) };
    return next();
  });
  strapi.get("services").extend("plugin::content-manager.data-mapper", (mapper) => ({
    ...mapper,
    toDto: (model: FormModel) =>
      (mapper.toDto as (described: FormModel) => unknown)(formModel(model, trimmed)),
  }));
  for (const uid of types)
    strapi.get("controllers").extend(uid, (controller) => {
      const actions: Record<string, Action> = {};
      for (const name of ["create", "update"]) {
        const action = controller[name];
        if (typeof action !== "function") continue;
        actions[name] = (ctx, next) => {
          const body = ctx.request?.body;
          if (isValues(body)) body.data = trimmedData(strapi, uid, body.data, trimmed);
          return (action as Action).call(controller, ctx, next);
        };
      }
      // Strapi's core actions may be on the controller's prototype, so it is extended; but each is
      // the result's own too, or users-permissions deletes its permissions at the next boot.
      const extended = Object.create(controller) as Record<string, unknown>;
      for (const name in controller) extended[name] = controller[name];
      return Object.assign(extended, actions);
    });
};
