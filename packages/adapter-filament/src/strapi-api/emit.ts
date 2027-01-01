import { fleetHealthFiles } from "./core/fleet-health";
import {
  endpointOnlyMiddlewares,
  withKeptUserFields,
  type EmailChangeSettings,
  type GeneratedFile,
} from "@camis/adapter-kernel";
import { userFieldsOf } from "../builtin-user";
import type { CapabilityGap, ContentType, Endpoint, IrDocument } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { strapiAdminFiles } from "./admin/admin-api";
import { emitCamisTokenCommand, TOKEN_COMMAND_PATH } from "./admin/token-command";
import { adminTokenFiles } from "./admin/admin-tokens";
import {
  emitStrapiImportTokensCommand,
  emitStrapiTokenImport,
  TOKEN_IMPORT_COMMAND_PATH,
  TOKEN_IMPORT_ENGINE_PATH,
} from "./admin/token-import";
import { filamentNames } from "../names";
import { projectFilamentPermissions, writtenChecks } from "../permissions/project";
import {
  API_TOKENS_MIGRATION_PATH,
  emitApiTokenModel,
  emitApiTokenResourceFiles,
  emitApiTokensMigration,
  emitStrapiApiTokenMiddleware,
  emitStrapiApiTokens,
  type TokenContentType,
} from "./admin/api-tokens";
import {
  emitAuthController,
  emitUsernameMigration,
  USERNAME_MIGRATION_PATH,
} from "./users-permissions/auth";
import {
  emitStrapiAccounts,
  emitStrapiOwnedRows,
  STRAPI_ACCOUNTS_PATH,
  STRAPI_OWNED_ROWS_PATH,
} from "./users-permissions/account-deletion";
import {
  emitGeneratedController,
  emitProtectedController,
  type InboundLink,
} from "./core/controller";
import type { ForeignKeyColumn } from "../relations";
import { emitHasDraftAndPublish, emitStrapiDocuments } from "./core/draft-publish-runtime";
import {
  CONFIGURE_VIEW_PATH,
  emitConfigureView,
  emitHasCreatorFields,
  emitStrapiContentManager,
  emitStrapiUid,
  HAS_CREATOR_FIELDS_PATH,
  STRAPI_CONTENT_MANAGER_PATH,
  STRAPI_UID_PATH,
} from "./content-manager/content-manager-runtime";
import {
  CONFIGURE_COMPONENT_VIEW_PATH,
  emitConfigureComponentView,
  emitStrapiComponentViews,
  STRAPI_COMPONENT_VIEWS_PATH,
} from "./content-manager/component-views";
import {
  emitHasLocale,
  emitLocaleController,
  emitLocaleModel,
  emitLocalesMigration,
  emitStrapiLocales,
  LOCALES_MIGRATION_PATH,
} from "./i18n/i18n-runtime";
import { emitResourceFiles } from "../resource";
import { emitStrapiErrorsMiddleware, emitStrapiJsonBody } from "./core/errors";
import { mediaFields } from "./upload/media";
import {
  emitFileModel,
  emitFileResourceFiles,
  emitFileSerializer,
  emitFilesMigration,
  emitHasMedia,
  emitMediaPicker,
  emitStrapiUpload,
  emitUploadController,
  FILES_MIGRATION_PATH,
} from "./upload/media-runtime";
import {
  emitStrapiFolders,
  emitUploadFolderModel,
  emitUploadFolderPolicy,
  emitUploadFolderResourceFiles,
  emitUploadFoldersMigration,
  UPLOAD_FOLDERS_MIGRATION_PATH,
} from "./upload/upload-folders";
import { emitStrapiPopulate, emitStrapiRelations } from "./core/populate-runtime";
import {
  emitHasDocumentId,
  emitHasMillisecondTimestamps,
  emitStrapiError,
  emitStrapiQuery,
} from "./core/rest-runtime";
import { emitApiConfig, emitStrapiRoutes } from "./core/routes";
import { emitCorsConfig } from "./core/cors";
import { signUpCaptchaFiles } from "./core/sign-up-captcha";
import { signUpFiles } from "./users-permissions/sign-up";
import { httpSecurityFiles } from "./core/http-security";
import { emitStrapiMimeTypes } from "./upload/upload-security";
import { emitAdminScopeMethod } from "./core/admin-scope";
import { emitApiScopeMethod } from "./core/api-scope";
import { emitStrapiPublicRoute } from "./core/public-actions";
import { emitEndpointFiles } from "../hooks/endpoints";
import { emitEndpointGuardFiles } from "./core/endpoint-guards";
import {
  emitConnectController,
  emitPasswordlessMigration,
  emitStrapiOAuth,
  emitStrapiProviders,
  PASSWORDLESS_MIGRATION_PATH,
} from "./users-permissions/oauth";
import {
  emitHasLinkOrder,
  emitLinkOrderMigration,
  emitStrapiLinkOrder,
  emitStrapiLinkPivot,
  emitStrapiRelationsOrderer,
  LINK_ORDER_MIGRATION_PATH,
  linkOrderColumns,
  toOneLinkOrders,
} from "./core/link-order";
import {
  emitSerializer,
  statesDecimalDigits,
  writesJson,
  zoneItemsStateDigits,
} from "./core/serializer";
import { emitStrapiJson, JSON_PATH } from "./core/json-runtime";
import {
  emitRoleController,
  emitSessionController,
  emitSessionsMigration,
  emitStrapiSessions,
  SESSIONS_MIGRATION_PATH,
} from "./users-permissions/sessions";
import { componentUid, kebab } from "./core/names";
import {
  emitEmitsStrapiEvents,
  emitWebhookModel,
  emitWebhookResourceFiles,
  emitWebhooksMigration,
  WEBHOOKS_MIGRATION_PATH,
  type WebhookContentType,
} from "./core/webhooks";
import {
  DOCUMENTATION_PAGE_PATH,
  emitDocumentationPage,
  emitOpenApiDocument,
  OPENAPI_PATH,
} from "./documentation/openapi";
import { buildGraphqlSchema } from "./graphql/graphql-schema";
import {
  emitGraphqlRoutes,
  emitStrapiGraphql,
  emitStrapiGraphqlTypes,
  GRAPHQL_SCHEMA_PATH,
} from "./graphql/graphql-runtime";
import {
  emitStrapiExportCommand,
  emitStrapiImportCommand,
  emitStrapiTransferMap,
  EXPORT_COMMAND_PATH,
  EXPORT_ENGINE_PATH,
  IMPORT_COMMAND_PATH,
  IMPORT_ENGINE_PATH,
  TRANSFER_MAP_PATH,
  TRANSFER_SCHEMAS_PATH,
} from "./data-transfer/transfer";
import {
  emitStrapiNavigation,
  SETTINGS,
  STRAPI_NAVIGATION_PATH,
  USER_DISPLAY_NAME,
  type Navigation,
} from "./admin/admin-navigation";
import { emitRoleResourceFiles, emitStrapiRoles, STRAPI_ROLES_PATH } from "./admin/roles-admin";
import { emitContentTypeBuilder } from "../content-type-builder";
import {
  emitStrapiTransferPull,
  emitStrapiTransferPush,
  emitStrapiTransferRunner,
  emitStrapiTransferTokens,
  emitTransferRoutes,
  emitTransferTokenModel,
  emitTransferTokenResourceFiles,
  emitTransferTokensMigration,
  remoteTransferGap,
  TRANSFER_ROUTES_PATH,
  TRANSFER_TOKENS_MIGRATION_PATH,
} from "./admin/transfer-tokens";
import { apiTokenGaps } from "./admin/api-token-gaps";
import {
  DATA_TRANSFER_PAGE_PATH,
  emitDataTransferPage,
  emitStrapiTransferArchives,
  emitStrapiTransferDownload,
  TRANSFER_ARCHIVES_PATH,
  TRANSFER_DOWNLOAD_PATH,
} from "./data-transfer/transfer-page";
import { runtimeSchemas, strapiNames } from "@camis/strapi-schema";
import { mcpServerFiles } from "./core/mcp";
import { contentManagerMcpFiles } from "./content-manager/mcp";
import {
  EMAIL_SETTINGS_PAGE_PATH,
  emitEmailSettingsPage,
  emitEmailController,
  emitStrapiEmail,
  EMAIL_CONTROLLER_PATH,
  STRAPI_EMAIL_PATH,
} from "./email/email";
import {
  emitHomepageWidgets,
  emitSettingsOverviewPage,
  emitStrapiHomepage,
  SETTINGS_OVERVIEW_PAGE_PATH,
  STRAPI_HOMEPAGE_PATH,
  type HomepageType,
} from "./admin/homepage";
import {
  emitMediaLibrarySettingsPage,
  MEDIA_LIBRARY_SETTINGS_PAGE_PATH,
} from "./upload/upload-settings";
import { mainFieldName } from "./content-manager/content-manager-list";
import { snakeColumn } from "../names";
import { permissionKey } from "../permissions/keys";
import { emitStrapiTransferCipher, TRANSFER_CIPHER_PATH } from "./data-transfer/transfer-cipher";
import { emitStrapiExport } from "./data-transfer/transfer-export-runtime";
import { emitStrapiImport } from "./data-transfer/transfer-runtime";
import { wireShape, type WireShape } from "./core/wire-shape";
import { emitMorphTypes, emitStrapiMorphs, type MorphPlan } from "./core/morphs";
import { emitStrapiZones } from "./core/zones-runtime";
import { emitStrapiItems, ITEMS_PATH, writesItems } from "./core/items-runtime";
import { emitStrapiValidator, type ValidatorNeeds } from "./core/validation-runtime";
import { emitStrapiUpserts, upserts, UPSERTS_PATH } from "./core/upserts-runtime";
import { entityRules, VALIDATOR_PATH } from "./core/validation";
import {
  emitUserResourceFiles,
  emitUsersPermissionsSettingsPages,
} from "./users-permissions/users-permissions-admin";
import {
  emitSettingsMigration,
  emitStrapiActiveUser,
  emitStrapiEncryptCookies,
  emitStrapiRateLimits,
  emitStrapiThrottle,
  emitStrapiCredentials,
  emitStrapiSettings,
  emitStrapiUsers,
  emitUserSerializer,
  emitRoleSerializer,
  emitUserController,
  emitUsersPermissionsMigration,
  SETTINGS_MIGRATION_PATH,
  USERS_PERMISSIONS_MIGRATION_PATH,
  ROLE_DOCUMENT_ID_MIGRATION_PATH,
  emitRoleDocumentIdMigration,
  MILLISECOND_TIMESTAMPS_MIGRATION_PATH,
  emitMillisecondTimestampsMigration,
  millisecondRoleFiles,
} from "./users-permissions/users-permissions";
import {
  accountCredentials,
  EMAIL_CHANGE_HANDLERS,
  emailChangeFiles,
  graphqlPlugins,
  webhooks,
} from "./users-permissions/email-change";
import { emitStrapiServices, STRAPI_SERVICES_PATH } from "./users-permissions/services";
import { emitStrapiRestThrottle, REST_THROTTLE_PATH } from "./users-permissions/rest-throttle";

