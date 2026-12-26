import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import type { ApiTypeRules, TokenAction } from "./api-enforcement";
import type { ApiReach, Reached } from "./api-reach";

// What a custom API token may do on the routes camis serves (issue #115). Strapi holds the token
// to its own scopes, and it stands for no role and no user, so no condition can be decided for it:
// an action a role holds under one is refused to it, and what it reaches of a type read under one
// is hidden. A type that reaches entries no rule narrows is refused to it whole. Whatever camis
// keeps from a token, or cannot hold one to, is a gap.

const ACTIONS: readonly TokenAction[] = ["read", "create", "update", "delete"];
const FULL_TOKENS = "a full-access or read-only token";

const quoted = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(", ");

const listed = (items: readonly string[]): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;

const gap = (message: string, contentType?: string): CapabilityGap => ({
  feature: "apiCustomToken",
  location: contentType === undefined ? {} : { contentType },
  severity: "downgrade",
  message,
});

/** The roles the rules restrict that hold one of the type's actions under a condition. */
const conditionedRoles = (type: ApiTypeRules, actions: readonly TokenAction[]): string[] =>
  Object.keys(type.roles)
    .filter((role) => !type.admins.includes(role))
    .filter((role) => actions.some((action) => Array.isArray(type.roles[role]![action])))
    .sort();

/** The type's actions no role holds under a condition: an entry read under one is not changed. */
const unconditioned = (type: ApiTypeRules): TokenAction[] => {
  const free = (action: TokenAction): boolean => conditionedRoles(type, [action]).length === 0;
  return ACTIONS.filter(
    (action) => free(action) && (action === "read" || action === "create" || free("read")),
  );
};

export interface CustomTokenAccess {
  tokens: TokenAction[];
  gaps: CapabilityGap[];
}

const collectionAccess = (
  type: ApiTypeRules,
  reached: Reached,
  nameOf: (uid: string) => string,
): CustomTokenAccess => {
  const name = type.contentType;
  const tokens = unconditioned(type);
  const closed = ACTIONS.filter((action) => !tokens.includes(action));
  const roles = conditionedRoles(type, ACTIONS);
  const hidden = reached.conditioned.filter((other) => other !== name);
  const gaps: CapabilityGap[] = [];
  if (closed.length > 0)
    gaps.push(
      gap(
        `a custom API token is refused (403) ${listed(closed)} of "${name}": role${roles.length > 1 ? "s" : ""} ${listed(roles.map((r) => `"${r}"`))} ${roles.length > 1 ? "hold" : "holds"} it under a condition, and a token is no role or user to hold it to`,
        name,
      ),
    );
  if (hidden.length > 0)
    gaps.push(
      gap(
        `a custom API token gets no ${quoted(hidden)} through "${name}", whatever its scopes: a role reads it under a condition, so a populate or a filter finds none, a sort through it is refused (400) and so is a write that links one (403)`,
        name,
      ),
    );
  for (const [attribute, write] of Object.entries(type.relations))
    if (write.refusedTo !== undefined && write.refusedTo.length > 0)
      gaps.push(
        gap(
          `a custom API token may not write "${attribute}" of "${name}" (403), as a role may not: it moves entries of "${nameOf(write.target)}"; write their own side of the relation instead`,
          name,
        ),
      );
  return { tokens, gaps };
};

/** Strapi's own controller serves a single type: camis checks its request, and narrows nothing. */
const singleAccess = (type: ApiTypeRules, reached: Reached): CustomTokenAccess => {
  const name = type.contentType;
  if (reached.conditioned.length > 0)
    return {
      tokens: [],
      gaps: [
        gap(
          `a custom API token is refused (403) every action on single type "${name}": it reaches ${quoted(reached.conditioned)}, which a role reads under a condition, and Strapi's own controller serves it unnarrowed`,
          name,
        ),
      ],
    };
  const linked = Object.keys(type.relations);
  return {
    tokens: linked.length > 0 ? ["read", "delete"] : ["read", "update", "delete"],
    gaps:
      linked.length > 0
        ? [
            gap(
              `a custom API token is refused (403) update of single type "${name}": ${quoted(linked)} changes entries at its other end, which Strapi's own controller writes unchecked`,
              name,
            ),
          ]
        : [],
  };
};

/** What the rules open to a custom token on one served type, and what the report says of it. */
export const customTokenAccess = (
  type: ApiTypeRules,
  single: boolean,
  reached: Reached,
  /** The IR name of a type, by its uid. */
  nameOf: (uid: string) => string,
): CustomTokenAccess => {
  const name = type.contentType;
  const access = reached.anyType
    ? {
        tokens: [],
        gaps: [
          gap(
            `a custom API token is refused (403) every action on "${name}": it reaches a polymorphic relation or a file's related entries, which may be of any type and no rule narrows; give the client a role, or ${FULL_TOKENS}`,
            name,
          ),
        ],
      }
    : single
      ? singleAccess(type, reached)
      : collectionAccess(type, reached, nameOf);
  const conditioned = conditionedRoles(type, ACTIONS).length > 0;
  return {
    tokens: access.tokens,
    gaps: [
      ...access.gaps,
      ...(type.assign.length > 0
        ? [
            gap(
              `${quoted(type.assign)} of "${name}" ${type.assign.length > 1 ? "are" : "is"} assigned from the session user, and an API token has none: what a token sends there is ignored, and an entry it creates names no one`,
              name,
            ),
          ]
        : []),
      ...(conditioned
        ? [
            gap(
              `a full-access or read-only API token is held to no condition on "${name}": it reads every entry, and a full-access one writes them`,
              name,
            ),
          ]
        : []),
    ],
  };
};

/** What a custom token meets where the plugins' own controllers answer. */
export const pluginTokenGaps = (
  doc: IrDocument,
  reach: ApiReach,
  uploadsChecked: boolean,
): CapabilityGap[] => {
  const user = doc.contentTypes.find((ct) => ct.builtin === "user");
  const linked = reach.reachedFromUser.conditioned;
  return [
    ...(user !== undefined && linked.length > 0
      ? [
          gap(
            `users-permissions serves GET /api/users, not camis: a custom API token holding its find and that of ${quoted(linked)} reads there every entry a user links to, under no condition`,
            user.name,
          ),
        ]
      : []),
    ...(uploadsChecked
      ? [
          gap(
            `the upload API refuses a custom API token (403): a file's related entries may be of any type, and no rule says which files a token may change; use ${FULL_TOKENS}`,
          ),
        ]
      : []),
  ];
};
