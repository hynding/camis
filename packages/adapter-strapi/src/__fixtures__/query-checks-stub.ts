/**
 * What the generated project's code uses of @strapi/utils's query traversals and validators, as
 * the members of a `declare module "@strapi/utils"` a compile test stubs that package with.
 */
export const QUERY_CHECKS_STUB = `
  interface QueryVisited { key: string; value: unknown; attribute?: unknown; parent?: { attribute?: unknown }; path: { raw: string | null; attribute: string | null }; schema: { uid: string }; }
  type QueryVisitor = (visited: QueryVisited) => void;
  type QueryTraverse = (visitor: QueryVisitor, options: { schema: { uid: string }; path?: QueryVisited["path"]; getModel(uid: string): { uid: string } }, data: unknown) => Promise<unknown>;
  export const traverse: { traverseQueryFilters: QueryTraverse; traverseQuerySort: QueryTraverse; traverseQueryPopulate: QueryTraverse };
  export const validate: { visitors: { throwRestrictedRelations(auth: unknown): QueryVisitor } };
`;