export interface StrapiApiInput {
  doc: IrDocument;
  bundle: IrBundle;
  emitted: ContentType[];
  fkNames: Map<string, string[]>;
  /**
   * Each type's foreign key columns (`resolveRelations`), so a delete can clear the keys on
   * other tables that point at the row (Laravel storage only).
   */
  fkColumns?: Map<string, ForeignKeyColumn[]> | undefined;
  /** Draft-and-publish content types kept as two rows per document (`draftPublishPlan`). */
  versioned?: ReadonlySet<string>;
  /** Localized content types kept as one row per locale (`localizationPlan`). */
  localized?: ReadonlySet<string>;
  /** The builtin file type when the project keeps a media library (`mediaPlan`). */
  media?: ContentType | undefined;
  /** The default of `camis.rest.always_populate_components` (GenerateOptions). */
  alwaysPopulateComponents?: boolean;
  /** Callers without a session act as the IR's public role (`guestsPlan`). */
  guests?: boolean;
  /** Types' public actions are routed outside every credential check (`publicActionsPlan`). */
  publicActions?: boolean;
  /** The IR endpoints the app routes (`endpointsPlan`). */
  endpoints?: Endpoint[];
  /** Serve Strapi's GraphQL content API at /graphql (GenerateOptions). */
  graphql?: boolean;
  /** Write Strapi's OpenAPI document and serve Swagger UI at /documentation (GenerateOptions). */
  documentation?: boolean;
  /** The project's name, which the OpenAPI document's info carries. */
  projectName?: string;
  /**
   * Content types whose model must declare `#[ObservedBy]` — hook observers plus AI-field
   * observers. Only the Strapi *storage* layout reads it: on the Laravel layout `emitModel`
   * owns the model and already receives the flag directly.
   */
  observedModels?: ReadonlySet<string>;
  /** Each Content Manager entry's place in the admin's menu, by display name (`contentManagerSorts`). */
  contentManager?: ReadonlyMap<string, number> | undefined;
  /** Content types whose routes run the IR's route policies and middlewares (`emitRouteHookFiles`). */
  routeHooked?: ReadonlySet<string>;
  /** The project's document as written, which the Content-Type Builder edits (`bundle`'s unless given). */
  written?: IrDocument;
  /** accounts.emailChange, where the app serves it (`emailChangeSettings`). */
  emailChange?: EmailChangeSettings | undefined;
  /** The polymorphic relations served, each type's own and its inverses (`morphPlan`). */
  morphs?: Pick<MorphPlan, "owners" | "inverses" | "order">;
}
export interface StrapiApiEmission {
  files: GeneratedFile[];
  gaps: CapabilityGap[];
  /** content type name → scopeForUser PHP method, and forAdmin's if any (spliced into the model). */
  scopeMethods: Map<string, string>;
  /** The types whose Content Manager list goes through the model's forAdmin scope. */
  adminScoped?: Set<string>;
  /**
   * content type name → its listed to-one foreign keys and their order columns, which the model's
   * `HasLinkOrder` keeps (Laravel storage only: Strapi storage writes its own models).
   */
  linkOrders?: Map<string, Record<string, string>>;
}

