import {
  endpointLeftOut,
  type ApiStyle,
  type GeneratedFile,
  type StorageLayout,
} from "@camis/adapter-kernel";
import type { CapabilityGap, Endpoint, IrDocument } from "@camis/ir-schema";
import { PUBLIC_ROLE, type Role } from "@camis/permissions";
import { phpSingleQuoted } from "../php-literal";
import { endpointGuardsDoc } from "../strapi-api/core/endpoint-guards";
import { PHP_MARKER } from "./names";

export const ENDPOINTS_CONTROLLER = "CamisEndpoints";

export interface EndpointsPlan {
  /** The endpoints the generated app routes. */
  served: Endpoint[];
  gaps: CapabilityGap[];
}

/** Only the Strapi API style on the laravel storage layout routes endpoints, beside Strapi's routes. */
export const endpointsPlan = (
  doc: IrDocument,
  apiStyle: ApiStyle,
  storage: StorageLayout,
): EndpointsPlan => {
  const endpoints = doc.endpoints ?? [];
  if (apiStyle === "strapi" && storage === "laravel") return { served: endpoints, gaps: [] };
  return {
    served: [],
    gaps: endpoints.map(
      (e): CapabilityGap => ({
        feature: "endpoint",
        location: { contentType: e.contentType, rule: e.name },
        severity: "downgrade",
        message: `endpoint "${e.name}" (${e.method} ${e.path}) is served only by apiStyle "strapi" on the laravel storage layout; its route${endpointLeftOut(e)} not generated`,
      }),
    ),
  };
};

/** The endpoint's path as Laravel routes it: Strapi's `:param` is Laravel's `{param}`. */
export const laravelPath = (e: Endpoint): string => e.path.replace(/:([^/]+)/g, "{$1}");

/**
 * The route default naming the endpoint a route reaches, which CamisEndpoints and the guards read.
 * Laravel lets a path parameter replace a default of the same name, and an IR path parameter is
 * letters, digits, _ and -, so the dot keeps any parameter from choosing another endpoint.
 */
export const ENDPOINT_ROUTE_DEFAULT = "camis.endpoint";

/** The endpoint's route, under the API's prefix, naming the endpoint CamisEndpoints dispatches to. */
export const endpointRoute = (e: Endpoint): string =>
  `Route::${e.method.toLowerCase()}(${phpSingleQuoted(laravelPath(e))}, ${ENDPOINTS_CONTROLLER}::class)->defaults(${phpSingleQuoted(ENDPOINT_ROUTE_DEFAULT)}, ${phpSingleQuoted(e.name)})`;

const describe = (e: Endpoint): string => `${e.method} /api${e.path}`;

// Strapi asks no role on a public route, so nothing but the handler stands between it and anyone.
const PUBLIC_DOC = [
  "",
  "Public: no caller is authenticated and no role is asked, so this handler is the only",
  "authorization.",
];

const docLines = (e: Endpoint): string =>
  [...(e.public === true ? PUBLIC_DOC : []), ...endpointGuardsDoc(e)]
    .map((line) => (line === "" ? "\n     *" : `\n     * ${line}`))
    .join("");

const contract = (e: Endpoint): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Hooks\\Contracts;

use Illuminate\\Http\\Request;

interface ${e.name}Endpoint
{
    /**
     * Answers ${describe(e)}; $request->route('<param>') holds each of the path's :params. An array
     * or JsonSerializable is sent as JSON, a Response as it is; a StrapiError answers with its status.${docLines(e)}
     */
    public function handle(Request $request): mixed;
}
`;

const stub = (e: Endpoint): string => `<?php

declare(strict_types=1);

namespace App\\Hooks;

use App\\Hooks\\Contracts\\${e.name}Endpoint;
use Illuminate\\Http\\Request;

// Ring 2 endpoint — hand-written. camis seeds this once and never overwrites it.
final class ${e.name} implements ${e.name}Endpoint
{
    public function handle(Request $request): mixed
    {
        // TODO: answer ${describe(e)}.
        return ['data' => null];
    }
}
`;

const middlewareContract = (name: string, endpoints: Endpoint[]): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Hooks\\Contracts;

use Closure;
use Illuminate\\Http\\Request;
use Symfony\\Component\\HttpFoundation\\Response;

interface ${name}Middleware
{
    /**
     * Wraps the handler of ${endpoints.map(describe).join(", ")}, once the caller is let through:
     * call $next($request) to go on.
     *
     * @param Closure(Request): Response $next
     */
    public function handle(Request $request, Closure $next): Response;
}
`;

const middlewareStub = (name: string, endpoints: Endpoint[]): string => `<?php

declare(strict_types=1);

namespace App\\Hooks;

use App\\Hooks\\Contracts\\${name}Middleware;
use Closure;
use Illuminate\\Http\\Request;
use Symfony\\Component\\HttpFoundation\\Response;

// Ring 2 middleware — hand-written. camis seeds this once and never overwrites it.
final class ${name} implements ${name}Middleware
{
    public function handle(Request $request, Closure $next): Response
    {
        // TODO: wrap the request (${endpoints.map((e) => e.name).join(", ")}).
        return $next($request);
    }
}
`;

