import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { validateInvariants } from "./invariants";

const docWith = (articleFields: unknown[]): IrDocument =>
  ({
    version: 1,
    contentTypes: [{ name: "Article", kind: "collection", fields: articleFields }],
    components: [],
  }) as IrDocument;

const codes = (doc: IrDocument) => validateInvariants(doc).map((e) => e.code);

describe("the builtin file type", () => {
  const withFile = (file: object, extra: object[] = []): IrDocument =>
    ({
      version: 1,
      contentTypes: [
        { name: "File", kind: "collection", builtin: "file", fields: [], ...file },
        ...extra,
      ],
      components: [],
    }) as IrDocument;

  it("accepts one with no fields", () => {
    expect(codes(withFile({}))).toEqual([]);
  });

  // Its fields are the media library's own (name, url, formats, …), fixed by every target.
  it("declares no fields of its own", () => {
    const errors = validateInvariants(withFile({ fields: [{ type: "string", name: "label" }] }));
    expect(errors).toEqual([
      expect.objectContaining({ code: "builtin_file_fields", location: { contentType: "File" } }),
    ]);
  });

  it("is declared once", () => {
    const second = { name: "Asset", kind: "collection", builtin: "file", fields: [] };
    expect(codes(withFile({}, [second]))).toEqual(["duplicate_builtin_file"]);
  });

  // A file is linked through a media field, which says how many and of which kinds.
  it("is not a relation target", () => {
    const post = {
      name: "Post",
      kind: "collection",
      fields: [{ type: "relation", name: "image", relationKind: "manyToOne", target: "File" }],
    };
    expect(validateInvariants(withFile({}, [post]))).toEqual([
      expect.objectContaining({
        code: "relation_to_builtin_file",
        location: { contentType: "Post", field: "image" },
      }),
    ]);
  });
});

describe("reference invariants", () => {
  it("flags an unknown relation target (C1)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            { type: "relation", name: "author", relationKind: "manyToOne", target: "Ghost" },
          ],
        },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("unknown_relation_target");
  });

  it("allows a self relation", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Category",
          kind: "collection",
          fields: [
            { type: "relation", name: "parent", relationKind: "manyToOne", target: "Category" },
          ],
        },
      ],
      components: [],
    };
    expect(codes(doc)).not.toContain("unknown_relation_target");
  });

  it("flags an unknown component reference (C2)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Page",
          kind: "collection",
          fields: [{ type: "component", name: "seo", component: "Ghost", repeatable: false }],
        },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("unknown_component_ref");
  });

  it("flags an unknown component in a dynamic zone (C2)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Page",
          kind: "collection",
          fields: [{ type: "dynamicZone", name: "blocks", components: ["Ghost"] }],
        },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("unknown_component_ref");
  });
});