/**
 * The types an admin role reads only under a condition: their model has a forAdmin scope, which
 * the Content Manager lists through and every admin picker of them offers through.
 */
export const adminScopedTypes = (doc: IrDocument, roles: IrBundle["roles"]): Set<string> => {
  if (roles.length === 0) return new Set();
  const scopes = projectFilamentPermissions(doc, roles, {
    creators: true,
    services: true,
  }).adminReadScopes;
  return new Set(
    doc.contentTypes
      .filter((ct) => ct.builtin === undefined && scopes.has(ct.name))
      .map((ct) => ct.name),
  );
};

export const emitStrapiApi = (input: StrapiApiInput): StrapiApiEmission => {
  const { doc, bundle, emitted, fkNames } = input;
  const versioned = input.versioned ?? new Set<string>();
  const localized = input.localized ?? new Set<string>();
  const secured = bundle.roles.length > 0;
  const guests = input.guests === true;
  const endpoints = input.endpoints ?? [];
  // A public endpoint is routed with the public actions, outside every credential check.
  const open =
    secured && (input.publicActions === true || endpoints.some((e) => e.public === true));
  // Admin writes record the admin account that made an entry (HasCreatorFields).
  const perm = secured
    ? projectFilamentPermissions(doc, bundle.roles, { creators: true, services: true })
    : {
        adminReadScopes: new Map<string, never>(),
        apiReadScopes: new Map<string, never>(),
        assigns: new Map<string, string[]>(),
      };
  const files: GeneratedFile[] = [];
  const gaps: CapabilityGap[] = [];
  const scopeMethods = new Map<string, string>();
  const adminScoped = adminScopedTypes(doc, bundle.roles);
  const fileModel = input.media === undefined ? undefined : filamentNames(input.media).model;

  // A nullable key that would block a delete (one with no ON DELETE of its own) is cleared first.
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const inbound = new Map<string, InboundLink[]>();
  for (const [holder, keys] of input.fkColumns ?? []) {
    const holderType = byName.get(holder);
    if (holderType === undefined) continue;
    for (const key of keys) {
      if (key.onDelete !== "" || !key.definition.includes("->nullable()")) continue;
      inbound.set(key.references, [
        ...(inbound.get(key.references) ?? []),
        { model: filamentNames(holderType).model, column: key.column },
      ]);
    }
  }
  const shapes = new Map<string, WireShape>();
  const needs: ValidatorNeeds = {};
  for (const ct of emitted) {
    const names = filamentNames(ct);
    const shape: WireShape = {
      ...wireShape(doc, ct, fkNames.get(ct.name) ?? [], versioned, localized, fileModel),
      morphs: input.morphs?.owners.get(ct.name) ?? [],
      morphInverses: (input.morphs?.inverses.get(ct.name) ?? []).map((i) => i.wire),
    };
    shapes.set(ct.name, shape);
    const entity = entityRules(ct, doc, shape, "laravel", perm.assigns.get(ct.name) ?? []);
    needs.uniqueDigits ||= entity.uniqueDigits;
    needs.pcre ||= entity.pcre;
    needs.trim ||= entity.trim;
    gaps.push(...entity.gaps);
    files.push({
      path: `app/Http/Serializers/${names.model}Serializer.php`,
      content: emitSerializer(shape),
    });
    const scope = secured
      ? emitApiScopeMethod(ct, perm.apiReadScopes.get(ct.name), {
          guests,
          tokens: true,
          open,
          types: doc.contentTypes,
        })
      : undefined;
    files.push({
      path: `app/Http/Controllers/Api/Generated/${names.model}ApiController.php`,
      content: emitGeneratedController({
        shape,
        ct,
        assigns: perm.assigns.get(ct.name) ?? [],
        inbound: inbound.get(ct.name) ?? [],
        secured,
        scoped: secured,
        rules: entity.constant,
        unique: entity.unique,
        exactScope: scope?.exact === true,
        writtenChecks: writtenChecks("policies" in perm ? perm.policies : [], ct.name),
      }),
    });
    files.push({
      path: `app/Http/Controllers/Api/${names.model}ApiController.php`,
      content: emitProtectedController(names.model),
      mode: "seed",
    });
    if (scope !== undefined) {
      gaps.push(...scope.gaps);
      const adminScope = perm.adminReadScopes.get(ct.name);
      const admin =
        adminScope === undefined
          ? undefined
          : emitAdminScopeMethod(ct, adminScope, doc.contentTypes);
      if (admin !== undefined) gaps.push(...admin.gaps);
      scopeMethods.set(ct.name, admin === undefined ? scope.php : `${scope.php}\n\n${admin.php}`);
    }
  }

  const linkOrders = new Map<string, Record<string, string>>();
  for (const [name, shape] of shapes) {
    const listed = toOneLinkOrders(shape);
    if (Object.keys(listed).length > 0) linkOrders.set(name, listed);
  }
  if (linkOrders.size > 0)
    files.push({ path: "app/Models/Concerns/HasLinkOrder.php", content: emitHasLinkOrder() });
  const linkOrder = linkOrderColumns(shapes.values());
  if (linkOrder.length > 0)
    files.push({ path: LINK_ORDER_MIGRATION_PATH, content: emitLinkOrderMigration(linkOrder) });
  files.push(
    ...emitEndpointFiles(
      endpoints,
      bundle.roles,
      secured,
      endpointOnlyMiddlewares(doc),
      input.emailChange === undefined ? undefined : EMAIL_CHANGE_HANDLERS,
    ),
    ...(input.emailChange === undefined
      ? []
      : emailChangeFiles(input.emailChange, input.graphql === true)),
  );
  files.push(...emitEndpointGuardFiles(endpoints));
  files.push({
    path: "routes/api.php",
    content: emitStrapiRoutes(
      emitted,
      secured,
      "auth:sanctum",
      true,
      input.media !== undefined,
      true,
      guests,
      input.routeHooked,
      open,
      endpoints,
    ),
  });
  files.push(
    { path: "config/cors.php", content: emitCorsConfig() },
    ...httpSecurityFiles(),
    ...fleetHealthFiles(),
    ...signUpCaptchaFiles(),
    ...signUpFiles(bundle.document.accounts?.signUp),
  );
  files.push({
    path: "config/camis.php",
    content: emitApiConfig(
      "laravel",
      input.alwaysPopulateComponents === true,
      true,
      input.media !== undefined,
      true,
      secured,
      true,
      input.graphql === true,
      bundle.document.accounts?.signUp,
    ),
  });
  files.push({
    path: "app/Http/Controllers/Api/AuthController.php",
    content: emitAuthController(bundle.defaultRole),
  });
  files.push({ path: USERNAME_MIGRATION_PATH, content: emitUsernameMigration() });
  files.push(
    { path: STRAPI_ACCOUNTS_PATH, content: emitStrapiAccounts() },
    { path: STRAPI_OWNED_ROWS_PATH, content: emitStrapiOwnedRows(doc, bundle.roles) },
    ...usersPermissionsFiles(
      secured,
      guests,
      bundle.defaultRole,
      input.emailChange !== undefined,
      {
        group: "CollectionTypes",
        label: USER_DISPLAY_NAME,
        sort: input.contentManager?.get(USER_DISPLAY_NAME) ?? 1,
      },
      usersShaping(bundle.document, gaps),
    ),
    { path: STRAPI_NAVIGATION_PATH, content: emitStrapiNavigation() },

    ...emitContentTypeBuilder(
      withKeptUserFields(input.written ?? bundle.document, userFieldsOf("strapi")),
      secured,
    ),
  );
  if (secured) {
    files.push(
      {
        path: STRAPI_ROLES_PATH,
        content: emitStrapiRoles({
          roles: bundle.roles,
          emitted,
          versioned,
          fileType: input.media?.name,
          userType: doc.contentTypes.find((ct) => ct.builtin === "user")?.name,
        }),
      },
      ...emitRoleResourceFiles(),
    );
  }
  if (secured) {
    files.push(
      ...apiTokenFiles(
        emitted.map((ct) => ({
          controller: `${filamentNames(ct).model}ApiController`,
          model: filamentNames(ct).model,
          uid: `api::${kebab(ct.name)}.${kebab(ct.name)}`,
          single: ct.kind === "single",
        })),
        fileModel,
      ),
      ...transferTokenFiles(),
      ...strapiAdminFiles(),
      ...mcpServerFiles(),
      ...contentManagerMcpFiles(doc, emitted, fileModel),
      ...adminTokenFiles({
        emitted,
        versioned,
        fileType: input.media?.name,
        userType: doc.contentTypes.find((ct) => ct.builtin === "user")?.name,
      }),
    );
  }
  files.push(
    ...webhookFiles(
      emitted.map((ct) => ({
        model: filamentNames(ct).model,
        uid: `api::${kebab(ct.name)}.${kebab(ct.name)}`,
        modelName: kebab(ct.name),
      })),
      fileModel,
      secured,
      input.emailChange !== undefined,
    ),
  );
  files.push({
    path: "app/Http/Middleware/StrapiErrors.php",
    content: emitStrapiErrorsMiddleware(),
  });
  files.push({ path: "app/Http/Middleware/StrapiJsonBody.php", content: emitStrapiJsonBody() });
  files.push({ path: "app/Support/StrapiError.php", content: emitStrapiError() });
  if (emitted.some(upserts)) files.push({ path: UPSERTS_PATH, content: emitStrapiUpserts() });
  if ([...shapes.values()].some((shape) => writesJson(shape)))
    files.push({ path: JSON_PATH, content: emitStrapiJson() });
  // Filters, imports and writes compare and keep a decimal stating its digits exactly.
  const statesDigits = [...shapes.values()].some(statesDecimalDigits);
  files.push({
    path: "app/Support/StrapiQuery.php",
    content: emitStrapiQuery(secured, statesDigits),
  });
  files.push({ path: "app/Support/StrapiPopulate.php", content: emitStrapiPopulate() });
  files.push({ path: "app/Support/StrapiRelations.php", content: emitStrapiRelations() });
  files.push({ path: "app/Support/StrapiMorphs.php", content: emitStrapiMorphs() });
  files.push({ path: "app/Support/StrapiMorphTypes.php", content: emitMorphTypes(emitted) });
  if ([...shapes.values()].some(writesItems))
    files.push({ path: ITEMS_PATH, content: emitStrapiItems() });
  files.push({ path: "app/Support/StrapiLinkOrder.php", content: emitStrapiLinkOrder() });
  files.push({ path: "app/Support/StrapiLinkPivot.php", content: emitStrapiLinkPivot() });
  files.push({
    path: "app/Support/StrapiRelationsOrderer.php",
    content: emitStrapiRelationsOrderer(),
  });
  files.push({ path: VALIDATOR_PATH, content: emitStrapiValidator(needs) });
  if (emitted.some((ct) => ct.fields.some((f) => f.type === "dynamicZone")))
    files.push({
      path: "app/Support/StrapiZones.php",
      content: emitStrapiZones(
        doc.components.map(componentUid).sort(),
        [...shapes.values()].some(zoneItemsStateDigits),
      ),
    });
  files.push({ path: "app/Models/Concerns/HasDocumentId.php", content: emitHasDocumentId() });
  files.push({
    path: "app/Models/Concerns/HasMillisecondTimestamps.php",
    content: emitHasMillisecondTimestamps(),
  });
  files.push(...localeFiles());
  if (input.media !== undefined) {
    const scope = secured
      ? emitApiScopeMethod(input.media, perm.apiReadScopes.get(input.media.name), {
          guests,
          tokens: true,
          open,
        })
      : undefined;
    if (scope !== undefined) gaps.push(...scope.gaps);
    // The media library lists what an admin role reads, as the Content Manager does.
    const adminScope = secured ? perm.adminReadScopes.get(input.media.name) : undefined;
    const admin =
      adminScope === undefined ? undefined : emitAdminScopeMethod(input.media, adminScope);
    if (admin !== undefined) gaps.push(...admin.gaps);
    files.push(
      ...mediaLibraryFiles(
        input.media,
        emitted,
        secured,
        [scope?.php, admin?.php].filter((m): m is string => m !== undefined),
      ),
    );
  }
  // Every read asks it which version the status parameter names, with or without versioned types.
  files.push({ path: "app/Support/StrapiDocuments.php", content: emitStrapiDocuments() });
  if (input.contentManager !== undefined) {
    files.push(
      { path: STRAPI_CONTENT_MANAGER_PATH, content: emitStrapiContentManager() },
      { path: CONFIGURE_VIEW_PATH, content: emitConfigureView() },
      {
        path: STRAPI_COMPONENT_VIEWS_PATH,
        content: emitStrapiComponentViews(bundle.document, secured),
      },
      { path: CONFIGURE_COMPONENT_VIEW_PATH, content: emitConfigureComponentView() },
      { path: STRAPI_UID_PATH, content: emitStrapiUid() },
      { path: HAS_CREATOR_FIELDS_PATH, content: emitHasCreatorFields() },
    );
  }
  if (versioned.size > 0) {
    files.push({
      path: "app/Models/Concerns/HasDraftAndPublish.php",
      content: emitHasDraftAndPublish(),
    });
  }
  if (input.graphql === true) {
    const schema = buildGraphqlSchema({
      doc,
      emitted,
      shapes,
      media: input.media !== undefined,
      roles: bundle.roles,
      morphs: input.morphs ?? { owners: new Map(), order: new Map() },
      emailChange: input.emailChange !== undefined,
    });
    gaps.push(...schema.gaps);
    files.push(
      { path: GRAPHQL_SCHEMA_PATH, content: schema.sdl },
      { path: "app/GraphQL/StrapiGraphql.php", content: emitStrapiGraphql() },
      {
        path: "app/GraphQL/StrapiGraphqlPlugins.php",
        content: graphqlPlugins(input.emailChange !== undefined),
      },
      {
        path: "app/GraphQL/StrapiGraphqlTypes.php",
        content: emitStrapiGraphqlTypes(schema, secured),
      },
      { path: "routes/graphql.php", content: emitGraphqlRoutes(secured) },
    );
  }
  if (input.documentation === true) {
    const projectName = input.projectName ?? "camis";
    files.push(
      {
        path: OPENAPI_PATH,
        content: emitOpenApiDocument({
          doc,
          emitted,
          versioned,
          localized,
          media: input.media !== undefined,
          email: secured,
          emailChange: input.emailChange !== undefined,
          projectName,
        }),
      },
      { path: DOCUMENTATION_PAGE_PATH, content: emitDocumentationPage(projectName) },
    );
  }
  const transferMap = emitStrapiTransferMap({
    emitted,
    shapes,
    userType: doc.contentTypes.find((ct) => ct.builtin === "user")?.name,
    media: input.media !== undefined,
    defaultRole: bundle.defaultRole,
    fileType: input.media?.name,
  });
  files.push(
    { path: TRANSFER_MAP_PATH, content: transferMap },
    { path: IMPORT_ENGINE_PATH, content: emitStrapiImport(statesDigits) },
    { path: TRANSFER_CIPHER_PATH, content: emitStrapiTransferCipher() },
    {
      path: TRANSFER_SCHEMAS_PATH,
      content: runtimeSchemas(doc)
        .map((schema) => `${JSON.stringify(schema)}\n`)
        .join(""),
    },
    { path: IMPORT_COMMAND_PATH, content: emitStrapiImportCommand() },
    { path: TOKEN_IMPORT_ENGINE_PATH, content: emitStrapiTokenImport() },
    { path: TOKEN_IMPORT_COMMAND_PATH, content: emitStrapiImportTokensCommand() },
    { path: EXPORT_ENGINE_PATH, content: emitStrapiExport() },
    { path: EXPORT_COMMAND_PATH, content: emitStrapiExportCommand() },
    { path: TRANSFER_ROUTES_PATH, content: emitTransferRoutes(secured) },
    { path: TRANSFER_ARCHIVES_PATH, content: emitStrapiTransferArchives() },
    { path: TRANSFER_DOWNLOAD_PATH, content: emitStrapiTransferDownload() },
    { path: DATA_TRANSFER_PAGE_PATH, content: emitDataTransferPage(secured) },
  );
  files.push(
    ...homeFiles(input, secured),
    { path: STRAPI_EMAIL_PATH, content: emitStrapiEmail() },
    ...(secured ? [{ path: EMAIL_CONTROLLER_PATH, content: emitEmailController() }] : []),
    { path: EMAIL_SETTINGS_PAGE_PATH, content: emitEmailSettingsPage(secured) },
  );
  if (input.media !== undefined)
    files.push({
      path: MEDIA_LIBRARY_SETTINGS_PAGE_PATH,
      content: emitMediaLibrarySettingsPage(secured),
    });
  gaps.push(remoteTransferGap);
  if (secured) gaps.push(...apiTokenGaps(doc, bundle.roles));
  return { files, gaps, scopeMethods, adminScoped, linkOrders };
};