/** The roles that may call a non-public endpoint, by name; null when anyone may. */
const callers = (e: Endpoint, roles: Role[], secured: boolean): string[] | null =>
  !secured || e.public === true
    ? null
    : roles
        .filter((r) => (r.endpoints ?? []).includes(e.name))
        .map((r) => r.name)
        .sort();

// The middlewares each endpoint names, which run around its handler once its role is checked.
const middlewareRows = (endpoints: Endpoint[]): string =>
  [...endpoints]
    .filter((e) => e.middlewares !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (e) =>
        `        ${phpSingleQuoted(e.name)} => [${(e.middlewares ?? []).map((m) => `\\App\\Hooks\\${m}::class`).join(", ")}],`,
    )
    .join("\n");

const controller = (
  endpoints: Endpoint[],
  roles: Role[],
  secured: boolean,
  generated: ReadonlyMap<string, string>,
): string => {
  const wrapped = middlewareRows(endpoints);
  const rows = [...endpoints]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => {
      const who = callers(e, roles, secured);
      return `        ${phpSingleQuoted(e.name)} => [${generated.get(e.name) ?? `\\App\\Hooks\\${e.name}`}::class, ${
        who === null ? "null" : `[${who.map(phpSingleQuoted).join(", ")}]`
      }],`;
    })
    .join("\n");
  const check = secured
    ? `
        if ($roles !== null && ! StrapiApiTokens::active() && ! self::holds($request->user(), $roles)) {
            throw new StrapiError(403, 'ForbiddenError', 'Forbidden');
        }
`
    : "";
  const holds = secured
    ? `

    /**
     * Whether the caller's role lists the endpoint: a caller without a session holds the public role.
     *
     * @param list<string> $roles
     */
    private static function holds(mixed $user, array $roles): bool
    {
        return $user instanceof User ? $user->hasAnyRole($roles) : in_array('${PUBLIC_ROLE}', $roles, true);
    }`
    : "";
  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api;

use App\\Http\\Controllers\\Controller;${secured ? "\nuse App\\Models\\User;\nuse App\\Support\\StrapiApiTokens;\nuse App\\Support\\StrapiError;" : ""}
use Illuminate\\Http\\Request;${wrapped === "" ? "" : "\nuse Illuminate\\Pipeline\\Pipeline;\nuse Illuminate\\Routing\\Router;"}

/**
 * Strapi's custom routes: each IR endpoint's route reaches its hand-written handler in app/Hooks,
 * once the caller's role lists the endpoint (null: anyone may call it). An API token is checked
 * where Strapi checks it, before the route: a full-access token calls every endpoint.${
   wrapped === ""
     ? ""
     : "\n * An endpoint's middlewares then wrap its handler, outermost first, as Strapi runs a route's\n * config.middlewares once the caller is let through."
 }
 */
final class ${ENDPOINTS_CONTROLLER} extends Controller
{
    /** @var array<string, array{class-string, list<string>|null}> */
    private const ENDPOINTS = [
${rows}
    ];
${
  wrapped === ""
    ? ""
    : `
    /** @var array<string, list<class-string>> */
    private const MIDDLEWARES = [
${wrapped}
    ];
`
}
    public function __invoke(Request $request): mixed
    {
${
  wrapped === ""
    ? `        [$handler${secured ? ", $roles" : ""}] = self::ENDPOINTS[(string) $request->route(${phpSingleQuoted(ENDPOINT_ROUTE_DEFAULT)})];${check}
        return app($handler)->handle($request);`
    : `        $endpoint = (string) $request->route(${phpSingleQuoted(ENDPOINT_ROUTE_DEFAULT)});
        [$handler${secured ? ", $roles" : ""}] = self::ENDPOINTS[$endpoint];${check}
        return (new Pipeline(app()))
            ->send($request)
            ->through(self::MIDDLEWARES[$endpoint] ?? [])
            ->then(fn (Request $request): mixed => Router::toResponse($request, app($handler)->handle($request)));`
}
    }${holds}
}
`;
};

/**
 * Each endpoint's contract and seeded handler, each middleware's in `seeded` (those no content
 * route names, whose own seam route-hooks writes), and the controller its route reaches.
 */
export const emitEndpointFiles = (
  endpoints: Endpoint[],
  roles: Role[],
  secured: boolean,
  seeded: string[] = [],
  /** The class answering each endpoint a generated handler does, which has no contract or stub. */
  generated: ReadonlyMap<string, string> = new Map(),
): GeneratedFile[] =>
  endpoints.length === 0
    ? []
    : [
        ...endpoints
          .filter((e) => !generated.has(e.name))
          .flatMap((e): GeneratedFile[] => [
            { path: `app/Hooks/Contracts/${e.name}Endpoint.php`, content: contract(e) },
            { path: `app/Hooks/${e.name}.php`, content: stub(e), mode: "seed" },
          ]),
        ...seeded.flatMap((name): GeneratedFile[] => {
          const wrapped = endpoints.filter((e) => (e.middlewares ?? []).includes(name));
          return [
            {
              path: `app/Hooks/Contracts/${name}Middleware.php`,
              content: middlewareContract(name, wrapped),
            },
            { path: `app/Hooks/${name}.php`, content: middlewareStub(name, wrapped), mode: "seed" },
          ];
        }),
        {
          path: `app/Http/Controllers/Api/${ENDPOINTS_CONTROLLER}.php`,
          content: controller(endpoints, roles, secured, generated),
        },
      ];
