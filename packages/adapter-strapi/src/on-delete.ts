import { readFileSync } from "node:fs";
import { stableJson, withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import type { CapabilityGap, ContentType, IrDocument } from "@camis/ir-schema";
import { strapiNames } from "@camis/strapi-schema";

export const ON_DELETE_GUARD_PATH = "src/on-delete/guard.ts";
export const ON_DELETE_RULES_PATH = "src/on-delete/rules.json";

const USER_UID = "plugin::users-permissions.user";

/** A relation into a type that restricts or cascades its delete, as the runtime reads it. */
interface Dependent {
  uid: string;
  field: string;
  onDelete: "restrict" | "cascade";
}

const uidOf = (ct: ContentType): string => (ct.builtin === "user" ? USER_UID : strapiNames(ct).uid);

interface RestrictingRelation {
  holder: ContentType;
  field: string;
  onDelete: "restrict" | "cascade";
  target: ContentType;
}

/** Each relation stating restrict or cascade, in the IR's order. */
const restrictingRelations = (doc: IrDocument): RestrictingRelation[] => {
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  return doc.contentTypes.flatMap((holder) =>
    holder.fields.flatMap((f): RestrictingRelation[] => {
      if (f.type !== "relation" || (f.onDelete !== "restrict" && f.onDelete !== "cascade"))
        return [];
      const target = byName.get(f.target);
      return target === undefined ? [] : [{ holder, field: f.name, onDelete: f.onDelete, target }];
    }),
  );
};

/** The type deleted's uid → the relations into it that restrict or cascade its delete. */
export const onDeleteRules = (doc: IrDocument): Record<string, Dependent[]> => {
  const rules: Record<string, Dependent[]> = {};
  for (const r of restrictingRelations(doc))
    (rules[uidOf(r.target)] ??= []).push({
      uid: uidOf(r.holder),
      field: r.field,
      onDelete: r.onDelete,
    });
  return rules;
};

/** Whether the project applies any restrict or cascade, and so carries the runtime. */
export const hasOnDeleteRules = (doc: IrDocument): boolean => restrictingRelations(doc).length > 0;

/** The users-permissions user's rules, which its extension applies around the user service. */
export const guardsUserRemoval = (doc: IrDocument): boolean =>
  restrictingRelations(doc).some((r) => r.target.builtin === "user");

export const onDeleteFiles = (doc: IrDocument): GeneratedFile[] =>
  hasOnDeleteRules(doc)
    ? [
        {
          path: ON_DELETE_GUARD_PATH,
          content: withMarker(
            readFileSync(new URL("./runtime/on-delete.ts", import.meta.url), "utf8"),
          ),
        },
        { path: ON_DELETE_RULES_PATH, content: stableJson(onDeleteRules(doc)) },
      ]
    : [];

const IMPORTS = `import { guardDeletes } from "./on-delete/guard";
import onDeleteRules from "./on-delete/rules.json";
`;

const REGISTER = /^ {2}(?:async )?register\(\) \{\},$/m;

const REGISTERED = `  register({ strapi }: { strapi: any }) {
    // A relation's restrict and cascade, applied to every delete through the document service.
    guardDeletes(strapi, onDeleteRules);
  },`;

/** src/index.ts registering the on-delete middleware; its register() must be the template's. */
export const withOnDeleteRegistration = (index: string): string => {
  const found = index.match(new RegExp(REGISTER.source, "gm")) ?? [];
  if (found.length !== 1)
    throw new Error(
      `src/index.ts: expected one empty register() to register the on-delete middleware in, found ${found.length}`,
    );
  // Apart from the template's own imports, if any, by a blank line otherwise.
  return `${IMPORTS}${index.startsWith("import ") ? "" : "\n"}${index.replace(REGISTER, REGISTERED)}`;
};

const gap = (feature: string, r: RestrictingRelation, message: string): CapabilityGap => ({
  feature,
  location: { contentType: r.holder.name, field: r.field },
  severity: "downgrade",
  message,
});

/**
 * What the project cannot hold a relation's restrict or cascade to: a delete past the document
 * service and the user service, a locale's delete with another left (cascade), and a version's
 * removal on unpublishing or discarding a draft.
 */
export const strapiOnDeleteGaps = (doc: IrDocument): CapabilityGap[] =>
  restrictingRelations(doc).flatMap((r) => [
    gap(
      "onDelete",
      r,
      `"${r.field}" states onDelete: ${r.onDelete}, which the project applies to every delete through Strapi's document service (its content API, Content Manager and account deletion) and users-permissions' user service; a delete that bypasses both, a query engine call such as strapi.db.query(uid).delete() or a data transfer import, only unlinks the entries that link to it`,
    ),
    ...(r.onDelete === "cascade" && r.target.options?.localized === true
      ? [
          gap(
            "onDeleteLocale",
            r,
            `"${r.field}" cascades from "${r.target.name}", which keeps an entry per locale: deleting one of its locales while another remains deletes no entry that links to it, and Strapi unlinks those linked to that locale's entry`,
          ),
        ]
      : []),
    ...(r.target.options?.draftPublish === true
      ? [
          gap(
            "onDeleteVersion",
            r,
            `"${r.target.name}" keeps a draft and a published version: unpublishing it or discarding its draft removes one version, not the entry, so "${r.field}" (onDelete: ${r.onDelete}) neither refuses it nor deletes an entry, and Strapi unlinks those linked to that version`,
          ),
        ]
      : []),
  ]);
