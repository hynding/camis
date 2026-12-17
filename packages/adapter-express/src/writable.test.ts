import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { expressAdapterFor } from "./generate";

// A field the server alone writes (writable: false) took a client's value on Express, and one a
// client gives only when creating its entry (writable: "create", #100) took a new one on every
// update. Each write now refuses such a key with 400 Invalid key <column>, as Strapi refuses it.
const bundle = (secured: boolean): IrBundle => ({
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Device",
        kind: "collection",
        fields: [
          { type: "string", name: "name" },
          { type: "string", name: "apiKey", writable: false },
          { type: "string", name: "serial", writable: "create" },
        ],
      },
    ],
    components: [],
  },
  roles: secured
    ? [{ name: "public", grants: [{ contentType: "Device", actions: ["create", "update"] }] }]
    : [],
});

const generated = (secured: boolean) =>
  expressAdapterFor("sqlite").generate(bundle(secured), { projectName: "devices" });
const routes = (secured: boolean) =>
  generated(secured).files.find((f) => f.path === "src/routes/devices.ts")!.content;

describe("fields a client may not write on Express", () => {
  it.each([false, true])(
    "refuses a server-owned key on a create, and it or a create-only key on an update (secured: %s)",
    (secured) => {
      const source = routes(secured);
      expect(source).toContain(
        `import { invalidKey, readValues, type ValueKind } from "../values";`,
      );
      const post = source.slice(source.indexOf('.post("/"'), source.indexOf('.patch("/:id"'));
      const patch = source.slice(source.indexOf('.patch("/:id"'));
      expect(post).toContain('const invalid = invalidKey(req.body, ["api_key"]);');
      expect(patch).toContain('const invalid = invalidKey(req.body, ["api_key", "serial"]);');
      for (const handler of [post, patch])
        expect(handler).toContain(
          "if (invalid !== null) {\n    res.status(400).json({ error: `Invalid key ${invalid}` });\n    return;\n  }",
        );
    },
  );

  it("reports neither field", () => {
    const features = generated(true).gaps.gaps.map((g) => g.feature);
    expect(features).not.toContain("serverOwnedField");
    expect(features).not.toContain("createOnlyField");
  });
});
