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
      "a role Strapi or an administrator made, which carries a code, is never adopted",
      "an administrator's own rows on a role camis made are revoked too",
      "Upgrading",
    ])
      expect(prose).toContain(statement);
    for (const line of deploy(true)!.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
  });

  it("is not written for a project with no roles and no guarded endpoint", () => {
    expect(deploy(false)).toBeUndefined();
  });
});
