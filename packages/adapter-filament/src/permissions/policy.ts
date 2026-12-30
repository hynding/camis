import type { StorageLayout } from "@camis/adapter-kernel";
import { emitPhp } from "@camis/expr-php-emit";
import type { ContentType } from "@camis/ir-schema";
import { freeVars } from "@camis/expr";
import {
  CREATED_BY,
  CREATOR_SHARES_ROLE,
  PUBLIC_ROLE,
  relationPathVariables,
  type RecordVariable,
} from "@camis/permissions";
import { filamentNames, snakeColumn } from "../names";
import { readsHostEnum } from "../panel-fields";
import { phpSingleQuoted } from "../php-literal";
import type { PolicyMethodSpec, PolicySpec } from "./project";

/**
 * Where a policy reads which role the user holds: Spatie's tables (the Laravel layout), the
 * up_roles row (the Strapi layout), or, in a panel embedded in a host app, the host user's own
 * role column through the panel's PanelRole.
 */
export type RoleSource = "spatie" | "strapi" | "host";

export const HOST_ROLE = "PanelRole::of($user)";

const roleSourceOf = (layout: StorageLayout): RoleSource =>
  layout === "strapi" ? "strapi" : "spatie";

// On a Strapi database there is no Spatie permission table: a user's only authorization datum is
// the `type` of the up_roles row it links to, so a grant check becomes role membership.
const userRole = (source: RoleSource): string =>
  source === "strapi"
    ? "$user->roleType()"
    : source === "host"
      ? HOST_ROLE
      : "$user->getRoleNames()->first()";

const userData = (source: RoleSource): string[] => [
  "            'user.id' => $user->id,",
  "            'user.email' => $user->email,",
  `            'user.role' => ${userRole(source)},`,
];

// A guest has no user values a condition could compare, only its role: an absent `user.id` makes
// a condition naming it fail closed, where a null one would equal every unowned row's.
const guestData = (source: RoleSource): string[] => [
  `            ...($user === null ? ['user.role' => '${PUBLIC_ROLE}'] : [`,
  ...userData(source).map((line) => `    ${line}`),
  "            ]),",
];

// Strapi's createdBy is an admin account, while an API user's id is a row of another table:
// read as the creator's, it would match whichever entry an admin of the same id made.
const creatorData =
  "            'record.createdBy' => $user instanceof AdminUser ? $record->created_by_id : null,";

// Strapi's has-same-role-as-creator: the creating admin account holds one of the caller's roles.
const sharesRoleData =
  "            'record.creatorSharesRole' => $user instanceof AdminUser && $record->created_by_id !== null && AdminUser::query()->whereKey($record->created_by_id)->whereHas('roles', fn ($role) => $role->whereKey($user->roles->modelKeys()))->exists(),";

const recordData = (
  ct: ContentType,
  layout: StorageLayout,
  creator: boolean,
  sharesRole: boolean,
  source: RoleSource,
  /** A condition reads the entry's own key (an admin action's "not yourself"). */
  readsId: boolean,
): string[] => [
  ...ct.fields
    .filter((f) => f.type !== "relation" && f.type !== "component")
    .map((f) => {
      const read = `$record->${snakeColumn(f.name)}`;
      // A host's model casts its own enumeration's column to a case; a condition compares values.
      const value = source === "host" && readsHostEnum(f) ? `PanelValue::of(${read})` : read;
      return `            ${phpSingleQuoted(`record.${f.name}`)} => ${value},`;
    }),
  // Owning relations expose their FK as record.<name>Id so conditions can express ownership.
  // On the Strapi layout the FK is a link-table row, not a column, so the model's accessor is
  // the only way to reach it.
  ...ct.fields
    .filter(
      (f) =>
        f.type === "relation" && (f.relationKind === "manyToOne" || f.relationKind === "oneToOne"),
    )
    .map(
      (f) =>
        `            ${phpSingleQuoted(`record.${f.name}Id`)} => $record->${
          layout === "strapi" ? `${f.name}Id` : `${snakeColumn(f.name)}_id`
        },`,
    ),
  ...(readsId ? ["            'record.id' => $record->getKey(),"] : []),
  ...(creator && !ct.fields.some((f) => `record.${f.name}` === CREATED_BY) ? [creatorData] : []),
  ...(sharesRole && !ct.fields.some((f) => `record.${f.name}` === CREATOR_SHARES_ROLE)
    ? [sharesRoleData]
    : []),
];

