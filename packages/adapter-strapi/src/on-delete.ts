import { readFileSync } from "node:fs";
import { stableJson, withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import {
  fieldApiName,
  type CapabilityGap,
  type ContentType,
  type IrDocument,
} from "@camis/ir-schema";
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
  /** The attribute Strapi keeps it in, which the runtime queries by. */
  attribute: string;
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
      return target === undefined
        ? []
        : [{ holder, field: f.name, attribute: fieldApiName(f), onDelete: f.onDelete, target }];
    }),
  );
};

/** The type deleted's uid → the relations into it that restrict or cascade its delete. */
export const onDeleteRules = (doc: IrDocument): Record<string, Dependent[]> => {
  const rules: Record<string, Dependent[]> = {};
  for (const r of restrictingRelations(doc))
    (rules[uidOf(r.target)] ??= []).push({
      uid: uidOf(r.holder),
      field: r.attribute,
      onDelete: r.onDelete,
    });
  return rules;
};

/** Whether the project applies any restrict or cascade, and so carries the runtime. */
export const hasOnDeleteRules = (doc: IrDocument): boolean => restrictingRelations(doc).length > 0;

/** Whether a type the rules name keeps locales, so i18n's extension guards a locale's delete. */
export const guardsLocaleDeletion = (doc: IrDocument): boolean =>
  restrictingRelations(doc).some((r) => r.target.options?.localized === true);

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
      `"${r.field}" states onDelete: ${r.onDelete}, which the project applies to every delete through Strapi's document service (its content API, Content Manager and account deletion), users-permissions' user service and i18n's delete of a locale; a delete that bypasses them only unlinks the entries that link to it: a query engine call such as strapi.db.query(uid).delete(), a data transfer import (strapi import, strapi transfer), SQL, and Strapi's own removal, on the boot after a type stops keeping locales or drafts, of its entries in locales other than the default or of its drafts`,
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

/** DEPLOY.md's section on the deletes a relation's restrict and cascade cover, if any is stated. */
export const onDeleteDeploy = (doc: IrDocument): string | undefined =>
  hasOnDeleteRules(doc) ? ON_DELETE_DEPLOY : undefined;

const ON_DELETE_DEPLOY = `## A relation's onDelete

\`src/on-delete/rules.json\` lists, by the type deleted, each relation that restricts or cascades
its delete. The users-permissions extension (\`src/extensions/users-permissions/strapi-server.ts\`)
registers \`src/on-delete/guard.ts\` as a document service middleware, which every delete through
Strapi's document service passes: the content API, the Content Manager's single and bulk deletes,
account deletion and any code of the project's that calls \`strapi.documents(uid).delete()\`. It
also applies the rules into the user when its user service removes an account
(\`DELETE /api/users/me\`, \`DELETE /api/users/:id\`). Where a type the rules name keeps locales, the
i18n extension (\`src/extensions/i18n/strapi-server.ts\`) applies them to an administrator's delete
of a locale (Settings > Internationalization), which deletes every entry in it past the document
service: refused with 409 while a \`restrict\` links to an entry in it, and cascading where it is a
document's last locale, all in one transaction. An entry another request adds to the locale while
the rules are applied refuses the delete with 409 ("This entry changed while it was being deleted:
send the delete again."), nothing deleted, as i18n would delete it without them: the extension
counts what i18n's delete of each such type removes against the entries the rules were applied to,
through Strapi's database lifecycles, so code that disables them turns the check off. Strapi's own
data transfer does, for the whole process, while a remote transfer's websocket is open
(\`/admin/transfer/runner/push\` or \`/admin/transfer/runner/pull\`: a pull from this server as well as
a push to it). The project enables transfer tokens (\`TRANSFER_TOKEN_SALT\`), so whoever holds one
can make a locale's delete run without the check during a transfer; the content API and the
Content Manager cannot. Do not delete a locale while a transfer runs, and issue no transfer token
that is not needed. A protected copy of either extension need not keep
what it does: camis then registers it in \`src/api/camis-safeguards/index.ts\`.

Each relation applies in the order the IR declares it, as on the Filament target:

- \`restrict\` refuses the delete with 409 (\`HttpError\`, "This entry cannot be deleted while other
  entries link to it.") while any entry links to what it removes, and deletes nothing.
- \`cascade\` deletes each document that links to it first, every version and locale, through the
  document service, so its own rules apply, whatever the caller may do to it. All of it runs in
  the delete's transaction.
- A delete of one locale while another remains cascades nothing (Strapi unlinks what linked to
  it); unpublishing and discarding a draft remove a version, not the entry, and apply nothing. A
  delete whose filters leave part of an entry it cascaded from is refused with 400, as is one
  naming no \`documentId\`.
- On PostgreSQL and MySQL the delete locks the entries it removes first (\`SELECT ... FOR UPDATE\`):
  another request linking an entry to them waits, then fails its foreign key check; one that
  linked before is waited for and counted. On PostgreSQL the delete's own transaction runs at read
  committed, whatever the server's default, so what it reads after a lock it waited for is what
  was committed meanwhile. An entry the document gains while the delete waits (a publish's new
  version, another locale) starts the delete again; one it gains after is refused with 409 rather
  than left behind. Two deletes cascading into each other can deadlock: the one the
  database gives up starts again, or answers 409 ("This entry changed while it was being deleted:
  send the delete again.") once Strapi has begun removing its entries or inside a transaction the
  caller opened; send it again. On MySQL a link waiting longer than \`innodb_lock_wait_timeout\`
  fails with a lock wait timeout instead.

A delete that bypasses them, a query engine call such as \`strapi.db.query(uid).delete()\`, a
plugin doing so, a data transfer import (\`strapi import\`, \`strapi transfer\`) or SQL, only unlinks
the entries that link to the deleted one: delete or relink them first. So does Strapi itself on
the first boot after a type stops keeping locales, when it deletes the type's entries in every
locale but the default (its i18n migration), and on the first boot after a type stops keeping
drafts, when it deletes the type's drafts through the query builder, an entry never published
whole (its draft and publish migration, \`disableDraftAndPublish\`): delete or relink what links to
those entries first.
`;
