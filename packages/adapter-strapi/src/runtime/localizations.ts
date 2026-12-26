// The other locales of an entry, as Strapi's admin answers them (issue #165), copied into each
// generated project whose roles are seeded and which has a type that keeps locales, as
// src/safeguards/localizations.ts. Strapi's permissions manager takes out of an answer the fields a
// role may not read, but passes `localizations` whole, and the Content Manager loads it whole after
// each write, and for any read of a single type: a role that may read one field alone would read
// every field of the entry's other locales. The Content Manager's list and form have where each
// locale is and when it was written, and that is what every answer has here. It is cut in the
// permissions manager, which each of the Content Manager's routes, its MCP tools and the releases
// send their answers through, so a route Strapi adds is held to it too.

type Values = Record<string, unknown>;

interface PermissionsManager {
  sanitizeOutput(data: unknown, options?: unknown): Promise<unknown>;
}

interface PermissionService {
  createPermissionsManager(of: { model: string }): PermissionsManager;
}

/** The parts of Strapi the cut uses. */
export interface LocalizationsStrapi {
  get(name: "services"): {
    extend(uid: string, wrap: (current: PermissionService) => object): unknown;
  };
}

/** What is told of another locale: enough to name it, link to it and give its status. */
const TOLD = ["id", "documentId", "locale", "status", "createdAt", "updatedAt", "publishedAt"];

const told = (localization: Values): Values =>
  Object.fromEntries(Object.entries(localization).filter(([key]) => TOLD.includes(key)));

const cut = (answer: unknown): unknown => {
  if (Array.isArray(answer)) return answer.map(cut);
  const localizations = (answer as Values | null | undefined)?.localizations;
  return Array.isArray(localizations)
    ? { ...(answer as Values), localizations: localizations.map(told) }
    : answer;
};

/** Cuts, from a register, the other locales of each type named by its uid. */
export const tellLocalesAlone = (strapi: LocalizationsStrapi, types: readonly string[]): void => {
  strapi.get("services").extend("admin::permission", (service) => ({
    ...service,
    createPermissionsManager(of: { model: string }) {
      const manager = service.createPermissionsManager(of);
      if (!types.includes(of.model)) return manager;
      const sanitizeOutput = manager.sanitizeOutput.bind(manager);
      // Changed in place: it is made for this request, and has getters a copy would lose.
      manager.sanitizeOutput = async (data, options) => cut(await sanitizeOutput(data, options));
      return manager;
    },
  }));
};
