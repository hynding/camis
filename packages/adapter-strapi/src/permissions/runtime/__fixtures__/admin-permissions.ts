// What the admin-permission helper asks of Strapi, over types kept in memory: its actions, the
// fields of a type and of the components in it, and the locales.
import type { AdminPermission, AdminPermissionsStrapi } from "../admin-properties";

interface Attribute {
  type: string;
  component?: string;
}
export interface FakeType {
  attributes: Record<string, Attribute>;
  localized?: boolean;
}
export interface FakeContent {
  types: Record<string, FakeType>;
  components?: Record<string, FakeType>;
  /** The locales there are, the default first; none for a project without the i18n plugin. */
  locales?: string[];
}

const CONTENT_MANAGER = "plugin::content-manager.explorer.";
/** The actions of the content manager, and the properties each lists. */
const PROPERTIES: Record<string, string[]> = {
  [`${CONTENT_MANAGER}create`]: ["fields", "locales"],
  [`${CONTENT_MANAGER}read`]: ["fields", "locales"],
  [`${CONTENT_MANAGER}update`]: ["fields", "locales"],
  [`${CONTENT_MANAGER}delete`]: ["locales"],
  [`${CONTENT_MANAGER}publish`]: ["locales"],
  "plugin::upload.read": [],
};

const nested = (
  { attributes }: FakeType,
  components: Record<string, FakeType>,
  prefix = "",
): string[] =>
  Object.entries(attributes).flatMap(([name, { component }]) =>
    component === undefined
      ? [`${prefix}${name}`]
      : nested(components[component]!, components, `${prefix}${name}.`),
  );

export const fakeAdmin = ({
  types,
  components = {},
  locales,
}: FakeContent): AdminPermissionsStrapi => ({
  contentTypes: types,
  components,
  admin: {
    services: {
      "content-type": {
        getNestedFields: (model, options) =>
          nested(model as FakeType, options.components as Record<string, FakeType>),
        // As Strapi's boot cleans the stored rows: a field's path becomes those within it, and one
        // that left the type goes.
        cleanPermissionFields: (permissions: AdminPermission[]) =>
          permissions.map((permission) => {
            const type = types[permission.subject ?? ""];
            if (type === undefined) return permission;
            const kept = permission.properties?.fields ?? [];
            const fields = nested(type, components).filter((path) =>
              kept.some((field) => path === field || path.startsWith(`${field}.`)),
            );
            return { ...permission, properties: { ...permission.properties, fields } };
          }),
      },
      permission: {
        actionProvider: {
          has: (action) => action in PROPERTIES,
          appliesToProperty: async (property, action, subject) => {
            if (!(action in PROPERTIES)) throw new Error(`No action found with id "${action}"`);
            if (locales === undefined && property === "locales") return false;
            if (!PROPERTIES[action]!.includes(property) || !(subject in types)) return false;
            return property !== "locales" || types[subject]!.localized === true;
          },
        },
      },
    },
  },
  plugin: (name) =>
    name === "i18n" && locales !== undefined
      ? {
          service: () => ({
            find: async () => locales.map((code) => ({ code })),
            getDefaultLocale: async () => locales[0]!,
          }),
        }
      : undefined,
});
