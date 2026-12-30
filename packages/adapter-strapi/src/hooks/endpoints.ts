import { endpointOnlyMiddlewares, withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import {
  EMAIL_CHANGE_TYPE,
  type ContentType,
  type Endpoint,
  type IrDocument,
} from "@camis/ir-schema";
import { emailChangeController } from "../accounts";
import { strapiNames } from "@camis/strapi-schema";
import { hookSlug } from "./names";

// Each endpoint's controller has one action, which its route names.
const ACTION = "handle";

/** The handler Strapi's route names for an endpoint: its own controller's one action. */
export const endpointHandler = (endpoint: Endpoint, ct: ContentType): string =>
  `api::${strapiNames(ct).singularName}.${hookSlug(endpoint.name)}.${ACTION}`;

// Strapi runs a route's config.middlewares once its auth and policies let the caller through.
const routeConfig = (endpoint: Endpoint): string => {
  const parts = [
    ...(endpoint.public === true ? ["auth: false"] : []),
    ...(endpoint.middlewares === undefined
      ? []
      : [
          `middlewares: [${endpoint.middlewares.map((m) => `"global::${hookSlug(m)}"`).join(", ")}]`,
        ]),
  ];
  return parts.length === 0 ? "" : `\n      config: { ${parts.join(", ")} },`;
};

const route = (endpoint: Endpoint, ct: ContentType): string =>
  `    {
      method: "${endpoint.method}",
      path: "${endpoint.path}",
      handler: "${endpointHandler(endpoint, ct)}",${routeConfig(endpoint)}
    },`;

// Strapi loads a routes directory in file name order, so these come before the core router's.
const routesFile = (ct: ContentType, endpoints: Endpoint[]): GeneratedFile => ({
  path: `src/api/${strapiNames(ct).singularName}/routes/01-endpoints.ts`,
  content: withMarker(
    `export default {\n  routes: [\n${endpoints.map((e) => route(e, ct)).join("\n")}\n  ],\n};\n`,
  ),
});

// Strapi asks no role on an auth: false route, so nothing but the handler stands between it and anyone.
const PUBLIC_NOTE = `
// auth: false: no caller is authenticated and no role is asked, so this handler is the only
// authorization.`;

const controllerStub = (
  endpoint: Endpoint,
  ct: ContentType,
): string => `import type { Core } from "@strapi/strapi";

// Ring 2 endpoint — hand-written. camis seeds this once and never overwrites it.
// Strapi answers ${endpoint.method} /api${endpoint.path} with it (${endpointHandler(endpoint, ct)}).${endpoint.public === true ? PUBLIC_NOTE : ""}
export default ({ strapi }: { strapi: Core.Strapi }) => ({
  async ${ACTION}(ctx) {
    // TODO: answer the request; ctx.params holds the path's :params.
    ctx.body = { data: null };
  },
});
`;

const middlewareStub = (
  endpoints: Endpoint[],
): string => `import type { Core } from "@strapi/strapi";

// Ring 2 middleware — hand-written. camis seeds this once and never overwrites it.
// Strapi runs it around the handler of ${endpoints.map((e) => `${e.method} /api${e.path}`).join(", ")}, once the caller is let through.
export default (config, { strapi }: { strapi: Core.Strapi }) =>
  async (ctx, next) => {
    // TODO: wrap the request.
    await next();
  };
`;

/**
 * A seeded file for each middleware only endpoints name, where Strapi looks for a project's; one a
 * content route names too is the route middleware's file (emitRouteHookFiles).
 */
const endpointMiddlewareFiles = (doc: IrDocument): GeneratedFile[] =>
  endpointOnlyMiddlewares(doc).map(
    (name): GeneratedFile => ({
      path: `src/middlewares/${hookSlug(name)}.ts`,
      content: middlewareStub(
        (doc.endpoints ?? []).filter((e) => (e.middlewares ?? []).includes(name)),
      ),
      mode: "seed",
    }),
  );

/**
 * Per content type with endpoints, their custom routes file, and a seeded controller each; and a
 * seeded file for each middleware only endpoints name.
 */
export const emitEndpointFiles = (
  doc: IrDocument,
  /** Whether the document has camis's own change of address, whose handlers are generated. */
  emailChange = false,
): GeneratedFile[] => [
  ...endpointMiddlewareFiles(doc),
  ...doc.contentTypes.flatMap((ct) => {
    const endpoints = (doc.endpoints ?? []).filter((e) => e.contentType === ct.name);
    if (endpoints.length === 0) return [];
    return [
      routesFile(ct, endpoints),
      ...endpoints.map((e): GeneratedFile => {
        const path = `src/api/${strapiNames(ct).singularName}/controllers/${hookSlug(e.name)}.ts`;
        return emailChange && ct.name === EMAIL_CHANGE_TYPE
          ? { path, content: emailChangeController(e.name) }
          : { path, content: controllerStub(e, ct), mode: "seed" };
      }),
    ];
  }),
];