/** How a policy reads a record variable off `row`, a model of the layout. */
const columnRead = (row: string, read: RecordVariable, layout: StorageLayout): string =>
  read.relation
    ? `${row}->${layout === "strapi" ? `${read.field}Id` : `${snakeColumn(read.field)}_id`}`
    : `${row}->${snakeColumn(read.field)}`;

const capitalize = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/**
 * The relation paths `names` reads, each relation's entry loaded afresh (so a check after a write
 * sees the entry it now holds, not one cached before) and bound only where it holds one: where it
 * holds none the path is absent and a condition reading it denies.
 */
const relationData = (
  ct: ContentType,
  types: readonly ContentType[],
  layout: StorageLayout,
  names: readonly string[],
): string[] => {
  const paths = relationPathVariables(ct, types);
  const byRelation = new Map<string, string[]>();
  for (const name of [...new Set(names)].sort()) {
    const path = paths.get(name);
    if (path === undefined) continue;
    const via = `$via${capitalize(path.relation)}`;
    const entries = byRelation.get(path.relation) ?? [];
    entries.push(`${phpSingleQuoted(name)} => ${columnRead(via, path.read, layout)}`);
    byRelation.set(path.relation, entries);
  }
  return [...byRelation].map(
    ([relation, entries]) =>
      `            ...(($via${capitalize(relation)} = $record->${relation}()->first()) === null ? [] : [${entries.join(", ")}]),`,
  );
};

/**
 * No role holds the key, so nothing the method could evaluate can grant it. Wrapping a condition
 * in `if (! false)` would leave unreachable code reading as if the condition still decided.
 */
const alwaysDenies = (m: PolicyMethodSpec): boolean => m.roles.length === 0;

/** The boolean expression that decides whether $user holds the method's grant at all. */
const grantCheck = (m: PolicyMethodSpec, source: RoleSource, guests: boolean): string => {
  if (alwaysDenies(m)) return "false";
  if (guests) return `PublicRole::allows($user, ${phpSingleQuoted(m.key)})`;
  if (source === "spatie") return `$user->can(${phpSingleQuoted(m.key)})`;
  return `in_array(${userRole(source)}, [${m.roles.map(phpSingleQuoted).join(", ")}], true)`;
};

/**
 * Whether $user holds one of `roles`. A guest holds only the public role, and a signed-in user
 * never does (PublicRole).
 */
const holdsRole = (roles: string[], source: RoleSource, guests: boolean): string => {
  const list = (names: string[]): string => `[${names.map(phpSingleQuoted).join(", ")}]`;
  if (source !== "spatie") return `in_array(${userRole(source)}, ${list(roles)}, true)`;
  if (!guests) return `$user->hasAnyRole(${list(roles)})`;
  const others = roles.filter((r) => r !== PUBLIC_ROLE);
  if (others.length === roles.length) return `$user !== null && $user->hasAnyRole(${list(roles)})`;
  return others.length === 0
    ? "$user === null"
    : `$user === null || $user->hasAnyRole(${list(others)})`;
};

/** Whether the method's body actually evaluates a condition (and so needs Ring1). */
const evaluatesCondition = (m: PolicyMethodSpec): boolean =>
  m.conditions !== undefined && !alwaysDenies(m);

// The admin signs in as an AdminUser and an API caller is a User, and a policy decides for both;
// the Strapi storage layout has no admin, and a panel embedded in a host signs the host's users in.
const userType = (source: RoleSource): string => (source === "spatie" ? "User|AdminUser" : "User");