/** The builtin user's admin shaping, read from the whole document (its own columns included). */
const usersShaping = (
  document: IrDocument,
  gaps: CapabilityGap[],
): { type: ContentType; types: readonly ContentType[]; gaps: CapabilityGap[] } | undefined => {
  const type = document.contentTypes.find((ct) => ct.builtin === "user");
  return type === undefined ||
    (type.list === undefined && type.actions === undefined && type.detail === undefined)
    ? undefined
    : { type, types: document.contentTypes, gaps };
};

/** users-permissions beyond register and login: accounts, their settings and their admin. */
const usersPermissionsFiles = (
  secured: boolean,
  guests: boolean,
  defaultRole: string | undefined,
  emailChange: boolean,
  userNavigation: Navigation,
  user?: { type: ContentType; types: readonly ContentType[]; gaps: CapabilityGap[] },
): GeneratedFile[] => [
  { path: "app/Support/StrapiUsers.php", content: emitStrapiUsers() },
  { path: "app/Http/Serializers/UserSerializer.php", content: emitUserSerializer(secured) },
  ...(secured
    ? [
        { path: "app/Http/Serializers/RoleSerializer.php", content: emitRoleSerializer() },
        { path: ROLE_DOCUMENT_ID_MIGRATION_PATH, content: emitRoleDocumentIdMigration() },
        ...millisecondRoleFiles(),
      ]
    : []),
  { path: MILLISECOND_TIMESTAMPS_MIGRATION_PATH, content: emitMillisecondTimestampsMigration() },
  { path: "app/Support/StrapiSettings.php", content: emitStrapiSettings() },
  {
    path: "app/Http/Controllers/Api/UserController.php",
    content: emitUserController(secured, guests),
  },
  { path: "app/Http/Middleware/StrapiActiveUser.php", content: emitStrapiActiveUser() },
  { path: "app/Http/Middleware/StrapiThrottle.php", content: emitStrapiThrottle() },
  { path: REST_THROTTLE_PATH, content: emitStrapiRestThrottle() },
  { path: "app/Http/Middleware/StrapiEncryptCookies.php", content: emitStrapiEncryptCookies() },
  { path: "app/Support/StrapiRateLimits.php", content: emitStrapiRateLimits() },
  { path: "app/Http/Middleware/StrapiCredentials.php", content: emitStrapiCredentials(secured) },
  { path: USERS_PERMISSIONS_MIGRATION_PATH, content: emitUsersPermissionsMigration() },
  { path: SETTINGS_MIGRATION_PATH, content: emitSettingsMigration() },
  { path: "app/Support/StrapiSessions.php", content: emitStrapiSessions() },
  {
    path: "app/Support/StrapiAccountCredentials.php",
    content: accountCredentials(emailChange),
  },
  { path: "app/Http/Controllers/Api/SessionController.php", content: emitSessionController() },
  { path: "app/Http/Controllers/Api/RoleController.php", content: emitRoleController() },
  { path: STRAPI_SERVICES_PATH, content: emitStrapiServices(secured, guests) },
  { path: SESSIONS_MIGRATION_PATH, content: emitSessionsMigration() },
  { path: "app/Support/StrapiProviders.php", content: emitStrapiProviders(defaultRole) },
  { path: "app/Support/StrapiOAuth.php", content: emitStrapiOAuth() },
  { path: "app/Http/Controllers/Api/ConnectController.php", content: emitConnectController() },
  { path: PASSWORDLESS_MIGRATION_PATH, content: emitPasswordlessMigration() },
  ...emitUserResourceFiles(secured, userNavigation, user),
  ...emitUsersPermissionsSettingsPages(secured),
];

