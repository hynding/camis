import { describe, expect, it } from "vitest";
import type { CapabilityGap, ContentType, Field, IrDocument } from "@camis/ir-schema";
import type { Role } from "@camis/permissions";
import { projectApiEnforcement } from "./api-enforcement";

// What a custom API token may do on a route camis serves (issue #115). Strapi holds the token to
// its own scopes, and it stands for no role and no user: an action a role holds under a condition
// is refused to it, as is a type that reaches entries no rule narrows, and the report says so.

const user: ContentType = {
  name: "User",
  kind: "collection",
  builtin: "user",
  fields: [{ type: "string", name: "username" }],
};
const type = (name: string, ...fields: Field[]): ContentType => ({
  name,
  kind: "collection",
  fields: [{ type: "string", name: "title" }, ...fields],
});
const toOne = (name: string, target: string, inverse?: string): Field => ({
  type: "relation",
  name,
  relationKind: "manyToOne",
  target,
  ...(inverse === undefined ? {} : { inverse }),
});
const mine = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
} as const;
const doc = (...contentTypes: ContentType[]): IrDocument => ({
  version: 1,
  contentTypes: [user, ...contentTypes],
  components: [],
});
const project = (document: IrDocument, roles: Role[]) => {
  const { types, gaps } = projectApiEnforcement(document, roles);
  return {
    tokens: Object.fromEntries(types.map((t) => [t.contentType, t.tokens])),
    gaps: gaps.filter((g) => g.feature === "apiCustomToken"),
  };
};
const about = (gaps: CapabilityGap[], name?: string) =>
  gaps.filter((g) => g.location.contentType === name).map((g) => g.message);
const ALL = ["read", "create", "update", "delete"];
const CRUD = ["create", "read", "update", "delete"] as const;

describe("a type no condition touches and nothing polymorphic is reached from", () => {
  it("is open to a custom token, as Strapi's own route is", () => {
    const { tokens, gaps } = project(doc(type("Topic", toOne("parent", "Topic"))), [
      { name: "authenticated", grants: [{ contentType: "Topic", actions: [...CRUD] }] },
    ]);
    expect(tokens).toEqual({ Topic: ALL });
    expect(about(gaps, "Topic")).toEqual([]);
  });
  it("leaves the field a grant assigns empty for any token, which the report says", () => {
    const { tokens, gaps } = project(doc(type("Album", toOne("owner", "User"))), [
      {
        name: "member",
        grants: [{ contentType: "Album", actions: [...CRUD], assign: { owner: "user.id" } }],
      },
    ]);
    expect(tokens).toEqual({ Album: ALL });
    expect(about(gaps, "Album")).toEqual([
      '"owner" of "Album" is assigned from the session user, and an API token has none: what a token sends there is ignored, and an entry it creates names no one',
    ]);
  });
});

describe("a type a role holds under a condition", () => {
  const notes = doc(type("Note", toOne("owner", "User")), type("Tag", toOne("note", "Note")));
  it("refuses a custom token all but creating where it is read under one", () => {
    const { tokens, gaps } = project(notes, [
      {
        name: "member",
        grants: [{ contentType: "Note", actions: ["read"], condition: mine }],
      },
    ]);
    expect(tokens.Note).toEqual(["create"]);
    expect(about(gaps, "Note")).toEqual([
      'a custom API token is refused (403) read, update and delete of "Note": role "member" holds it under a condition, and a token is no role or user to hold it to',
      'a full-access or read-only API token is held to no condition on "Note": it reads every entry, and a full-access one writes them',
    ]);
  });
  it("refuses only the actions the condition is on where reading is free", () => {
    const { tokens } = project(notes, [
      {
        name: "member",
        grants: [
          { contentType: "Note", actions: ["read", "create"] },
          { contentType: "Note", actions: ["update"], condition: mine },
        ],
      },
    ]);
    expect(tokens.Note).toEqual(["read", "create", "delete"]);
    // Tag reaches Note, which is read freely: nothing is hidden.
    expect(tokens.Tag).toBeUndefined();
  });
  it("counts no admin role's condition, which the content API does not apply", () => {
    const { tokens } = project(notes, [
      {
        name: "boss",
        admin: true,
        grants: [{ contentType: "Note", actions: ["read"], condition: mine }],
      },
      {
        name: "member",
        grants: [{ contentType: "Note", actions: ["create"], assign: { owner: "user.id" } }],
      },
    ]);
    expect(tokens.Note).toEqual(ALL);
  });
  it("hides it from a custom token on a type that reaches it, which the report says", () => {
    const { tokens, gaps } = project(notes, [
      {
        name: "member",
        grants: [
          { contentType: "Note", actions: ["read"], condition: mine },
          { contentType: "Tag", actions: ["read"] },
        ],
      },
    ]);
    expect(tokens.Tag).toEqual(ALL);
    expect(about(gaps, "Tag")).toEqual([
      'a custom API token gets no "Note" through "Tag", whatever its scopes: a role reads it under a condition, so a populate or a filter finds none, a sort through it is refused (400) and so is a write that links one (403)',
    ]);
  });
  it("names the user's own routes, which users-permissions serves", () => {
    const { gaps } = project(doc(type("Note", toOne("owner", "User", "notes"))), [
      {
        name: "member",
        grants: [{ contentType: "Note", actions: ["read"], condition: mine }],
      },
    ]);
    expect(about(gaps, "User")).toEqual([
      'users-permissions serves GET /api/users, not camis: a custom API token holding its find and that of "Note" reads there every entry a user links to, under no condition',
    ]);
  });
});