// Each target names a path, a table, a class or a file by the plural once its words are parted by
// hyphens or underscores, so two types whose plurals only differ in how they are written would
// overwrite each other's files, and Strapi does not start (#160).
describe("two types with one plural", () => {
  const withTypes = (
    ...types: [name: string, plural?: string | undefined, more?: object][]
  ): IrDocument => ({
    version: 1,
    contentTypes: types.map(([name, plural, more]) => ({
      name,
      kind: "collection",
      ...(plural === undefined ? {} : { names: { plural } }),
      fields: [],
      ...more,
    })),
    components: [],
  });
  const collisions = (doc: IrDocument) =>
    validateInvariants(doc).filter((e) => e.code === "duplicate_plural_name");

  it.each([
    // Strapi parts a digit from a letter as it compares them, and a class name does not.
    [
      ["Point", "point-2s"],
      ["Dot", "point2s"],
    ],
    [
      ["Point", "level1-points"],
      ["Dot", "level1points"],
    ],
    [
      ["Point", "level-1-2s"],
      ["Dot", "level-12s"],
    ],
    [
      ["Point", "Data points"],
      ["Dot", "data_points"],
    ],
    [
      ["Point", "DataPoints"],
      ["Dot", "data points"],
    ],
    [
      ["Snack", "café items"],
      ["Meal", "cafe items"],
    ],
    [["DataPoint"], ["Dot", "data points"]],
    [["Dot", "data-points"], ["DataPoint"]],
    [["Data_Point"], ["DataPoint"]],
    [
      ["Point", "points"],
      ["Score", "Points", { kind: "single" }],
    ],
    [
      ["Account", "users"],
      ["User", undefined, { builtin: "user" }],
    ],
  ] as [name: string, plural?: string | undefined, more?: object][][])(
    "is refused: %j and %j",
    (a, b) => {
      const errors = collisions(withTypes(a!, b!));
      expect(errors.map((e) => e.location)).toEqual([{ contentType: b![0] }]);
      expect(errors[0]!.message).toContain(`"${a![0]}"`);
    },
  );

  it("says what each is written as and the one they become", () => {
    expect(collisions(withTypes(["Point", "Data points"], ["DataPoint"]))[0]!.message).toBe(
      'the plural "DataPoints" of content type "DataPoint" becomes "data-points", as "Data points" of "Point" does; both would name one API path and one table, so state another in names.plural',
    );
  });

  it("lets apart what stays apart, and the media library's own type", () => {
    expect(
      collisions(
        withTypes(
          ["Point"],
          ["DataPoint"],
          ["Datapoint"],
          ["Document", "files"],
          ["File", undefined, { builtin: "file" }],
        ),
      ),
    ).toEqual([]);
  });

  // Strapi compares every type's singular and plural names with every other's.
  it("refuses a plural another type is named by, whichever comes first", () => {
    const named: [string, string] = ["DataPoint", "samples"];
    const stated: [string, string] = ["Dot", "data point"];
    for (const doc of [withTypes(named, stated), withTypes(stated, named)]) {
      const errors = collisions(doc);
      expect(errors.map((e) => e.location)).toEqual([{ contentType: "Dot" }]);
      expect(errors[0]!.message).toBe(
        'the plural "data point" of content type "Dot" becomes "data-point", which "DataPoint" is named by; Strapi does not start on two such names, so state another in names.plural',
      );
    }
  });

  it("takes a type's own name as its plural, and a builtin type's as another's", () => {
    expect(
      collisions(
        withTypes(["News", "news"], ["Account", "user"], ["User", undefined, { builtin: "user" }]),
      ),
    ).toEqual([]);
  });

  it("leaves one name used twice to its own error", () => {
    expect(collisions(withTypes(["Point"], ["Point"]))).toEqual([]);
  });
});

describe("uniqueness, acyclic, inverse collision", () => {
  it("flags duplicate content type names (C3)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        { name: "Article", kind: "collection", fields: [] },
        { name: "Article", kind: "single", fields: [] },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("duplicate_content_type_name");
  });

  it("flags duplicate component names (C3)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [],
      components: [
        { name: "Seo", fields: [{ type: "string", name: "metaTitle" }] },
        { name: "Seo", fields: [{ type: "string", name: "metaDescription" }] },
      ],
    };
    expect(codes(doc)).toContain("duplicate_component_name");
  });

  it("flags a cyclic component reference (C4)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [],
      components: [
        {
          name: "A",
          fields: [{ type: "component", name: "b", component: "B", repeatable: false }],
        },
        {
          name: "B",
          fields: [{ type: "component", name: "a", component: "A", repeatable: false }],
        },
      ],
    };
    expect(codes(doc)).toContain("cyclic_component_reference");
  });

  it("flags an inverse field that collides on the target (C5)", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            {
              type: "relation",
              name: "author",
              relationKind: "manyToOne",
              target: "User",
              inverse: "name",
            },
          ],
        },
        { name: "User", kind: "collection", fields: [{ type: "string", name: "name" }] },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("inverse_field_collision");
  });

  it("flags an inverse whose API name collides with a target field's API key", () => {
    const doc: IrDocument = {
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            {
              type: "relation",
              name: "author",
              relationKind: "manyToOne",
              target: "User",
              inverse: "articles",
              inverseNames: { api: "full_name" },
            },
          ],
        },
        {
          name: "User",
          kind: "collection",
          fields: [{ type: "string", name: "fullName", names: { api: "full_name" } }],
        },
      ],
      components: [],
    };
    expect(codes(doc)).toContain("inverse_field_collision");
  });
});