/** Strapi's content API tokens, which stand in for a role, and their admin. */
const apiTokenFiles = (
  contentTypes: TokenContentType[],
  fileModel: string | undefined,
): GeneratedFile[] => [
  { path: API_TOKENS_MIGRATION_PATH, content: emitApiTokensMigration() },
  { path: "app/Models/StrapiApiToken.php", content: emitApiTokenModel() },
  {
    path: "app/Support/StrapiApiTokens.php",
    content: emitStrapiApiTokens({ contentTypes, fileModel }),
  },
  { path: "app/Http/Middleware/StrapiApiToken.php", content: emitStrapiApiTokenMiddleware() },
  { path: TOKEN_COMMAND_PATH, content: emitCamisTokenCommand() },
  { path: "app/Http/Middleware/StrapiPublicRoute.php", content: emitStrapiPublicRoute() },
  ...emitApiTokenResourceFiles(),
];

/** Strapi's transfer tokens, the runner routes they open, and their admin. */
const transferTokenFiles = (): GeneratedFile[] => [
  { path: TRANSFER_TOKENS_MIGRATION_PATH, content: emitTransferTokensMigration() },
  { path: "app/Models/StrapiTransferToken.php", content: emitTransferTokenModel() },
  { path: "app/Support/StrapiTransferTokens.php", content: emitStrapiTransferTokens() },
  {
    path: "app/Http/Controllers/Admin/StrapiTransferRunner.php",
    content: emitStrapiTransferRunner(),
  },
  { path: "app/Http/Controllers/Admin/StrapiTransferPush.php", content: emitStrapiTransferPush() },
  { path: "app/Http/Controllers/Admin/StrapiTransferPull.php", content: emitStrapiTransferPull() },
  ...emitTransferTokenResourceFiles(),
];

