import { describe, expect, it } from "vitest";
import { adminPermissionForms, type AdminPermission } from "./admin-properties";
import { fakeAdmin } from "./__fixtures__/admin-permissions";

const attributes = {
  title: { type: "string" },
  seo: { type: "component", component: "shared.seo" },
};
const content = {
  types: {
    "api::article.article": { attributes, localized: true },
    "api::memo.memo": { attributes },
  },
  components: {
    "shared.seo": { attributes: { heading: { type: "string" }, summary: { type: "string" } } },
  },
  locales: ["fr", "en"],
};
const ARTICLE = "api::article.article";
const MEMO = "api::memo.memo";
const ALL = ["title", "seo.heading", "seo.summary"];
const on = (
  action: string,
  subject: string | null,
  properties?: AdminPermission["properties"],
): AdminPermission => ({
  action: `plugin::content-manager.explorer.${action}`,
  subject,
  ...(properties === undefined ? {} : { properties }),
  conditions: ["api::own"],
});

// Strapi's admin writes a permission on a type that keeps locales with its fields and locales
// named, and its boot deletes one that names neither (#165).
describe("the properties an admin permission is seeded with", () => {
  const seeded = async (p: AdminPermission, of = content) =>
    (await adminPermissionForms(fakeAdmin(of))).seeded(p);

  it("names every field and every locale of a type that keeps locales", async () => {
    for (const action of ["create", "read", "update"])
      expect(await seeded(on(action, ARTICLE))).toEqual(
        on(action, ARTICLE, { fields: ALL, locales: ["en", "fr"] }),
      );
  });
  it("names the locales alone for an action on the whole entry", async () => {
    for (const action of ["delete", "publish"])
      expect(await seeded(on(action, ARTICLE))).toEqual(
        on(action, ARTICLE, { locales: ["en", "fr"] }),
      );
  });
  it("keeps a permission on one field to that field, in every locale", async () => {
    expect(await seeded(on("update", ARTICLE, { fields: ["title"] }))).toEqual(
      on("update", ARTICLE, { fields: ["title"], locales: ["en", "fr"] }),
    );
  });
  // Strapi's boot rewrites a component's path to those within it: seeded so, the row stays equal.
  it("names the fields within a component a permission is on", async () => {
    const within = ["seo.heading", "seo.summary"];
    expect(await seeded(on("update", ARTICLE, { fields: ["seo"] }))).toEqual(
      on("update", ARTICLE, { fields: within, locales: ["en", "fr"] }),
    );
    expect(await seeded(on("update", MEMO, { fields: ["seo"] }))).toEqual(
      on("update", MEMO, { fields: within }),
    );
  });
  it("leaves one on a type without locales, on none, or of an action Strapi lacks as it is", async () => {
    const upload = { action: "plugin::upload.read", subject: null };
    for (const p of [on("read", MEMO), upload, on("discard", ARTICLE)])
      expect(await seeded(p)).toEqual(p);
  });
  it("names no locale where the project runs without them", async () => {
    const { types, components } = content;
    expect(await seeded(on("read", ARTICLE), { types, components } as typeof content)).toEqual(
      on("read", ARTICLE),
    );
  });
});

describe("the forms Strapi may have left a seeded permission in", () => {
  const stored = async (p: AdminPermission) =>
    (await adminPermissionForms(fakeAdmin(content))).stored(p);

  // Its boot rewrites the fields; its schema sync gives a type that began to keep locales the
  // default one.
  it("are itself, its fields as they are now, and either with the default locale", async () => {
    const p = on("update", ARTICLE, { fields: ["seo", "gone"] });
    const now = ["seo.heading", "seo.summary"];
    expect(await stored(p)).toEqual([
      p,
      on("update", ARTICLE, { fields: now }),
      on("update", ARTICLE, { fields: ["seo", "gone"], locales: ["fr"] }),
      on("update", ARTICLE, { fields: now, locales: ["fr"] }),
    ]);
  });
  it("name no field where it named none, and keep the locales it named", async () => {
    expect(await stored(on("read", ARTICLE, {}))).toEqual([
      on("read", ARTICLE, {}),
      on("read", ARTICLE, { locales: ["fr"] }),
    ]);
    const all = on("read", ARTICLE, { fields: ["title"], locales: ["en", "fr"] });
    expect(await stored(all)).toEqual([all, all]);
  });
  it("are itself alone for an action Strapi lacks", async () => {
    const p = on("discard", ARTICLE, { fields: ["seo"], locales: [] });
    expect(await stored(p)).toEqual([p]);
  });
});