describe("ai invariants", () => {
  it("accepts an ai field whose placeholders name existing scalar fields", () => {
    const errors = validateInvariants(
      docWith([
        { type: "text", name: "body" },
        { type: "text", name: "summary", ai: { prompt: "Sum {{body}}", trigger: "onCreate" } },
      ]),
    );
    expect(errors.filter((e) => e.code === "unknown_ai_source")).toHaveLength(0);
  });
  it("rejects an unknown placeholder", () => {
    const errors = validateInvariants(
      docWith([
        { type: "text", name: "summary", ai: { prompt: "Sum {{missing}}", trigger: "onCreate" } },
      ]),
    );
    expect(
      errors.some((e) => e.code === "unknown_ai_source" && e.location.field === "summary"),
    ).toBe(true);
  });
  it("rejects a placeholder naming a relation/the field itself", () => {
    const errors = validateInvariants(
      docWith([
        { type: "relation", name: "author", relationKind: "manyToOne", target: "Article" },
        {
          type: "text",
          name: "summary",
          ai: { prompt: "{{author}} {{summary}}", trigger: "onCreate" },
        },
      ]),
    );
    expect(errors.filter((e) => e.code === "unknown_ai_source")).toHaveLength(2);
  });
  it("rejects ai + computed on the same field", () => {
    const errors = validateInvariants(
      docWith([
        {
          type: "text",
          name: "summary",
          ai: { prompt: "x", trigger: "onCreate" },
          computed: { kind: "lit", value: "y" },
        },
      ]),
    );
    expect(
      errors.some((e) => e.code === "ai_computed_conflict" && e.location.field === "summary"),
    ).toBe(true);
  });
});

describe("upsertBy invariants", () => {
  const doc = (options: object, fields: object[]) => ({
    version: 1 as const,
    contentTypes: [{ name: "Note", kind: "collection" as const, options, fields }],
    components: [],
  });

  it("accepts upsertBy on a unique scalar field", () => {
    const errors = validateInvariants(
      doc({ upsertBy: "recordId" }, [
        { type: "string", name: "recordId", required: true, unique: true },
      ]) as never,
    );
    expect(errors).toEqual([]);
  });

  it("rejects upsertBy naming an absent field", () => {
    const errors = validateInvariants(
      doc({ upsertBy: "missing" }, [{ type: "string", name: "recordId" }]) as never,
    );
    expect(errors.map((e) => e.code)).toEqual(["unknown_upsert_field"]);
  });

  it("rejects upsertBy naming a non-unique field", () => {
    const errors = validateInvariants(
      doc({ upsertBy: "recordId" }, [{ type: "string", name: "recordId" }]) as never,
    );
    expect(errors.map((e) => e.code)).toEqual(["non_unique_upsert_field"]);
  });

  it("rejects upsertBy naming a relation field", () => {
    const errors = validateInvariants(
      doc({ upsertBy: "owner" }, [
        { type: "string", name: "recordId" },
        { type: "relation", name: "owner", relationKind: "manyToOne", target: "Note" },
      ]) as never,
    );
    expect(errors.map((e) => e.code)).toEqual(["non_unique_upsert_field"]);
  });
});

describe("polymorphic relations", () => {
  const withNote = (inverse: object): IrDocument =>
    ({
      version: 1,
      contentTypes: [
        {
          name: "Note",
          kind: "collection",
          fields: [
            { type: "polymorphicRelation", name: "subjects", many: true },
            { type: "string", name: "title" },
          ],
        },
        {
          name: "Book",
          kind: "collection",
          fields: [{ type: "polymorphicInverse", name: "notes", many: true, ...inverse }],
        },
      ],
      components: [],
    }) as IrDocument;

  it("accepts an inverse whose target's field is a polymorphic relation", () => {
    expect(codes(withNote({ target: "Note", via: "subjects" }))).toEqual([]);
  });

  it("flags an inverse whose target does not exist", () => {
    expect(codes(withNote({ target: "Ghost", via: "subjects" }))).toEqual([
      "unknown_relation_target",
    ]);
  });

  it("flags an inverse whose field is not a polymorphic relation of the target", () => {
    const errors = validateInvariants(withNote({ target: "Note", via: "title" }));
    expect(errors).toEqual([
      expect.objectContaining({
        code: "invalid_polymorphic_inverse",
        message: `polymorphic inverse "notes" reads "Note.title", which is not a polymorphic relation`,
        location: { contentType: "Book", field: "notes" },
      }),
    ]);
  });
});

