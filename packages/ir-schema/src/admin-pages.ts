import { z } from "zod";
import { field } from "./fields";
import { fieldName, typeName } from "./identifiers";
import { ACTION_COLORS, actionChoices, actionLimit, refineActionInputs } from "./admin-actions";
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
    /** Widgets about the entry (each `record: true`), above its values. */
    widgets: z.array(typeName).optional(),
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
    choices: actionChoices.optional(),
    limit: actionLimit.optional(),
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

/**
 * Numbers (stats), rows (table) or series (chart) a Ring 2 hook gives, on the dashboard or a page;
 * or, with `record`, about one entry on its detail view, its hook given that entry.
 */
export const adminWidget = z
  .object({
    name: typeName,
    kind: z.enum(["stats", "table", "chart"]),
    record: z.boolean().optional(),
    /** A chart's kind. */
    chart: z.enum(["line", "bar"]).optional(),
    /** A chart's choices (a range, a metric): the one picked is passed to its hook. */
    filters: z
      .array(z.object({ value: z.string().min(1), label: z.string().min(1) }).strict())
      .min(1)
      .optional(),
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
  const declared = new Map((doc.widgets ?? []).map((w) => [w.name, w]));
  doc.contentTypes.forEach((ct, i) =>
    (ct.detail?.widgets ?? []).forEach((name, j) => {
      const w = declared.get(name);
      const path = ["contentTypes", i, "detail", "widgets", j];
      if (w === undefined)
        issue(
          ctx,
          "unknown_detail_widget",
          `the detail view of "${ct.name}" shows widget "${name}", which is not declared`,
          path,
        );
      else if (w.record !== true)
        issue(
          ctx,
          "detail_widget_not_record",
          `the detail view of "${ct.name}" shows widget "${name}", which is not about an entry (record: true)`,
          path,
        );
    }),
  );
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
    if (w.record === true && w.dashboard === true)
      issue(
        ctx,
        "record_widget_placement",
        `widget "${w.name}" is about an entry, so it shows on a detail view, not the dashboard`,
        ["widgets", i, "dashboard"],
      );
    if (w.kind === "chart" && w.chart === undefined)
      issue(ctx, "chart_widget_type", `chart widget "${w.name}" names no chart (line or bar)`, [
        "widgets",
        i,
        "chart",
      ]);
    if (w.kind === "chart" && w.record === true)
      issue(
        ctx,
        "record_chart_widget",
        `chart widget "${w.name}" cannot be about an entry: charts show on pages and the dashboard`,
        ["widgets", i, "record"],
      );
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
      else if (declared.get(w)?.record === true)
        issue(
          ctx,
          "record_widget_placement",
          `page "${p.name}" shows widget "${w}", which is about an entry and shows on a detail view`,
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
      refineActionInputs(a, ["pages", i, "actions", j], ctx);
    });
  });
};
