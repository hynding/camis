import type { Endpoint, IrDocument } from "@camis/ir-schema";
import { endpointGuardNames } from "./endpoint-guards";

/**
 * The middlewares only endpoints name, each once and by name: a target seeds these beside the
 * document's route middlewares, which it seeds already.
 */
export const endpointOnlyMiddlewares = (doc: IrDocument): string[] => {
  const routed = new Set((doc.middlewares ?? []).map((r) => r.name));
  return [...new Set((doc.endpoints ?? []).flatMap((e) => e.middlewares ?? []))]
    .filter((name) => !routed.has(name))
    .sort();
};

/**
 * What a target that does not serve the endpoint leaves out with its route, for a gap's message:
 * " and its guards (…) and middlewares (…) are", naming those it declares, or " is" for neither.
 */
export const endpointLeftOut = (e: Endpoint): string => {
  const guards = endpointGuardNames(e);
  const parts = [
    ...(guards.length > 0 ? [`guards (${guards.join(", ")})`] : []),
    ...(e.middlewares !== undefined ? [`middlewares (${e.middlewares.join(", ")})`] : []),
  ];
  return parts.length === 0 ? " is" : ` and its ${parts.join(" and ")} are`;
};