// A field the server issues (an API key) and no client sets: a content type's own scalar field.
describe("writable invariants", () => {
  const doc = (fields: object[], components: object[] = []) => ({
    version: 1 as const,
    contentTypes: [{ name: "Client", kind: "collection" as const, fields }],
    components,
  });
  const located = (d: ReturnType<typeof doc>) =>
    validateInvariants(d as never).map((e) => [e.code, e.location.field]);

  it("accepts writable: false on a content type's own scalar field", () => {
    expect(located(doc([{ type: "string", name: "apiKey", writable: false }]))).toEqual([]);
  });

  it("refuses it on a relation, media, component or dynamic zone field, and inside a component", () => {
    expect(
      located(
        doc(
          [
            { type: "media", name: "logo", writable: false },
            { type: "component", name: "seo", component: "Seo", writable: false },
            { type: "component", name: "meta", component: "Seo" },
          ],
          [{ name: "Seo", fields: [{ type: "string", name: "token", writable: false }] }],
        ),
      ),
    ).toEqual([
      ["unwritable_field", "logo"],
      ["unwritable_field", "seo"],
      ["unwritable_field", "token"],
    ]);
  });

  it('holds writable: "create" to the same fields: a content type\'s own scalar, no upsert key', () => {
    expect(located(doc([{ type: "string", name: "serial", writable: "create" }]))).toEqual([]);
    expect(
      located(
        doc(
          [{ type: "media", name: "logo", writable: "create" }],
          [{ name: "Seo", fields: [{ type: "string", name: "token", writable: "create" }] }],
        ),
      ),
    ).toEqual([
      ["unwritable_field", "logo"],
      ["unwritable_field", "token"],
    ]);
    expect(
      validateInvariants({
        version: 1,
        contentTypes: [
          {
            name: "Client",
            kind: "collection",
            options: { upsertBy: "serial" },
            fields: [{ type: "string", name: "serial", unique: true, writable: "create" }],
          },
        ],
        components: [],
      } as never).map((e) => e.message),
    ).toEqual([
      'field "serial" keys the upsert, which sends it on every update, so it cannot be writable: "create"',
    ]);
  });

  it("refuses it on the field an upsert is keyed by, which the client sends", () => {
    expect(
      validateInvariants({
        version: 1,
        contentTypes: [
          {
            name: "Client",
            kind: "collection",
            options: { upsertBy: "apiKey" },
            fields: [{ type: "string", name: "apiKey", unique: true, writable: false }],
          },
        ],
        components: [],
      } as never).map((e) => e.code),
    ).toContain("unwritable_field");
  });
});

