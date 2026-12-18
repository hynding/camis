import { phpSingleQuoted } from "../../php-literal";
import type { WhereNode, WhereValue } from "./query-ast";

const phpLit = (v: WhereValue): string => {
  if (v.kind === "userId") return "$user->id";
  const x = v.value;
  if (x === null) return "null";
  if (typeof x === "boolean") return x ? "true" : "false";
  if (typeof x === "number") return JSON.stringify(x);
  return phpSingleQuoted(x);
};

/**
 * A column of the row `q` reads: by its own name, or, inside a relation's query (`related`),
 * through that query, which names a relation to the type itself by an alias.
 */
const columnOf = (column: string, q: string, related: boolean): string =>
  related ? `${q}->qualifyColumn(${phpSingleQuoted(column)})` : phpSingleQuoted(column);

const stmt = (node: WhereNode, q: string, user: string, or: boolean, related = false): string => {
  const method = or ? "orWhere" : "where";
  if (node.kind === "eq") {
    if (node.link !== undefined) {
      const { table, local, foreign, owner } = node.link;
      const ownerId = related ? columnOf("id", q, true) : phpSingleQuoted(`${owner}.id`);
      const isNull = node.value.kind === "lit" && node.value.value === null;
      const existsMethod = isNull
        ? or
          ? "orWhereNotExists"
          : "whereNotExists"
        : or
          ? "orWhereExists"
          : "whereExists";
      const extra = isNull
        ? ""
        : `->where(${phpSingleQuoted(`${table}.${foreign}`)}, ${phpLit(node.value)})`;
      return `${q}->${existsMethod}(function ($s) use (${related ? `${user}, ${q}` : user}) { $s->selectRaw('1')->from(${phpSingleQuoted(table)})->whereColumn(${phpSingleQuoted(`${table}.${local}`)}, ${ownerId})${extra}; });`;
    }
    const column = columnOf(node.column, q, related);
    if (node.value.kind === "lit" && node.value.value === null) {
      return `${q}->${or ? "orWhereNull" : "whereNull"}(${column});`;
    }
    return `${q}->${method}(${column}, '=', ${phpLit(node.value)});`;
  }
  if (node.kind === "has") {
    const inner = stmt(node.node, "$q", user, false, true);
    return `${q}->${or ? "orWhereHas" : "whereHas"}(${phpSingleQuoted(node.relation)}, function ($q) use (${user}) { ${inner} });`;
  }
  if (node.kind === "creatorSharesRole") {
    return `${q}->${or ? "orWhereIn" : "whereIn"}('created_by_id', \\App\\Models\\AdminUser::query()->select('id')->whereHas('roles', fn ($role) => $role->whereKey(${user}->roles->modelKeys())));`;
  }
  const inner = node.args.map((a, i) => stmt(a, "$q", user, node.kind === "or" && i > 0)).join(" ");
  return `${q}->${method}(function ($q) use (${user}) { ${inner} });`;
};

/** PHP statements applying `node` to the Eloquent/Query Builder variable `q` for `user`. */
export const renderEloquent = (node: WhereNode, q: string, user: string): string =>
  stmt(node, q, user, false);
