import { describe, expect, it } from "vitest";
import type { Field, IrDocument } from "@camis/ir-schema";
import type { IrBundle, Role } from "@camis/permissions";
import { USERS_PERMISSIONS_EXTENSION_PATH } from "./extensions";
import { strapiAdapter } from "./generate";

// Issue #136: an owner is no caller's to write, from the user's side of the relation either.

const toOne = (name: string, inverse?: string, relationKind = "manyToOne"): Field =>
  ({
    type: "relation",
    name,
    relationKind,
    target: "User",
    ...(inverse === undefined ? {} : { inverse }),
  }) as Field;
const document: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "User",
      kind: "collection",
      builtin: "user",
      fields: [{ type: "string", name: "username" }],
    },
    {
      name: "Memo",
      kind: "collection",
      fields: [toOne("owner", "memos"), toOne("reader", "readings")],
    },
    { name: "Profile", kind: "collection", fields: [toOne("holder", "profile", "oneToOne")] },
    { name: "Mark", kind: "collection", fields: [toOne("owner")] },
  ],
  components: [],
};
const assigning = (contentType: string, field: string): Role => ({
  name: `${contentType}Maker`,
  grants: [{ contentType, actions: ["create"], assign: { [field]: "user.id" } }],
});
const bundle: IrBundle = {
  document,
  roles: [assigning("Memo", "owner"), assigning("Profile", "holder"), assigning("Mark", "owner")],
};
const FILE = "src/accounts/owner-inverses.ts";
const DROP = 'dropOwnerInverses(strapi, ["memos","profile"]);';
const generated = (of: IrBundle, protectedPaths: string[] = []) => {
  const { files } = strapiAdapter.generate(of, { projectName: "p", protectedPaths });
  return (path: string) => files.find((f) => f.path === path)?.content;
};

describe("the user's side of an assigned relation", () => {
  it("is taken out of what the user API is sent, that of a relation no grant assigns is not", () => {
    const at = generated(bundle);
    expect(at(FILE)).toContain("@camis:generated");
    expect(at(USERS_PERMISSIONS_EXTENSION_PATH)).toContain(`    ${DROP}\n`);
    expect(at(USERS_PERMISSIONS_EXTENSION_PATH)).toContain(
      'import { dropOwnerInverses } from "../../accounts/owner-inverses";',
    );
  });
  it("is so where the project's own copy replaces the extension", () => {
    const module = generated(bundle, [USERS_PERMISSIONS_EXTENSION_PATH])(
      "src/api/camis-safeguards/index.ts",
    );
    expect(module).toContain(DROP);
    expect(module).toContain('from "../../accounts/owner-inverses"');
  });
  it("is named as the user's attribute is, where the IR gives it another name on the API", () => {
    const renamed: IrDocument = {
      ...document,
      contentTypes: document.contentTypes.map((ct) =>
        ct.name === "Memo"
          ? { ...ct, fields: [{ ...toOne("owner", "memos"), inverseNames: { api: "my_memos" } }] }
          : ct,
      ) as IrDocument["contentTypes"],
    };
    const extension = generated({ document: renamed, roles: [assigning("Memo", "owner")] })(
      USERS_PERMISSIONS_EXTENSION_PATH,
    )!;
    expect(extension).toContain('dropOwnerInverses(strapi, ["my_memos"]);');
    expect(extension).toContain('"my_memos": {');
  });
  it("needs nothing where no assigned relation has one", () => {
    const at = generated({ document, roles: [assigning("Mark", "owner")] });
    expect(at(FILE)).toBeUndefined();
    expect(at(USERS_PERMISSIONS_EXTENSION_PATH)).not.toContain("dropOwnerInverses");
  });
});
