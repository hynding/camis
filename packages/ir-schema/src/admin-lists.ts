import { z } from "zod";
import { expression } from "@camis/expr";
import { fieldName, typeName } from "./identifiers";

/** A column's path: a field (or a column the host keeps, such as `createdAt`), or one relation's. */
const listPath = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/, "must be field or relation.field");

const valueColumn = z
  .object({
    path: listPath,
    label: z.string().min(1).optional(),
    searchable: z.boolean().optional(),
    sortable: z.boolean().optional(),
    /** How the value shows: a badge, a date and time, or the time since it. */
    format: z.enum(["badge", "dateTime", "since"]).optional(),
  })
  .strict();
/** How many entries a relation of the row holds. */
const countColumn = z
  .object({
    count: fieldName,
    label: z.string().min(1).optional(),
    sortable: z.boolean().optional(),
  })
  .strict();
export const listColumn = z.union([valueColumn, countColumn]);

const fieldFilter = z
  .object({ name: fieldName, label: z.string().min(1).optional(), field: fieldName })
  .strict();
const trashedFilter = z
  .object({ name: fieldName, label: z.string().min(1).optional(), kind: z.literal("trashed") })
  .strict();
/**
 * A filter hand-written code applies to the list's query (Ring 2): a switch, or a choice of
 * `options` (value to label) where it lists them.
 */
const queryFilter = z
  .object({
    name: fieldName,
    label: z.string().min(1).optional(),
    query: typeName,
    options: z.record(z.string(), z.string()).optional(),
  })
  .strict();
export const listFilter = z.union([fieldFilter, trashedFilter, queryFilter]);

/** How the admin lists a type: its columns, order, the rows it holds, its filters, its page. */
export const adminList = z
  .object({
    columns: z.array(listColumn).min(1).optional(),
    sort: z
      .object({ by: listPath, direction: z.enum(["asc", "desc"]).optional() })
      .strict()
      .optional(),
    /** Ring 1 over `record.*`: the only rows the admin lists or opens. */
    scope: expression.optional(),
    filters: z.array(listFilter).optional(),
    perPage: z.number().int().min(1).max(500).optional(),
    /** Listed only: no create or edit page (actions still run). */
    readOnly: z.boolean().optional(),
    /** Left out of the admin's menu: reached from another view (a detail view's relation list). */
    hidden: z.boolean().optional(),
  })
  .strict();
export type AdminList = z.infer<typeof adminList>;
export type ListColumn = z.infer<typeof listColumn>;
export type ListFilter = z.infer<typeof listFilter>;

const issue = (ctx: z.RefinementCtx, irCode: string, message: string, path: (string | number)[]) =>
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, params: { irCode }, path });

export const refineList = (
  typeName: string,
  fieldNames: ReadonlySet<string>,
  softDelete: boolean,
  list: AdminList,
  ctx: z.RefinementCtx,
): void => {
  const deep = (path: string, at: (string | number)[]) => {
    if (path.split(".").length > 2)
      issue(
        ctx,
        "list_path_depth",
        `the list of "${typeName}" reads "${path}", more than one relation away`,
        at,
      );
  };
  (list.columns ?? []).forEach((c, i) => {
    if ("path" in c) deep(c.path, ["list", "columns", i, "path"]);
  });
  if (list.sort !== undefined) deep(list.sort.by, ["list", "sort", "by"]);
  const names = new Set<string>();
  (list.filters ?? []).forEach((f, i) => {
    if (names.has(f.name))
      issue(
        ctx,
        "duplicate_list_filter",
        `the list of "${typeName}" has two filters named "${f.name}"`,
        ["list", "filters", i, "name"],
      );
    names.add(f.name);
    if ("field" in f && !fieldNames.has(f.field))
      issue(
        ctx,
        "unknown_list_filter_field",
        `the list of "${typeName}" filters by "${f.field}", which it has no field of`,
        ["list", "filters", i, "field"],
      );
    if ("kind" in f && !softDelete)
      issue(
        ctx,
        "trashed_filter_without_soft_delete",
        `the list of "${typeName}" filters the trashed, but the type is not softDelete`,
        ["list", "filters", i, "kind"],
      );
  });
};