describe("a type that reaches entries of any type", () => {
  it("refuses a custom token everything: through media, at any distance", () => {
    const { tokens, gaps } = project(
      doc(type("Photo", { type: "media", name: "file" }), type("Page", toOne("photo", "Photo"))),
      [{ name: "member", grants: [{ contentType: "Page", actions: ["read"] }] }],
    );
    expect(tokens).toEqual({ Photo: [], Page: [] });
    for (const name of ["Photo", "Page"])
      expect(about(gaps, name)).toEqual([
        `a custom API token is refused (403) every action on "${name}": it reaches a polymorphic relation or a file's related entries, which may be of any type and no rule narrows; give the client a role, or a full-access or read-only token`,
      ]);
  });
  it("refuses it through a user's inverse too", () => {
    const { tokens } = project(
      doc(
        type("Photo", { type: "media", name: "file" }, toOne("by", "User", "photos")),
        type("Post", toOne("author", "User")),
      ),
      [{ name: "member", grants: [{ contentType: "Post", actions: ["read"] }] }],
    );
    expect(tokens.Post).toEqual([]);
  });
});

describe("a single type", () => {
  const home = (...fields: Field[]): ContentType => ({
    ...type("Home", ...fields),
    kind: "single",
  });
  it("is open to a custom token where nothing it reaches is under a condition", () => {
    const { tokens, gaps } = project(doc(type("Topic"), home(toOne("topic", "Topic"))), [
      { name: "editor", grants: [{ contentType: "Home", actions: ["read", "update"] }] },
    ]);
    expect(tokens.Home).toEqual(["read", "update", "delete"]);
    expect(about(gaps, "Home")).toEqual([]);
  });
  it("is not updated by one where a relation moves entries at its other end", () => {
    const { tokens, gaps } = project(doc(type("Topic", toOne("home", "Home", "topics")), home()), [
      { name: "editor", grants: [{ contentType: "Home", actions: ["read", "update"] }] },
    ]);
    expect(tokens.Home).toEqual(["read", "delete"]);
    expect(about(gaps, "Home")).toEqual([
      'a custom API token is refused (403) update of single type "Home": "topics" changes entries at its other end, which Strapi\'s own controller writes unchecked',
    ]);
  });
  // Strapi's own single type controller answers, unnarrowed: camis only checks its request.
  it("is refused to it where it reaches a type a role reads under one", () => {
    const { tokens, gaps } = project(
      doc(type("Note", toOne("owner", "User")), home(toOne("note", "Note"))),
      [{ name: "member", grants: [{ contentType: "Note", actions: ["read"], condition: mine }] }],
    );
    expect(tokens.Home).toEqual([]);
    expect(about(gaps, "Home")).toEqual([
      'a custom API token is refused (403) every action on single type "Home": it reaches "Note", which a role reads under a condition, and Strapi\'s own controller serves it unnarrowed',
    ]);
  });
});

describe("what a custom token's writes may not move", () => {
  it("names an inverse refused to a role, which it is refused as well", () => {
    const { tokens, gaps } = project(
      doc(type("Shelf"), type("Book", toOne("shelf", "Shelf", "books"))),
      [
        {
          name: "keeper",
          grants: [
            { contentType: "Shelf", actions: ["read", "update"] },
            { contentType: "Book", actions: ["read"] },
          ],
        },
      ],
    );
    expect(tokens.Shelf).toEqual(ALL);
    expect(about(gaps, "Shelf")).toEqual([
      'a custom API token may not write "books" of "Shelf" (403), as a role may not: it moves entries of "Book"; write their own side of the relation instead',
    ]);
  });
});

describe("the upload API", () => {
  it("is refused to a custom token wherever the rules restrict anyone, which the report says", () => {
    const { gaps } = project(doc(type("Topic")), [
      { name: "member", grants: [{ contentType: "Topic", actions: ["read"] }] },
    ]);
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        {},
        "the upload API refuses a custom API token (403): a file's related entries may be of any type, and no rule says which files a token may change; use a full-access or read-only token",
      ],
    ]);
  });
  it("is Strapi's own, with every other route, where they restrict no one", () => {
    expect(
      project(doc(type("Topic")), [
        { name: "boss", admin: true, grants: [{ contentType: "Topic", actions: ["read"] }] },
      ]),
    ).toEqual({ tokens: {}, gaps: [] });
  });
});
