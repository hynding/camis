import type { GeneratedFile } from "@camis/adapter-kernel";

/**
 * DEPLOY.md, for the operator: each section a project needs (its guarded endpoints, its admin
 * roles' seeding), none when it needs none.
 */
export const emitDeploy = (sections: readonly (string | undefined)[]): GeneratedFile[] => {
  const written = sections.filter((s): s is string => s !== undefined);
  return written.length === 0
    ? []
    : [
        {
          path: "DEPLOY.md",
          content: `<!-- @camis:generated — do not edit -->
# Deploying this camis-generated Strapi project

${written.join("\n")}`,
        },
      ];
};
