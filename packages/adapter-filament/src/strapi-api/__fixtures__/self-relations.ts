import type { Expression } from "@camis/expr";
import type { ContentType, Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";

const ownsMemo: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
};

const manyToMany = (
  name: string,
  target: string,
  inverse?: string,
): Extract<Field, { type: "relation" }> => ({
  type: "relation",
  name,
  relationKind: "manyToMany",
  target,
  ...(inverse === undefined ? {} : { inverse }),
});

const toOne = (name: string, relationKind: "manyToOne" | "oneToOne", inverse: string): Field => ({
  type: "relation",
  name,
  relationKind,
  target: "Section",
  inverse,
});

/**
 * Many-to-many relations whose two sides, or whose tables, would share a name (issue #170). A
 * source is linked to its own type with an inverse (`kin`) and without one (`peers`), and through
 * components of its own; a story keeps versions and locales, so publishing one copies its links; a
 * memo is read and written by its owner alone, so a link to another's is hidden and refused; a section
 * has a parent and the one it follows of its own type too, and a picture in the media library's
 * folders. `transfer/self-relations-export.tar.gz` is what Strapi itself exports of this model
 * (packages/cli/scripts/self-relations-archive.ts). CI's self-relations job overlays it (scripts/overlay.ts --bundle self-relations) on both API styles
 * and runs SelfRelationsTest and SelfRelationsApiTest.
 */
export const selfRelationsBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [{ type: "email", name: "email", required: true }],
      },
      {
        name: "Source",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("kin", "Source", "kinOf"),
          manyToMany("peers", "Source"),
          { type: "component", name: "card", component: "Card", repeatable: false },
          { type: "component", name: "cards", component: "Card", repeatable: true },
        ],
      },
      {
        name: "Story",
        kind: "collection",
        names: { plural: "Stories" },
        options: { draftPublish: true, localized: true },
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("sequels", "Story", "prequels"),
        ],
      },
      {
        name: "Memo",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
          manyToMany("cites", "Memo", "citedBy"),
        ],
      },
      {
        name: "Post",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("tags", "Tag", "posts"),
        ],
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [{ type: "string", name: "title", required: true }],
      },
      {
        name: "Section",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          toOne("parent", "manyToOne", "children"),
          toOne("follows", "oneToOne", "followedBy"),
          { type: "media", name: "picture", multiple: false },
        ],
      },
    ],
    components: [
      {
        name: "Card",
        fields: [{ type: "string", name: "label" }, manyToMany("related", "Source")],
      },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        ...["Source", "Story", "Post", "Tag", "Section"].map((contentType) => ({
          contentType,
          actions: ["create" as const, "read" as const, "update" as const, "delete" as const],
        })),
        { contentType: "Story", actions: ["publish"] },
        {
          contentType: "Memo",
          actions: ["create", "read", "update", "delete"],
          condition: ownsMemo,
          assign: { owner: "user.id" },
        },
      ],
    },
    {
      name: "Editor",
      admin: true,
      grants: ["Source", "Story", "Memo", "Post", "Tag", "Section"].map((contentType) => ({
        contentType,
        actions: ["create" as const, "read" as const, "update" as const, "delete" as const],
      })),
    },
  ],
};

const titled = (name: string, ...fields: Field[]): ContentType => ({
  name,
  kind: "collection",
  fields: [{ type: "string", name: "title", required: true }, ...fields],
});
const linked = (name: string, relationKind: "manyToOne" | "oneToOne", target: string): Field => ({
  type: "relation",
  name,
  relationKind,
  target,
});

/**
 * One project as its author changes it: a source's relation to its own type (`kin`), then another
 * before it with a relation to tags, the three in another order, the two others gone, and `kin`
 * under another name. Then two types before the source, which name each other, and a tag's
 * one-to-one relation; at last the tags alone, each table and column of the others gone.
 * scripts/self-relations-steps.sh builds each over the one before, on a database with rows.
 */
export const selfRelationsSteps = {
  first: [titled("Source", manyToMany("kin", "Source", "kinOf")), titled("Tag")],
  inserted: [
    titled(
      "Source",
      manyToMany("tags", "Tag", "sources"),
      manyToMany("echoes", "Source"),
      manyToMany("kin", "Source", "kinOf"),
    ),
    titled("Tag"),
  ],
  swapped: [
    titled(
      "Source",
      manyToMany("kin", "Source", "kinOf"),
      manyToMany("tags", "Tag", "sources"),
      manyToMany("echoes", "Source"),
    ),
    titled("Tag"),
  ],
  removed: [titled("Source", manyToMany("kin", "Source", "kinOf")), titled("Tag")],
  renamed: [titled("Source", manyToMany("relatives", "Source", "kinOf")), titled("Tag")],
  preceded: [
    titled("Album", linked("opener", "manyToOne", "Track")),
    titled("Track", linked("album", "manyToOne", "Album")),
    titled("Source", manyToMany("relatives", "Source", "kinOf"), manyToMany("tags", "Tag")),
    titled("Tag", linked("track", "oneToOne", "Track")),
  ],
  dropped: [titled("Tag")],
} satisfies Record<string, ContentType[]>;

export const selfRelationsStep = (step: keyof typeof selfRelationsSteps): IrBundle => ({
  document: { version: 1, components: [], contentTypes: selfRelationsSteps[step] },
  roles: [],
});
