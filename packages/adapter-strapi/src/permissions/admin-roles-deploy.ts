/** DEPLOY.md's section on how the bootstrap seeds a project's admin roles, and an upgrade. */
export const ADMIN_ROLES_DEPLOY = `## Admin roles

On every boot, \`src/index.ts\` seeds each admin role of the IR with its permissions and records,
in Strapi's core store, the rows it seeded. A row it recorded that the IR no longer grants (a grant
deleted, or its condition or fields changed) is revoked; any other row is left as it is, since an
administrator may have added it.

### Upgrading

A project an earlier camis built (before it recorded what it seeded) has rows of the roles camis
made that no boot recorded: some may be seeds the IR has since narrowed, still granting what it took
away. On each boot the bootstrap logs a warning for each role that holds permissions the IR does not
grant and camis did not record seeding, naming each row. Review them in the admin's Roles settings,
then either delete the ones you do not want or boot once with
\`CAMIS_ADOPT_ADMIN_PERMISSIONS=true\`: the variable is read once at boot, and for that boot every
row of a role camis made is claimed as its own and reconciled with the IR, so each the IR does not
grant is revoked. Unset it afterwards: an administrator's own rows on a role camis made are revoked
too, while a role Strapi or an administrator made, which carries a code, is never adopted.
`;
