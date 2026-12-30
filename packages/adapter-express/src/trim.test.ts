import { TRIM_VECTORS } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expressAdapterFor } from "./generate";

const document = (trim: boolean): IrDocument => ({
  version: 1,
  contentTypes: [
    {
      name: "Note",
      kind: "collection",
      fields: [
        { type: "string", name: "shortTitle", maxLength: 5, ...(trim ? { trim } : {}) },
        { type: "text", name: "body" },
      ],
    },
  ],
  components: [],
});
const generated = (trim: boolean, secured: boolean) => {
  const { files } = expressAdapterFor("sqlite").generate(
    {
      document: document(trim),
      roles: secured
        ? [{ name: "public", grants: [{ contentType: "Note", actions: ["create", "update"] }] }]
        : [],
    },
    { projectName: "notes" },
  );
  return (path: string) => files.find((f) => f.path === path)?.content;
};

describe("a trimmed text on Express", () => {
  it.each([false, true])("is trimmed before anything reads the body (secured: %s)", (secured) => {
    const source = generated(true, secured)("src/routes/notes.ts")!;
    expect(source).toContain(`import { trimmedText } from "../trimmed-text";`);
    const post = source.slice(source.indexOf('.post("/"'), source.indexOf('.patch("/:id"'));
    const patch = source.slice(source.indexOf('.patch("/:id"'));
    for (const handler of [post, patch]) {
      const at = handler.indexOf(`for (const key of ["short_title"])`);
      expect(at).toBeGreaterThan(-1);
      for (const reader of ["tooLong(", "pick(req.body", "readValues("])
        if (handler.includes(reader)) expect(handler.indexOf(reader)).toBeGreaterThan(at);
    }
  });

  it("is trimmed as on every target", async () => {
    const dir = await mkdtemp(
      join(fileURLToPath(new URL("..", import.meta.url)), ".generated-trim-"),
    );
    try {
      const path = join(dir, "trimmed-text.ts");
      await writeFile(path, generated(true, false)("src/trimmed-text.ts")!);
      const { trimmedText } = (await import(path)) as { trimmedText(text: string): string | null };
      for (const { given, kept } of TRIM_VECTORS) expect(trimmedText(given)).toBe(kept);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("adds nothing to a project that states none", () => {
    const at = generated(false, true);
    expect(at("src/trimmed-text.ts")).toBeUndefined();
    expect(at("src/routes/notes.ts")).not.toContain("trimmedText");
  });
});
