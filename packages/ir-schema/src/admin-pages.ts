import { z } from "zod";
import { field } from "./fields";
import { fieldName, typeName } from "./identifiers";
import { ACTION_COLORS } from "./admin-actions";
import { listColumn } from "./admin-lists";

const detailField = z
  .object({
    path: z
      .string()
      .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)?$/, "must be field or relation.field"),
    label: z.string().min(1).optional(),
    format: z.enum(["badge", "dateTime", "since"]).optional(),
  })
  .strict();

/** A relation's entries listed under an entry's detail view, with the related type's actions. */
const detailRelation = z
  .object({
    relation: fieldName,
    target: typeName,
    label: z.string().min(1).optional(),
    columns: z.array(listColumn).min(1),
  })
  .strict();

/** A read-only view of one entry: its values, then lists of its relations' entries. */
export const adminDetail = z
  .object({
    fields: z.array(detailField).optional(),
    relations: z.array(detailRelation).optional(),
  })
  .strict();
export type AdminDetail = z.infer<typeof adminDetail>;

/** A button on a page, on no entry: its handler is hand-written (Ring 2). */
export const pageAction = z
  .object({
    name: fieldName,
    label: z.string().min(1).optional(),
    handler: typeName,
    confirm: z.string().min(1).optional(),
    input: z.array(field).min(1).optional(),
    color: z.enum(ACTION_COLORS).optional(),
  })
  .strict();
export type PageAction = z.infer<typeof pageAction>;

const pollSeconds = z.number().int().min(5).max(3600);

/**
 * A page of the admin beside its lists: hand-written data (a Ring 2 hook) shown by a hand-written
 * view, optionally polled, with widgets above it and buttons of its own.
 */
export const adminPage = z
  .object({
    name: typeName,
    title: z.string().min(1).optional(),
    icon: z.string().min(1).optional(),
    poll: pollSeconds.optional(),
    widgets: z.array(typeName).optional(),
    actions: z.array(pageAction).optional(),
  })
  .strict();
export type AdminPage = z.infer<typeof adminPage>;

/** Numbers (stats) or rows (table) a Ring 2 hook gives, on the dashboard or a page. */
export const adminWidget = z
  .object({
    name: typeName,
    kind: z.enum(["stats", "table"]),
    title: z.string().min(1).optional(),
    poll: pollSeconds.optional(),
    /** A table's columns: each row's key and its heading. */
    columns: z
      .array(z.object({ key: z.string().min(1), label: z.string().min(1) }).strict())
      .min(1)
      .optional(),
    /** Shown on the dashboard (a widget a page names is shown there alone). */
    dashboard: z.boolean().optional(),
  })
  .strict();
export type AdminWidget = z.infer<typeof adminWidget>;

const issue = (ctx: z.RefinementCtx, irCode: string, message: string, path: (string | number)[]) =>
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, params: { irCode }, path });

export const refineAdminPages = (
  doc: {
    contentTypes: { name: string; detail?: AdminDetail | undefined }[];
    pages?: AdminPage[] | undefined;
    widgets?: AdminWidget[] | undefined;
  },
  ctx: z.RefinementCtx,
  handlers: Set<string>,
): void => {
  const types = new Set(doc.contentTypes.map((ct) => ct.name));
  doc.contentTypes.forEach((ct, i) =>
    (ct.detail?.relations ?? []).forEach((r, j) => {
      if (!types.has(r.target))
        issue(
          ctx,
          "unknown_detail_target",
          `the detail view of "${ct.name}" lists "${r.target}", which is no content type`,
          ["contentTypes", i, "detail", "relations", j, "target"],
        );
    }),
  );
  const widgets = new Set<string>();
  (doc.widgets ?? []).forEach((w, i) => {
    if (widgets.has(w.name))
      issue(ctx, "duplicate_widget", `two widgets are named "${w.name}"`, ["widgets", i, "name"]);
    widgets.add(w.name);
    if (w.kind === "table" && w.columns === undefined)
      issue(ctx, "table_widget_columns", `table widget "${w.name}" names no columns`, [
        "widgets",
        i,
        "columns",
      ]);
  });
  const pages = new Set<string>();
  (doc.pages ?? []).forEach((p, i) => {
    if (pages.has(p.name))
      issue(ctx, "duplicate_page", `two pages are named "${p.name}"`, ["pages", i, "name"]);
    pages.add(p.name);
    (p.widgets ?? []).forEach((w, j) => {
      if (!widgets.has(w))
        issue(
          ctx,
          "unknown_page_widget",
          `page "${p.name}" shows widget "${w}", which is not declared`,
          ["pages", i, "widgets", j],
        );
    });
    (p.actions ?? []).forEach((a, j) => {
      if (handlers.has(a.handler))
        issue(
          ctx,
          "duplicate_action_handler",
          `page action "${a.name}" names handler "${a.handler}", which another action also names`,
          ["pages", i, "actions", j, "handler"],
        );
      handlers.add(a.handler);
    });
  });
};