/** Strapi's webhooks, the events that fire them, and their admin. */
const webhookFiles = (
  contentTypes: WebhookContentType[],
  fileModel: string | undefined,
  secured: boolean,
  emailChange: boolean,
): GeneratedFile[] => [
  { path: WEBHOOKS_MIGRATION_PATH, content: emitWebhooksMigration() },
  { path: "app/Models/StrapiWebhook.php", content: emitWebhookModel() },
  {
    path: "app/Support/StrapiWebhooks.php",
    content: webhooks({ contentTypes, fileModel }, emailChange),
  },
  { path: "app/Models/Concerns/EmitsStrapiEvents.php", content: emitEmitsStrapiEvents() },
  ...emitWebhookResourceFiles(secured),
];

/** The media library: Strapi's files and their upload API, and its admin. */
const mediaLibraryFiles = (
  file: ContentType,
  emitted: ContentType[],
  secured: boolean,
  members: string[],
): GeneratedFile[] => {
  const names = filamentNames(file);
  const adminScoped = members.some((m) => m.includes("function scopeForAdmin("));
  const targets = emitted
    .filter((ct) => mediaFields(ct).length > 0)
    .map((ct) => ({
      uid: `api::${kebab(ct.name)}.${kebab(ct.name)}`,
      model: filamentNames(ct).model,
    }));
  return [
    { path: "app/Support/StrapiUpload.php", content: emitStrapiUpload(names.model) },
    { path: "app/Support/StrapiMimeTypes.php", content: emitStrapiMimeTypes() },
    { path: "app/Models/Concerns/HasMedia.php", content: emitHasMedia() },
    {
      path: `app/Models/${names.model}.php`,
      content: emitFileModel(names.model, members),
    },
    {
      path: `app/Http/Serializers/${names.model}Serializer.php`,
      content: emitFileSerializer(names.model),
    },
    {
      path: "app/Http/Controllers/Api/UploadController.php",
      content: emitUploadController(names.model, targets, secured),
    },
    { path: FILES_MIGRATION_PATH, content: emitFilesMigration() },
    { path: "app/Filament/Support/MediaPicker.php", content: emitMediaPicker(names.model) },
    ...emitFileResourceFiles(names.model, names.resourceDir, names.resourceDir, adminScoped),
    { path: UPLOAD_FOLDERS_MIGRATION_PATH, content: emitUploadFoldersMigration() },
    { path: "app/Models/UploadFolder.php", content: emitUploadFolderModel(names.model) },
    { path: "app/Support/StrapiFolders.php", content: emitStrapiFolders(names.model) },
    ...(secured
      ? [
          {
            path: "app/Policies/UploadFolderPolicy.php",
            content: emitUploadFolderPolicy(file.name),
          },
        ]
      : []),
    ...emitUploadFolderResourceFiles(names.model, names.resourceDir),
  ];
};

