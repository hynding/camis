import { emitDeploy } from "./deploy";
import { STRAPI_USER_FIELDS } from "./builtin-user";
import { ADMIN_ROLES_DEPLOY } from "./permissions/admin-roles-deploy";
import {
  buildManifest,
  builtinUserGaps,
  createOnlyFieldGaps,
  emailChangeSettings,
  emailChangeWithoutRolesGap,
  jsonMaxBytesGaps,
  mediaMimeTypesGaps,
  serverOwnedFieldGaps,
  signUpGap,
  stableJson,
  withEmailChange,
  type GenerateAdapter,
  type GeneratedFile,
  type GenerationResult,
  adminFeatureGaps,
} from "@camis/adapter-kernel";
import { normalize } from "@camis/ir-core";
import type { CapabilityGap, Component, ContentType, IrDocument } from "@camis/ir-schema";
import { aiFieldContentTypes, aiLifecycleFile, aiProviderFile, hasAiField } from "./ai";
import { apiFactoryFiles } from "./api-files";
import { API_TOKENS_DEPLOY } from "./api-tokens";
import { i18nExtensionFile, usersPermissionsExtensionFile } from "./extensions";
import {
  accountHookFiles,
  accountHookGaps,
  accountHooks,
  accountHooksDeploy,
} from "./hooks/account-hooks";
import { emitHookFiles } from "./hooks/emit";
import { emitRouteHookFiles, routerConfig } from "./hooks/route-hooks";
import { emitEndpointFiles } from "./hooks/endpoints";
import {
  emitEndpointGuardFiles,
  endpointGuardsDeploy,
  endpointGuardGaps,
  endpointGuardMiddlewares,
} from "./hooks/endpoint-guards";
import { emitScheduleFiles } from "./hooks/schedules";
import {
  ACCOUNTS_DEPLOY,
  accountFiles,
  emailChangeDeploy,
  FAILED_QUERIES_DEPLOY,
  failedQueriesFile,
  POPULATE_FILTERS_DEPLOY,
  ownerInversesFiles,
  populateFiltersFile,
} from "./accounts";
import { ACCOUNT_EXISTENCE_GAP } from "./account-existence";
import { CONTENT_API_THROTTLE_GAP, SECURITY_HEADERS_GAP } from "./http-security";
import { uniqueIndexGaps, uniqueIndexNotices, withUniqueIndexes } from "./unique-index";
import { accountDeletionPlan } from "./permissions/account-deletion";
import { userInversesOfAssigned } from "./permissions/owner-inverses";
import { emitPermissions } from "./permissions/emit";
import {
  enforcingFiles,
  keptRegistrationNotices,
  protectedEnforcementGaps,
  safeguardsPlan,
  trimGaps,
} from "./safeguards";
import { skeletonFiles } from "./skeleton";
import {
  guardsLocaleDeletion,
  guardsUserRemoval,
  hasOnDeleteRules,
  onDeleteDeploy,
  onDeleteFiles,
  strapiOnDeleteGaps,
} from "./on-delete";
import {
  componentCategory,
  componentSchema,
  componentUids,
  contentTypeSchema,
  kebab,
  strapiDecimalGaps,
  strapiStringLengthGaps,
  strapiNames,
  strapiReservedNameGaps,
  synthesizedInverses,
} from "@camis/strapi-schema";

// A type's schema.json, with a unique index on each unique column where one row holds each entry.
const withSchemaIndexes = (
  ct: ContentType,
  schema: Record<string, unknown>,
): Record<string, unknown> => ({
  ...schema,
  attributes: withUniqueIndexes(ct, schema.attributes as Record<string, Record<string, unknown>>),
});

const typeFiles = (
  ct: ContentType,
  extraAttributes: Record<string, unknown>,
  builtinUsers: ReadonlySet<string>,
  uids: ReadonlyMap<string, string>,
  router: string | undefined,
): GeneratedFile[] => {
  const names = strapiNames(ct);
  return [
    {
      path: `src/api/${names.singularName}/content-types/${names.singularName}/schema.json`,
      content: stableJson(
        withSchemaIndexes(ct, contentTypeSchema(ct, extraAttributes, builtinUsers, uids)),
      ),
    },
    ...apiFactoryFiles(names, router),
  ];
};