const RESULT_HOLDS = "$result['ok'] === true && $result['value'] === true";

const method = (
  m: PolicyMethodSpec,
  ct: ContentType,
  layout: StorageLayout,
  source: RoleSource,
  guests: boolean,
  types: readonly ContentType[],
): string => {
  const user = `${userType(source)}${guests ? "|null" : ""} $user`;
  const sig = m.record
    ? `    public function ${m.method}(${user}, ${filamentNames(ct).model} $record): bool`
    : `    public function ${m.method}(${user}): bool`;
  const check = grantCheck(m, source, guests);
  if (m.conditions === undefined || alwaysDenies(m)) {
    return `${sig}\n    {\n        return ${check};\n    }`;
  }
  const groups = m.conditions;
  const conditioned = new Set(groups.flatMap((g) => g.roles));
  const outright = m.roles.filter((r) => !conditioned.has(r));
  const creator = groups.some((g) => freeVars(g.condition).includes(CREATED_BY));
  const sharesRole = groups.some((g) => freeVars(g.condition).includes(CREATOR_SHARES_ROLE));
  const data = [
    ...(guests ? guestData(source) : userData(source)),
    ...(m.record
      ? recordData(
          ct,
          layout,
          creator,
          sharesRole,
          source,
          groups.some((g) => freeVars(g.condition).includes("record.id")),
        )
      : []),
    ...(m.record
      ? relationData(
          ct,
          types,
          layout,
          groups.flatMap((g) => freeVars(g.condition)),
        )
      : []),
  ].join("\n");
  const head = `${sig}
    {
        if (! ${check}) {
            return false;
        }
${outright.length > 0 ? `        if (${holdsRole(outright, source, guests)}) {\n            return true;\n        }\n` : ""}        $data = [
${data}
        ];`;
  // Every role holding the key is held to the one condition, so holding the key is enough.
  if (outright.length === 0 && groups.length === 1) {
    return `${head}
        $result = ${emitPhp(groups[0]!.condition)};
        return ${RESULT_HOLDS};
    }`;
  }
  const tries = groups
    .map(
      (g) => `        if (${holdsRole(g.roles, source, guests)}) {
            $result = ${emitPhp(g.condition)};
            if (${RESULT_HOLDS}) {
                return true;
            }
        }`,
    )
    .join("\n");
  return `${head}
${tries}

        return false;
    }`;
};

/**
 * `guests`: the project serves callers without a session (an IR public role, on a layout with a
 * permission table), so every method takes a nullable user and asks the public role for a guest.
 */
export const emitPolicy = (
  spec: PolicySpec,
  ct: ContentType,
  layout: StorageLayout = "laravel",
  guests = false,
  /** The document's types, whose entries a condition's relation paths read. */
  types: readonly ContentType[] = [],
  source: RoleSource = roleSourceOf(layout),
): string => {
  const hasCondition = spec.methods.some((m) => evaluatesCondition(m));
  const readsEnum =
    source === "host" &&
    spec.methods.some((m) => m.record && evaluatesCondition(m)) &&
    ct.fields.some(readsHostEnum);
  const supportUses = [
    ...(source === "host" ? ["use App\\Filament\\CamisPanel\\PanelRole;\n"] : []),
    ...(readsEnum ? ["use App\\Filament\\CamisPanel\\PanelValue;\n"] : []),
    ...(guests ? ["use App\\Support\\PublicRole;\n"] : []),
    ...(hasCondition ? ["use App\\Support\\Ring1;\n"] : []),
  ].join("");
  const body = spec.methods.map((m) => method(m, ct, layout, source, guests, types)).join("\n\n");
  return `<?php

declare(strict_types=1);

namespace App\\Policies;

${[...new Set([spec.model, ...(source === "spatie" ? ["AdminUser"] : []), "User"])]
  .sort()
  .map((model) => `use App\\Models\\${model};`)
  .join("\n")}
${supportUses}
class ${spec.model}Policy
{
${body}
}
`;
};
