import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";

// A content type's softDelete (Ring 0) keeps a deleted entry's row, stamped deleted_at, out of
// every read: Eloquent's SoftDeletes does it for the model, so every API and the admin get it.
const bundle = (options: Record<string, boolean> = {}): IrBundle => ({
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Note",
        kind: "collection",
        fields: [{ type: "string", name: "body", required: true }],
        options: { softDelete: true, ...options },
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [{ type: "string", name: "label" }],
      },
    ],
    components: [],
  },
  roles: [],
});

const fileOf = (files: { path: string; content: string }[], suffix: string): string => {
  const file = files.find((f) => f.path.endsWith(suffix));
  if (file === undefined) throw new Error(`no file ending ${suffix}`);
  return file.content;
};

describe("softDelete", () => {
  it("adds deleted_at and SoftDeletes on the Laravel API style", () => {
    const { files, gaps } = filamentAdapter.generate(bundle(), { projectName: "notes" });
    expect(gaps.gaps.filter((g) => g.feature === "softDelete")).toEqual([]);
    expect(fileOf(files, "_create_notes_table.php")).toContain("$table->softDeletes();");
    const model = fileOf(files, "app/Models/Note.php");
    expect(model).toContain("use Illuminate\\Database\\Eloquent\\SoftDeletes;");
    expect(model).toContain("    use SoftDeletes;\n");
    expect(fileOf(files, "_create_tags_table.php")).not.toContain("softDeletes");
    expect(fileOf(files, "app/Models/Tag.php")).not.toContain("SoftDeletes");
  });

  it("keeps milliseconds in deleted_at on the Strapi API style", () => {
    const { files, gaps } = filamentAdapter.generate(bundle(), {
      projectName: "notes",
      apiStyle: "strapi",
      storageLayout: "laravel",
    });
    expect(gaps.gaps.filter((g) => g.feature === "softDelete")).toEqual([]);
    expect(fileOf(files, "_create_notes_table.php")).toContain(
      "$table->softDeletes(precision: 3);",
    );
    expect(fileOf(files, "app/Models/Note.php")).toContain("    use SoftDeletes;\n");
  });

  it("is dropped, and says so, on Strapi's own storage layout", () => {
    const { files, gaps } = filamentAdapter.generate(bundle(), {
      projectName: "notes",
      apiStyle: "strapi",
      storageLayout: "strapi",
    });
    expect(gaps.gaps).toContainEqual(
      expect.objectContaining({
        feature: "softDelete",
        severity: "downgrade",
        location: { contentType: "Note" },
      }),
    );
    expect(files.some((f) => f.content.includes("softDeletes("))).toBe(false);
  });

  it.each([["draftPublish"], ["localized"]])(
    "refuses softDelete beside %s, whose rows share a document",
    (option) => {
      const { gaps } = filamentAdapter.generate(bundle({ [option]: true }), {
        projectName: "notes",
        apiStyle: "strapi",
        storageLayout: "laravel",
      });
      expect(gaps.gaps).toContainEqual(
        expect.objectContaining({
          feature: "softDelete",
          severity: "error",
          location: { contentType: "Note" },
        }),
      );
    },
  );

  it("reads a soft-deleted entry through a relation that includes deleted ones", () => {
    const linked: IrBundle = {
      document: {
        version: 1,
        contentTypes: [
          {
            name: "Note",
            kind: "collection",
            fields: [{ type: "string", name: "body", required: true }],
            options: { softDelete: true },
          },
          {
            name: "Mark",
            kind: "collection",
            fields: [
              {
                type: "relation",
                name: "note",
                relationKind: "manyToOne",
                target: "Note",
                includeDeleted: true,
              },
              { type: "relation", name: "live", relationKind: "manyToOne", target: "Note" },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    };
    const { files } = filamentAdapter.generate(linked, { projectName: "notes" });
    const model = fileOf(files, "app/Models/Mark.php");
    expect(model).toContain("return $this->belongsTo(Note::class, 'note_id')->withTrashed();");
    expect(model).toContain("return $this->belongsTo(Note::class, 'live_id');");
  });
});