/** Strapi's i18n plugin is always installed: its locales and their admin (a plain Filament resource). */
const LOCALE: ContentType = {
  name: "Locale",
  kind: "collection",
  names: { plural: "Locales", collection: "i18n_locales" },
  fields: [
    { type: "string", name: "code", required: true, unique: true },
    { type: "string", name: "name", required: true },
    { type: "boolean", name: "isDefault" },
  ],
};

const localeFiles = (): GeneratedFile[] => [
  { path: "app/Support/StrapiLocales.php", content: emitStrapiLocales() },
  { path: "app/Models/Concerns/HasLocale.php", content: emitHasLocale() },
  { path: "app/Models/Locale.php", content: emitLocaleModel() },
  { path: "app/Http/Controllers/Api/LocaleController.php", content: emitLocaleController() },
  { path: LOCALES_MIGRATION_PATH, content: emitLocalesMigration() },
  ...emitResourceFiles(LOCALE, [], [], [], { navigation: SETTINGS.internationalization }),
];

/** Strapi's Home (the homepage widgets) and Settings › Overview. */
const homeFiles = (input: StrapiApiInput, secured: boolean): GeneratedFile[] => {
  const { doc, emitted } = input;
  const versioned = input.versioned ?? new Set<string>();
  const localized = input.localized ?? new Set<string>();
  const userType = doc.contentTypes.find((ct) => ct.builtin === "user");
  const types: HomepageType[] = [
    ...emitted.map((ct) => {
      const names = filamentNames(ct);
      const main = mainFieldName(ct);
      return {
        uid: `api::${kebab(ct.name)}.${kebab(ct.name)}`,
        model: `App\\Models\\${names.model}`,
        resource: `App\\Filament\\Resources\\${names.resourceDir}\\${names.resourceClass}`,
        displayName: strapiNames(ct).displayName,
        mainField: main === undefined ? "id" : snakeColumn(main),
        read: permissionKey(ct.name, "read"),
        draftAndPublish: versioned.has(ct.name),
        localized: localized.has(ct.name),
      };
    }),
    {
      uid: "plugin::users-permissions.user",
      model: "App\\Models\\User",
      resource: "App\\Filament\\Resources\\Users\\UserResource",
      displayName: USER_DISPLAY_NAME,
      mainField: "username",
      read: permissionKey(userType?.name ?? "User", "read"),
      draftAndPublish: false,
      localized: false,
    },
  ].sort((a, b) => a.displayName.localeCompare(b.displayName, "en") || a.uid.localeCompare(b.uid));
  return [
    {
      path: STRAPI_HOMEPAGE_PATH,
      content: emitStrapiHomepage({
        types,
        secured,
        adminRoles: input.bundle.roles.filter((r) => r.admin === true).map((r) => r.name),
        componentCategories: new Set(doc.components.map((c) => componentUid(c).split(".")[0])).size,
        fileModel: input.media === undefined ? undefined : filamentNames(input.media).model,
      }),
    },
    ...emitHomepageWidgets(),
    { path: SETTINGS_OVERVIEW_PAGE_PATH, content: emitSettingsOverviewPage(secured) },
  ];
};