// #100: what deleting a linked entry does to the entries whose relation holds it.
describe("onDelete invariants", () => {
  const doc = (relation: object, components: object[] = []) =>
    validateInvariants({
      version: 1,
      contentTypes: [
        { name: "Property", kind: "collection", fields: [{ type: "string", name: "name" }] },
        {
          name: "Event",
          kind: "collection",
          fields: [{ type: "relation", name: "property", target: "Property", ...relation }],
        },
      ],
      components,
    } as never).map((e) => [e.code, e.location.field, e.message]);

  it("takes restrict, cascade and setNull on a content type's own manyToOne or oneToOne", () => {
    for (const onDelete of ["restrict", "cascade", "setNull"])
      for (const relationKind of ["manyToOne", "oneToOne"])
        expect(doc({ relationKind, onDelete })).toEqual([]);
  });

  it("refuses it on a relation whose entry does not hold the link, and setNull on a required one", () => {
    expect(doc({ relationKind: "oneToMany", onDelete: "cascade" })).toEqual([
      [
        "invalid_on_delete",
        "property",
        'relation "property" is oneToMany: only a manyToOne or oneToOne relation, whose entry holds the link, states onDelete',
      ],
    ]);
    expect(doc({ relationKind: "manyToOne", required: true, onDelete: "setNull" })).toEqual([
      [
        "invalid_on_delete",
        "property",
        'relation "property" is required, so deleting its entry cannot leave it empty (onDelete: setNull)',
      ],
    ]);
  });

  it("refuses it in a component", () => {
    expect(
      validateInvariants({
        version: 1,
        contentTypes: [{ name: "Property", kind: "collection", fields: [] }],
        components: [
          {
            name: "Stay",
            fields: [
              {
                type: "relation",
                name: "property",
                relationKind: "manyToOne",
                target: "Property",
                onDelete: "cascade",
              },
            ],
          },
        ],
      } as never).map((e) => [e.code, e.location.component]),
    ).toEqual([["invalid_on_delete", "Stay"]]);
  });
});

// A link that still reads its entry once the entry is soft-deleted: an answer keeps its question.
describe("includeDeleted invariants", () => {
  const doc = (relation: object, softDelete = true) =>
    validateInvariants({
      version: 1,
      contentTypes: [
        {
          name: "Question",
          kind: "collection",
          fields: [{ type: "string", name: "prompt" }],
          options: { softDelete },
        },
        {
          name: "Answer",
          kind: "collection",
          fields: [{ type: "relation", name: "question", target: "Question", ...relation }],
        },
      ],
      components: [],
    } as never).map((e) => [e.code, e.location.field, e.message]);

  it("takes a manyToOne or oneToOne relation to a soft-deleting type", () => {
    for (const relationKind of ["manyToOne", "oneToOne"])
      expect(doc({ relationKind, includeDeleted: true })).toEqual([]);
  });

  it("refuses it where the target deletes rows, or the entry does not hold the link", () => {
    expect(doc({ relationKind: "manyToOne", includeDeleted: true }, false)).toEqual([
      [
        "invalid_include_deleted",
        "question",
        'relation "question" reads deleted "Question" entries (includeDeleted), but "Question" removes a deleted entry: give it softDelete',
      ],
    ]);
    expect(doc({ relationKind: "oneToMany", includeDeleted: true })).toEqual([
      [
        "invalid_include_deleted",
        "question",
        'relation "question" is oneToMany: only a manyToOne or oneToOne relation, whose entry holds the link, states includeDeleted',
      ],
    ]);
  });
});

// accounts.emailChange adds a type of its own to the project, whose names clash as any other's do.
describe("the names a change of address takes", () => {
  const withType = (more: object, accounts: object = { emailChange: {} }): IrDocument => ({
    version: 1,
    contentTypes: [
      { name: "User", kind: "collection", builtin: "user", fields: [] },
      { name: "Letter", kind: "collection", fields: [], ...more },
    ],
    components: [],
    accounts,
  });
  const refusals = (doc: IrDocument) =>
    validateInvariants(doc).map(({ code, location }) => ({ code, location }));

  it.each([
    ["a plural of the same path", { names: { plural: "EmailChanges" } }, "Letter"],
    ["a plural written otherwise", { names: { plural: "email-changes" } }, "Letter"],
    ["a plural that is the type's own name", { names: { plural: "EmailChange" } }, "Letter"],
    ["a type named as its plural", { name: "EmailChanges" }, "EmailChanges"],
    [
      "a type named as its plural, with another plural",
      { name: "EmailChanges", names: { plural: "Letters" } },
      "EmailChanges",
    ],
  ])("refuses %s, at the project's type", (_, more, contentType) => {
    expect(refusals(withType(more))).toEqual([
      { code: "email_change_name_taken", location: { contentType } },
    ]);
  });

  it("takes them in a project that does not ask for it", () => {
    expect(refusals(withType({ names: { plural: "EmailChanges" } }, {}))).toEqual([]);
    expect(refusals(withType({}))).toEqual([]);
  });
});