const componentFile = (
  component: Component,
  builtinUsers: ReadonlySet<string>,
  uids: ReadonlyMap<string, string>,
): GeneratedFile => ({
  path: `src/components/${componentCategory(component)}/${kebab(component.name)}.json`,
  content: stableJson(componentSchema(component, builtinUsers, uids)),
});

const softDeleteGaps = (doc: IrDocument): CapabilityGap[] =>
  doc.contentTypes
    .filter((ct) => ct.options?.softDelete)
    .map(
      (ct): CapabilityGap => ({
        feature: "softDelete",
        location: { contentType: ct.name },
        severity: "downgrade",
        message: `Strapi has no native soft delete; "${ct.name}" softDelete is dropped.`,
      }),
    );

/** The Strapi plugins whose custom fields the project uses: a color is the color picker's. */
const fieldPlugins = (doc: IrDocument): string[] =>
  [...doc.contentTypes, ...doc.components].some((holder) =>
    holder.fields.some((f) => f.type === "color"),
  )
    ? ["color-picker"]
    : [];

export const strapiAdapter: GenerateAdapter = {
  target: "strapi",
  generate: (written, options): GenerationResult => {
    const emailChange = emailChangeSettings(written);
    // Strapi stamps an account's credentials, so what waits for them holds the stamp.
    const ir = withEmailChange(written, { stamp: true });
    const doc = normalize(ir.document);
    const inverses = synthesizedInverses(doc);
    const builtinUsers = new Set(
      doc.contentTypes.filter((ct) => ct.builtin === "user").map((ct) => ct.name),
    );
    const uids = componentUids(doc.components);
    // Inverses that land on a plugin content type have no schema.json of ours to live in.
    const userInverses = [...builtinUsers].reduce<Record<string, unknown>>(
      (acc, name) => ({ ...acc, ...(inverses.get(name) ?? {}) }),
      {},
    );
    const accountDeletion = accountDeletionPlan(doc, ir.roles);
    const ownerInverses = userInversesOfAssigned(doc, ir.roles);
    const onDelete = hasOnDeleteRules(doc);
    const onDeleteUser = onDelete ? { guardsUser: guardsUserRemoval(doc) } : undefined;
    const endpointGuards = endpointGuardMiddlewares(doc);
    const cron = (doc.schedules ?? []).length > 0;
    const perm = emitPermissions(doc, ir.roles);
    const protectedPaths = options.protectedPaths ?? [];
    const keptRegistrations = options.keptRegistrations ?? [];
    const safeguards = safeguardsPlan(
      doc,
      {
        roles: perm.index,
        endpointGuards,
        cron,
        users: {
          hooked: accountHooks(doc).length > 0,
          emailChange: emailChange !== undefined,
          ownerInverses,
          attributes: userInverses,
          owned: accountDeletion.owned,
          onDelete: onDeleteUser,
        },
        localeDeletion: guardsLocaleDeletion(doc),
      },
      protectedPaths,
      keptRegistrations,
    );
    const files: GeneratedFile[] = [
      ...skeletonFiles(options.projectName, {
        cron,
        plugins: fieldPlugins(doc),
        endpointGuards,
      }),
      ...doc.contentTypes
        .filter((ct) => ct.builtin === undefined)
        .flatMap((ct) =>
          typeFiles(
            ct,
            inverses.get(ct.name) ?? {},
            builtinUsers,
            uids,
            routerConfig(doc, ct.name),
          ),
        ),
      ...doc.components.map((c) => componentFile(c, builtinUsers, uids)),
      usersPermissionsExtensionFile(
        userInverses,
        accountDeletion.owned,
        onDeleteUser,
        accountHooks(doc).length > 0,
        emailChange !== undefined,
        ownerInverses,
      ),
      ...accountFiles(emailChange),
      failedQueriesFile(),
      populateFiltersFile(),
      ...ownerInversesFiles(ownerInverses),
      ...accountHookFiles(doc),
      ...accountDeletion.files,
      ...onDeleteFiles(doc),
      ...(guardsLocaleDeletion(doc) ? [i18nExtensionFile()] : []),
      ...safeguards,
    ];
    const controllerPaths = new Map<string, string>(
      doc.contentTypes
        .filter((ct) => perm.controllers.has(strapiNames(ct).uid))
        .map((ct) => {
          const names = strapiNames(ct);
          return [
            `src/api/${names.singularName}/controllers/${names.singularName}.ts`,
            perm.controllers.get(names.uid)!,
          ] as const;
        }),
    );
    const withPerm = files.map((f) => {
      if (f.path === "src/index.ts") {
        const index = perm.index?.content ?? f.content;
        return { ...f, content: index };
      }
      const controller = controllerPaths.get(f.path);
      return controller === undefined ? f : { ...f, content: controller };
    });
    const aiGenFiles: GeneratedFile[] = [];
    const aiGaps: CapabilityGap[] = [];
    if (hasAiField(doc)) {
      aiGenFiles.push(aiProviderFile());
      const hookCts = new Set((doc.hooks ?? []).map((h) => h.contentType));
      for (const ct of aiFieldContentTypes(doc)) {
        if (hookCts.has(ct.name)) {
          aiGaps.push({
            feature: "aiHookCollision",
            location: { contentType: ct.name },
            severity: "downgrade",
            message: `"${ct.name}" has both a hook and an AI field; both target lifecycles.ts. The hook lifecycle wins; AI generation is not wired for this type.`,
          });
          continue;
        }
        aiGenFiles.push(aiLifecycleFile(ct));
      }
    }
    const allFiles = [
      ...withPerm,
      ...perm.files,
      ...emitHookFiles(doc),
      ...emitRouteHookFiles(doc),
      ...emitEndpointFiles(doc, emailChange !== undefined),
      ...emitEndpointGuardFiles(doc),
      ...emitDeploy([
        emailChange === undefined ? undefined : emailChangeDeploy(emailChange),
        ACCOUNTS_DEPLOY,
        accountHooksDeploy(doc),
        FAILED_QUERIES_DEPLOY,
        POPULATE_FILTERS_DEPLOY,
        API_TOKENS_DEPLOY,
        endpointGuardsDeploy(doc),
        ir.roles.length > 0 ? ADMIN_ROLES_DEPLOY : undefined,
        onDeleteDeploy(doc),
      ]),
      ...emitScheduleFiles(doc),
      ...aiGenFiles,
    ];
    const notices = [
      ...uniqueIndexNotices(doc),
      ...keptRegistrationNotices(protectedPaths, keptRegistrations),
    ];
    return {
      files: allFiles,
      manifest: buildManifest(allFiles),
      gaps: {
        target: "strapi",
        gaps: [
          ...strapiReservedNameGaps(doc),
          ...adminFeatureGaps(doc, "Strapi", [
            "help",
            "hostEnum",
            "actions",
            "lists",
            "pages",
            "requiredWhen",
            "label",
          ]),
          ...accountHookGaps(doc),
          ...strapiDecimalGaps(doc),
          ...strapiStringLengthGaps(doc),
          ...softDeleteGaps(doc),
          ...builtinUserGaps(doc, "Strapi", STRAPI_USER_FIELDS),
          ...endpointGuardGaps(doc),
          ...uniqueIndexGaps(doc),
          ...trimGaps(doc),
          ...strapiOnDeleteGaps(doc),
          ...jsonMaxBytesGaps(doc, "Strapi's API and Content Manager take a longer value"),
          ...mediaMimeTypesGaps(
            doc,
            "Strapi narrows a media field by kind alone, so its API and Content Manager link a file of any type of its kinds",
          ),
          ...createOnlyFieldGaps(
            doc,
            "Strapi's content history (a paid feature), data transfer and code calling its document service still write a new value",
          ),
          ...serverOwnedFieldGaps(
            doc,
            "Strapi's content API and Content Manager refuse a value for it, but restoring a version from its content history (a paid feature) and a data transfer still write one",
          ),
          ...perm.gaps,
          ...protectedEnforcementGaps(
            enforcingFiles(allFiles, endpointGuards, new Set(controllerPaths.keys())),
            protectedPaths,
            keptRegistrations,
          ),
          ...accountDeletion.gaps,
          ...emailChangeWithoutRolesGap(written),
          ...signUpGap(
            doc,
            "Strapi's users-permissions has no screen of its own; a project adds one in src/extensions/users-permissions",
          ),
          ACCOUNT_EXISTENCE_GAP,
          SECURITY_HEADERS_GAP,
          CONTENT_API_THROTTLE_GAP,
          ...aiGaps,
        ],
      },
      ...(notices.length > 0 ? { notices } : {}),
    };
  },
};
