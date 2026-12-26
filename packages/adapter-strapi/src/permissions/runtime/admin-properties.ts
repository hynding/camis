// The fields and locales of the admin permissions camis seeds (issue #165), copied into each
// generated project as src/permissions/admin-properties.ts. On a type that keeps locales Strapi
// gives nothing in a locale the permission does not name, and since 5.67 deletes at boot one that
// names neither fields nor locales: such a permission is seeded naming both, as Strapi's own admin
// saves one. A grant of the IR covers every locale, and every field unless a rule names one.

export interface AdminPermission {
  action: string;
  /** The content type's uid; null or none for an action on no type. */
  subject?: string | null;
  properties?: { fields?: string[]; locales?: string[] };
  conditions?: string[];
}

interface LocalesService {
  find(): Promise<{ code: string }[]>;
  getDefaultLocale(): Promise<string | undefined>;
}

export interface AdminPermissionsStrapi {
  contentTypes: Record<string, unknown>;
  components: Record<string, unknown>;
  admin: {
    services: {
      "content-type": {
        getNestedFields(model: unknown, options: { components: unknown }): string[];
        cleanPermissionFields(permissions: AdminPermission[]): AdminPermission[];
      };
      permission: {
        actionProvider: {
          has(action: string): boolean;
          appliesToProperty(property: string, action: string, subject: string): Promise<boolean>;
        };
      };
    };
  };
  plugin(name: "i18n"): { service(name: "locales"): LocalesService } | undefined;
}

export interface AdminPermissionForms {
  /** The permission as it is seeded. */
  seeded(permission: AdminPermission): Promise<AdminPermission>;
  /** The forms its row may have by now, if an earlier boot seeded the permission. */
  stored(permission: AdminPermission): AdminPermission[];
}

export const adminPermissionForms = async (
  strapi: AdminPermissionsStrapi,
): Promise<AdminPermissionForms> => {
  const contentType = strapi.admin.services["content-type"];
  const { actionProvider } = strapi.admin.services.permission;
  const i18n = strapi.plugin("i18n")?.service("locales");
  const locales = ((await i18n?.find()) ?? []).map(({ code }) => code).sort();
  const defaultLocale = await i18n?.getDefaultLocale();

  /** Its fields as Strapi's boot rewrites them: a component's as those within it. */
  const withStoredFields = (permission: AdminPermission): AdminPermission =>
    permission.properties?.fields === undefined
      ? permission
      : contentType.cleanPermissionFields([permission])[0]!;

  return {
    async seeded(permission) {
      const { action, subject } = permission;
      if (!subject || !actionProvider.has(action)) return permission;
      const named = withStoredFields(permission);
      if (!(await actionProvider.appliesToProperty("locales", action, subject))) return named;
      const properties = { ...named.properties, locales };
      if (
        properties.fields === undefined &&
        (await actionProvider.appliesToProperty("fields", action, subject))
      )
        properties.fields = contentType.getNestedFields(strapi.contentTypes[subject], {
          components: strapi.components,
        });
      return { ...named, properties };
    },
    stored(permission) {
      if (!actionProvider.has(permission.action)) return [permission];
      const forms = [permission];
      if (permission.properties?.fields !== undefined) forms.push(withStoredFields(permission));
      if (permission.properties?.locales !== undefined || defaultLocale === undefined) return forms;
      // Strapi gives the rows of a type that began to keep locales the default one.
      const localized = forms.map((form) => ({
        ...form,
        properties: { ...form.properties, locales: [defaultLocale] },
      }));
      return [...forms, ...localized];
    },
  };
};
