import { describe, expect, it } from "vitest";
import { strapiAdapter } from "../generate";
import { someConditionsBundle } from "../__fixtures__/note-grants";

const deploy = (roles: boolean): string | undefined =>
  strapiAdapter
    .generate(roles ? someConditionsBundle : { ...someConditionsBundle, roles: [] }, {
      projectName: "notes",
    })
    .files.find((f) => f.path === "DEPLOY.md")?.content;

// An operator upgrading a project an earlier camis seeded learns, before the first boot, what the
// bootstrap's warning means and how to have it revoke those rows (#100).
describe("DEPLOY.md of a project seeding admin roles", () => {
  it("names the warning and CAMIS_ADOPT_ADMIN_PERMISSIONS, read at boot, with what it claims", () => {
    const prose = deploy(true)!.replace(/\s+/g, " ");
    for (const statement of [
      "## Admin roles",
      "`CAMIS_ADOPT_ADMIN_PERMISSIONS=true`",
      "read once at boot",
      "holds permissions the IR does not grant and camis did not record seeding",
      "an administrator's own rows on a role camis made are revoked too",
      "Upgrading",
      // What makes a role camis's: no code, which Strapi's role service always sets, so a role a
      // seed script or plugin wrote straight to the database would be adopted too.
      "A role camis made is one with no `code`",
      "Strapi's role service always sets one",
      "a seed script or a plugin",
      "Review the boot's warning before",
      "named once, and again only when they change",
      // On a type that keeps locales Strapi gives nothing in a locale a permission does not name.
      "every field and every locale there is",
      "A locale added while the project runs is the roles' after its next boot",
      "tells of its other locales by their ids, locale, status and dates alone",
      "read and edit the entries of a type that keeps locales",
    ])
      expect(prose).toContain(statement);
    for (const line of deploy(true)!.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
  });

  // Every role of the IR is seeded as an admin role (Strapi's admin keeps a copy of each, whose
  // permissions the bootstrap reconciles), so a project with roles, admin or not, has the section.
  it("is written for every project with roles, as each is seeded as an admin role", () => {
    const prose = deploy(true)!.replace(/\s+/g, " ");
    expect(someConditionsBundle.roles.every((r) => r.admin !== true)).toBe(true);
    expect(prose).toContain("each role of the IR as an admin role");
  });

  it("has no such section for a project with no roles", () => {
    expect(deploy(false)).not.toContain("## Admin roles");
  });
});
