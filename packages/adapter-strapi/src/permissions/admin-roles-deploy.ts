/** DEPLOY.md's section on how the bootstrap seeds a project's admin roles, and an upgrade. */
export const ADMIN_ROLES_DEPLOY = `## Admin roles

On every boot, \`src/index.ts\` seeds each role of the IR as an admin role (Strapi's admin keeps a
copy of every role) with its permissions and records, in Strapi's core store, the rows it seeded. A
row it recorded that the IR no longer grants (a grant deleted, or its condition or fields changed)
is revoked; any other row is left as it is, since an administrator may have added it.

A role camis made is one with no \`code\`. Strapi's role service always sets one, on its own roles
(Super Admin, Editor, Author) and on each an administrator makes, so an IR role named as one of
Strapi's maps onto it and is never adopted: the rows it holds that the IR does not grant (Strapi's
defaults, or an administrator's) are named once, and again only when they change. A role a seed
script or a plugin wrote straight to the database, without going through that service, has no
code either, and counts as camis's.

On a type that keeps locales, Strapi's admin gives a role nothing in a locale its permission does
not name, so each permission there is seeded naming every field and every locale there is (a rule on
one field: that field, in every locale). A locale added while the project runs is the roles' after
its next boot.

Strapi's Content Manager answers a write of an entry, and any read of a single type, with its other
locales whole, whatever fields the role may read. In this project every answer of the admin's about
an entry tells of its other locales by their ids, locale, status and dates alone, as its list does
(\`src/safeguards/localizations.ts\`).

### Upgrading

A camis before this one named neither fields nor locales on such a type: a role could create an
entry there and then not see it. The first boot replaces those rows, and the role's administrators
read and edit the entries of a type that keeps locales, in every locale, as the IR grants them. If
one should not, take the grant out of the IR before that boot.

A project an earlier camis built (before it recorded what it seeded) has rows of the roles camis
made that no boot recorded: some may be seeds the IR has since narrowed, still granting what it took
away. On each boot the bootstrap logs a warning for each role that holds permissions the IR does not
grant and camis did not record seeding, naming each row. Review the boot's warning before anything
else, in the admin's Roles settings, then either delete the rows you do not want or boot once with
\`CAMIS_ADOPT_ADMIN_PERMISSIONS=true\`: the variable is read once at boot, and for that boot every
row of a role camis made is claimed as its own and reconciled with the IR, so each the IR does not
grant is revoked. Unset it afterwards: an administrator's own rows on a role camis made are revoked
too, as are those of a role a seed script or a plugin wrote with no code.
`;
