// Holds the filters and sorts inside a populate to what the caller may find (issues #111 and #113),
// copied into each generated project as src/content-api/populate-filters.ts. Strapi 5.67 refuses a
// filter or a sort of the query's own through a relation to a type the caller may not `find`, but
// checks the ones inside a populate against no grant: `populate[writer][filters][role][type]=x`
// answers whether a user holds a role, and the like whether an entry of any type holds a value. A
// custom API token's scopes are such grants, so this holds in every project, whatever its roles.

import { errors, traverse, validate } from "@strapi/utils";

type Visitor = ReturnType<typeof validate.visitors.throwRestrictedRelations>;
type Visited = Parameters<Visitor>[0];
type Model = Visited["schema"];

type ValidateQuery = (
  query: Record<string, unknown>,
  schema: Model,
  options?: { auth?: unknown },
) => Promise<unknown>;

export interface ValidatingStrapi {
  getModel(uid: string): Model;
  contentAPI: { validate: { query: ValidateQuery } };
}

/** What an account may do, by its role. */
const ACCOUNT_GRANTS = ["plugin::users-permissions.role", "plugin::users-permissions.permission"];

/**
 * Refuses a filter or a sort through an account's role. Strapi checks nothing against the grants of
 * a caller it did not authenticate (a route open to anyone, `auth: false`), the query's own filters
 * included: what else such a route tells is its opener's choice, but no one's role is.
 */
const throwAccountGrants: Visitor = ({ key, attribute, path }) => {
  const target = (attribute as { target?: unknown } | undefined)?.target;
  if (!ACCOUNT_GRANTS.includes(target as string)) return;
  throw new errors.ValidationError(`Invalid key ${key} at ${String(path.attribute ?? key)}`, {
    key,
    path: path.attribute,
  });
};

/** A refusal's details as Strapi's own validators give them: which parameter it is of. */
const naming = async (param: string, check: () => Promise<unknown>): Promise<void> => {
  try {
    await check();
  } catch (error) {
    if (error instanceof errors.ValidationError)
      Object.assign((error as { details?: object }).details ?? {}, { source: "query", param });
    throw error;
  }
};

/**
 * Whether the key is a query keyword here rather than an attribute of its name, as Strapi's own
 * traversal of a populate tells: below a relation or a component every key is one.
 */
const isKeyword = ({ attribute, parent }: Visited): boolean =>
  attribute === undefined || attribute === null || parent?.attribute !== undefined;

const checkQuery = async (
  getModel: (uid: string) => Model,
  query: Record<string, unknown>,
  schema: Model,
  auth: unknown,
): Promise<void> => {
  const refusing =
    auth === undefined || auth === null
      ? throwAccountGrants
      : validate.visitors.throwRestrictedRelations(auth);
  const { filters, sort, populate } = query;
  // Of a caller it knows, Strapi has checked the query's own by now.
  if (refusing === throwAccountGrants) {
    const options = { schema, getModel };
    await naming("filters", () => traverse.traverseQueryFilters(refusing, options, filters ?? {}));
    await naming("sort", () => traverse.traverseQuerySort(refusing, options, sort ?? {}));
  }
  if (populate === undefined || populate === null || populate === "*") return;
  // Strapi's traversal hands every keyword below a populate to its visitor and goes no further.
  const visitor = async (visited: Visited): Promise<void> => {
    if (visited.value === undefined || visited.value === null || !isKeyword(visited)) return;
    const options = { schema: visited.schema, path: visited.path, getModel };
    if (visited.key === "filters")
      await traverse.traverseQueryFilters(refusing, options, visited.value);
    if (visited.key === "sort") await traverse.traverseQuerySort(refusing, options, visited.value);
  };
  await naming("populate", () =>
    traverse.traverseQueryPopulate(visitor, { schema, getModel }, populate),
  );
};

/** The Strapi instances guarded already: the extension and camis's safeguards both ask. */
const guarded = new WeakSet<object>();

/**
 * Checks what a populate filters or sorts through after Strapi's own validation of a content API
 * query, wherever that is called from: its core controllers, users-permissions' and upload's.
 */
export const guardPopulateFilters = (strapi: ValidatingStrapi): void => {
  if (guarded.has(strapi)) return;
  guarded.add(strapi);
  const { validate: validators } = strapi.contentAPI;
  const validateQuery = validators.query;
  validators.query = async (query, schema, options) => {
    await validateQuery.call(validators, query, schema, options);
    await checkQuery((uid) => strapi.getModel(uid), query, schema, options?.auth);
  };
};
