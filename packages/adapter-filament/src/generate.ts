import { filamentTextLengthGaps } from "./text-columns";
import { filamentStringLengthGaps } from "./string-columns";
import { filamentTextDefaultGaps } from "./text-defaults";
import { softDeletePlan } from "./soft-delete";
import {
  buildManifest,
  builtinUserGaps,
  columnField,
  expandComponents,
  createOnlyFieldGaps,
  fieldEditorGaps,
  jsonMaxBytesGaps,
  mediaMimeTypesGaps,
  privateFieldGaps,
  emailChangeGap,
  signUpGap,
  emailChangeSettings,
  emailChangeWithoutRolesGap,
  withEmailChange,
  type GenerateAdapter,
  type GeneratedFile,
  type GenerationResult,
  manyToManyTables,
  relationKeyGaps,
  sharedLinkGaps,
  tableClashGaps,
} from "@camis/adapter-kernel";
import { normalize } from "@camis/ir-core";
import { strapiNames } from "@camis/strapi-schema";
import { EMAIL_CHANGE_TYPE, type CapabilityGap } from "@camis/ir-schema";
import { CUSTOM_FIELD_REGISTRATIONS_PATH, emitCustomFields } from "./custom-fields";
import { emitInverseLinks } from "./inverse-links";
import { aiFieldContentTypes, aiProviderFile, emitAiObserver, hasAiField } from "./ai";
import {
  childMigrationFilename,
  childRelationMethod,
  childTableEmit,
  childWithoutUniqueIndex,
  childTablesWithin,
  emitChildMigration,
  camelPath,
  emitChildModel,
  linksFilesWithin,
  relationPickers,
  repeaterComponent,
  type ChildTableEmit,
  withoutUniqueIndex,
} from "./components";
import {
  componentPivotMigrationFilename,
  componentRelationMethod,
  componentRelationPicker,
  componentRelations,
  emitComponentPivotMigration,
  type ComponentPivot,
} from "./component-relations";
import { apiCustomSeed, emitApiController, emitApiRoutes } from "./api";
import { emitBlocksFiles, hasBlocksFields } from "./blocks";
import { emitJsonEditorFiles, hasJsonFields } from "./json-editor";
import { jsonCastFiles } from "./json-cast";
import { trimmedTextFiles } from "./trimmed-text";
import { deployFile } from "./deploy";
import { publicHtaccessFile } from "./htaccess";
import { emitField, isSupportedField, type FieldEmit } from "./fields";
import { accountAddressesFile } from "./account-addresses";
import { accountLimitsFile } from "./account-limits";
import { accountRowFile } from "./account-row";
import { failedQueriesFile } from "./failed-queries";
import { emitHookFiles, hasAccountHooks } from "./hooks/emit";
import { emitRouteHookFiles } from "./hooks/route-hooks";
import { emitScheduleFiles } from "./hooks/schedules";
import { userColumnsOf, userFieldsOf } from "./builtin-user";
import { patternGaps } from "./patterns";
import { emitPermissions } from "./permissions/emit";
import { projectFilamentPermissions, writtenChecks } from "./permissions/project";
import { laravelApiConditionGaps } from "./laravel-api-conditions";
import { guardedModel, guardsDependentsFiles, onDeleteGaps, onDeleteNotices } from "./on-delete";
import {
  emitForeignKeysMigration,
  emitMigration,
  emitPivotMigration,
  foreignKeysMigrationFilename,
  migrationFilename,
  ownPivotMigrationFilename,
  pivotMigrationFilename,
} from "./migration";
import { migrationOrder } from "./migration-order";
import { emitModel } from "./model";
import { filamentNames, snake, snakeColumn } from "./names";
import {
  constrainedColumn,
  oneToManyKeyColumn,
  resolveRelations,
  type ForeignKeyColumn,
} from "./relations";
import { filamentReservedNameGaps } from "./reserved-names";
import { decimalDigitsFiles, filamentDecimalGaps } from "./decimals";
import { emitResourceFiles } from "./resource";
import { draftPublishPlan } from "./strapi-api/core/draft-publish";
import { guestsPlan } from "./strapi-api/core/guests";
import { publicActionsPlan } from "./strapi-api/core/public-actions";
import { endpointsPlan } from "./hooks/endpoints";
import { localizationPlan, sharedAcrossLocalesMethod } from "./strapi-api/i18n/localization";
import {
  mediaFileTypes,
  mediaComponentsConstant,
  mediaFields,
  mediaPlan,
} from "./strapi-api/upload/media";
import { mediaRelationMethod } from "./strapi-api/upload/media-runtime";
import { contentManagerSorts, USER_DISPLAY_NAME } from "./strapi-api/admin/admin-navigation";
import {
  authServiceProvider,
  emailChangeDeploy,
  emailChangeMigrations,
  goingWithAccount,
} from "./strapi-api/users-permissions/email-change";
import { adminScopedTypes, emitStrapiApi } from "./strapi-api/emit";
import { emitAdminPickable } from "./strapi-api/core/admin-pickable";
import { emitMorphTableMigration, morphColumns, morphPlan } from "./strapi-api/core/morphs";
import { linkOrdersConstant } from "./strapi-api/core/link-order";
import { emitStrapiStorage } from "./strapi-api/storage/emit";
import { emitAdminAccessFiles } from "./admin-access";
import { embedFiles, embedGaps } from "./embed";
import { embedTestFiles } from "./embed-tests";
import { actionFiles } from "./admin-actions";
import { contentManagerListGaps, listFiles, listPathGaps } from "./admin-lists";
import { detailFiles, pageFiles } from "./admin-pages";
import { hostEnumGaps, panelFieldFiles } from "./panel-fields";
import { modelTraitGaps, projectTraits } from "./model-traits";
import { zoneBuilder } from "./strapi-api/content-manager/zones-admin";
import { prohibitedCloningFields } from "./strapi-api/content-manager/content-manager";

export const filamentAdapter: GenerateAdapter = {
  target: "filament",
  generate: (written, options): GenerationResult => {
    const apiStyle = options.apiStyle ?? "laravel";
    const requestedStorage = options.storageLayout ?? "laravel";
    // The Strapi storage layout is inseparable from the Strapi API style: its controllers,
    // serializers and link-table writers are the strapi-api emitters. The CLI already rejects the
    // combination; this is the adapter-level guard, and it downgrades rather than throwing so a
    // misconfigured build still produces a working app plus a report saying what was ignored.
    const storage =
      requestedStorage === "strapi" && apiStyle !== "strapi" ? "laravel" : requestedStorage;
    // A Strapi API style app has Strapi's accounts; on Strapi's own tables the Strapi app serves the
    // flow, and this one reads its rows, stamp and all.
    const ir =
      apiStyle === "strapi" ? withEmailChange(written, { stamp: storage === "strapi" }) : written;
    const emailChange =
      apiStyle === "strapi" && storage === "laravel" ? emailChangeSettings(written) : undefined;
    const normalized = normalize(ir.document);
    const draftPublish = draftPublishPlan(normalized, apiStyle, storage);
    const versioned = draftPublish.versioned;
    const localization = localizationPlan(normalized, apiStyle, storage);
    const localized = localization.localized;
    // Every emitter below reads the document without its polymorphic relations, which only the
    // Strapi API's own emitters serve, from the plan.
    const morphs = morphPlan(normalized, apiStyle, storage, {
      versioned,
      localized,
    });
    const doc = morphs.doc;
    const media = mediaPlan({ ...ir, document: doc }, apiStyle, storage);
    const fileModel = media.file === undefined ? undefined : filamentNames(media.file).model;
    const embed = options.embed;
    const planned = guestsPlan(ir.roles, apiStyle, storage);
    // An embedded panel serves no content API, so nobody reaches it without signing in.
    const guests = embed === undefined && planned.guests;
    const guestGaps = planned.gaps;
    // Only an app of camis's own serves the Laravel API style's content API.
    const laravelApi = apiStyle === "laravel" && embed === undefined;
    // The tables a relation's keys and links are kept in are camis's to name only where it makes them.
    const ownTables = storage === "laravel" && embed === undefined;
    const publicActions = publicActionsPlan(doc, apiStyle, storage);
    const softDelete = softDeletePlan(
      doc,
      storage,
      (name) => versioned.has(name) || localized.has(name),
    );
    const endpoints = endpointsPlan(doc, apiStyle, storage);
    // The Strapi API style over Laravel storage lists an admin role's conditional reads through
    // forAdmin, and offers them so in every admin picker.
    const adminScoped =
      apiStyle === "strapi" && storage !== "strapi"
        ? adminScopedTypes(doc, ir.roles)
        : new Set<string>();
    const rel = resolveRelations(
      doc,
      versioned,
      localized,
      apiStyle === "strapi" && storage !== "strapi",
      adminScoped,
      softDelete.soft,
    );
    if (emailChange !== undefined)
      rel.fkColumns.set(
        EMAIL_CHANGE_TYPE,
        goingWithAccount(rel.fkColumns.get(EMAIL_CHANGE_TYPE) ?? []),
      );
    const hooks = emitHookFiles(doc);
    const routeHooks = emitRouteHookFiles(doc, apiStyle === "strapi");
    const files: GeneratedFile[] =
      storage === "strapi"
        ? []
        : [
            ...emitCustomFields(doc, apiStyle === "strapi"),
            ...emitInverseLinks(rel.inverseHolders.size > 0),
            ...emitAdminPickable(adminScoped),
          ];
    const linkTables = manyToManyTables(doc, snake);
    const tableOf = (type: string): string =>
      filamentNames(doc.contentTypes.find((ct) => ct.name === type)!).table;
    const gaps: CapabilityGap[] = [
      ...softDelete.gaps,
      ...filamentReservedNameGaps(normalized, apiStyle, storage, fileModel !== undefined),
      ...draftPublish.gaps,
      ...localization.gaps,
      ...morphs.gaps,
      ...media.gaps,
      ...guestGaps,
      ...publicActions.gaps,
      ...endpoints.gaps,
      ...(options.modelTraits === undefined ? [] : modelTraitGaps(doc, options.modelTraits)),
      ...(apiStyle === "strapi"
        ? emailChangeWithoutRolesGap(written)
        : emailChangeGap(
            written.document,
            "the Laravel API style has no accounts that sign in over its API",
          )),
      ...(apiStyle !== "strapi"
        ? signUpGap(
            written.document,
            "the Laravel API style has no accounts that sign up over its API",
          )
        : storage === "strapi"
          ? signUpGap(
              written.document,
              "on Strapi's storage layout the sign-up routes are Strapi's",
            )
          : []),
      ...(storage === "strapi"
        ? fieldEditorGaps(doc, "the Filament admin")
        : fieldEditorGaps(doc, "the Filament admin", CUSTOM_FIELD_REGISTRATIONS_PATH)),
      // The Strapi API style keeps private fields out of its answers; the Laravel one cannot.
      ...(laravelApi ? privateFieldGaps(doc, "the Laravel API style") : []),
      ...(laravelApi ? laravelApiConditionGaps(doc, ir.roles) : []),
      ...(!laravelApi
        ? []
        : mediaMimeTypesGaps(
            doc,
            "the Laravel API style's API takes a stored file's path as text, which it does not check (the admin's upload does)",
          )),
      ...(apiStyle === "strapi" && storage !== "strapi"
        ? createOnlyFieldGaps(doc, "the MCP server's update tool takes a new value for it")
        : []),
      ...(ownTables
        ? relationKeyGaps(
            doc,
            {
              toOne: (f) => `${snakeColumn(f.name)}_id`,
              oneToMany: oneToManyKeyColumn,
            },
            {
              // The IR lets no relation name the other built-in type, the media library's files.
              types: new Map(
                doc.contentTypes.flatMap((ct) =>
                  ct.builtin === "user" ? [[ct.name, userColumnsOf(apiStyle)] as const] : [],
                ),
              ),
              addColumn: (column, holder, names) =>
                `add it in a migration of your own under protected/database/migrations, Schema::table('${tableOf(holder)}', fn (Blueprint $table) => $table->foreignId('${column}')->nullable()->constrained('${tableOf(names)}')->nullOnDelete());`,
            },
          )
        : []),
      ...(ownTables ? sharedLinkGaps(linkTables) : []),
      ...onDeleteGaps(doc, storage, (type) => versioned.has(type) || localized.has(type)),
      ...jsonMaxBytesGaps(
        doc,
        apiStyle === "strapi"
          ? "the Filament admin's form takes a longer value"
          : "the Laravel API style and the Filament admin's form take a longer value",
      ),
      ...builtinUserGaps(normalized, "the Filament target", userFieldsOf(apiStyle)),
      ...patternGaps(doc),
      ...filamentDecimalGaps(doc, apiStyle, storage),
      ...filamentTextLengthGaps(doc, storage),
      ...filamentStringLengthGaps(doc, storage),
      ...filamentTextDefaultGaps(doc, storage),
    ];
    if (storage !== requestedStorage) {
      gaps.push({
        feature: "storageLayoutRequiresStrapiApi",
        location: {},
        severity: "error",
        message:
          'storageLayout "strapi" requires apiStyle "strapi"; the laravel storage layout was ' +
          "generated instead.",
      });
    }

    const aiObservedModels = new Set<string>();
    const aiGenFiles: GeneratedFile[] = [];
    const aiGaps: CapabilityGap[] = [];
    if (hasAiField(doc)) {
      aiGenFiles.push(aiProviderFile());
      for (const ct of aiFieldContentTypes(doc)) {
        if (hooks.observedModels.has(ct.name)) {
          aiGaps.push({
            feature: "aiHookCollision",
            location: { contentType: ct.name },
            severity: "downgrade",
            message: `"${ct.name}" has both a hook and an AI field; both target the model observer. The hook observer wins; AI generation is not wired for this type.`,
          });
          continue;
        }
        aiObservedModels.add(ct.name);
        aiGenFiles.push({
          path: `app/Observers/${filamentNames(ct).model}Observer.php`,
          content: emitAiObserver(ct),
        });
      }
    }

    // Builtin content types (the target's native user model) map onto the stock Laravel
    // User/users table; the host app owns those files, so nothing is emitted for them.
    const emitted = doc.contentTypes.filter((ct) => ct.builtin === undefined);
    // What the types' admin lists cannot say; an embedded panel's relations are the host model's.
    const listGaps: CapabilityGap[] =
      embed === undefined
        ? emitted.flatMap((ct) => [
            ...listPathGaps(ct, doc),
            ...(apiStyle === "strapi" ? contentManagerListGaps(ct) : []),
          ])
        : [];
    // The Strapi storage layout emits no migrations (`emitStrapiStorage` owns its own schema),
    // so ordering create-table migrations only matters on the laravel storage layout.
    const { order: migrationTypeOrder, deferred } =
      storage === "strapi" ? { order: emitted, deferred: [] } : migrationOrder(doc, emitted);
    const isDeferred = (owner: string, key: ForeignKeyColumn): boolean =>
      deferred.some((d) => d.table === owner && d.references === key.references);
    const migrationOrdinal = new Map(migrationTypeOrder.map((ct, i) => [ct.name, i + 1]));
    // The Strapi storage layout emits its own models, so the observer registration that
    // `emitModel` writes on the Laravel layout has to travel with the input; `emitStrapiApi`
    // ignores it, because on that layout `emitModel` still owns the model.
    // The Filament admin is laid out as Strapi's wherever it serves Strapi's API over its own tables.
    const contentManager =
      apiStyle === "strapi" && storage !== "strapi"
        ? contentManagerSorts([
            ...emitted.map((ct) => strapiNames(ct).displayName),
            USER_DISPLAY_NAME,
          ])
        : undefined;
    const strapiInput = {
      doc,
      contentManager,
      bundle: ir,
      written: written.document,
      emailChange,
      emitted,
      fkNames: rel.fkNames,
      fkColumns: storage === "strapi" ? undefined : rel.fkColumns,
      versioned,
      localized,
      media: media.file,
      alwaysPopulateComponents: options.alwaysPopulateComponents === true,
      graphql: options.graphql === true,
      documentation: options.documentation === true,
      projectName: options.projectName,
      guests,
      publicActions: publicActions.open,
      endpoints: endpoints.served,
      observedModels: new Set([...hooks.observedModels, ...aiObservedModels]),
      routeHooked: routeHooks.hooked,
      morphs,
    };
    if (options.graphql === true && (apiStyle !== "strapi" || storage === "strapi")) {
      gaps.push({
        feature: "graphql",
        location: {},
        severity: "downgrade",
        message:
          "GraphQL is served on the Strapi API style over Laravel storage only; this project generates none.",
      });
    }
    if (options.documentation === true && (apiStyle !== "strapi" || storage === "strapi")) {
      gaps.push({
        feature: "documentation",
        location: {},
        severity: "downgrade",
        message:
          "The OpenAPI document and /documentation are served on the Strapi API style over Laravel storage only; this project generates neither.",
      });
    }
    const strapi =
      apiStyle === "strapi"
        ? storage === "strapi"
          ? emitStrapiStorage(strapiInput)
          : emitStrapiApi(strapiInput)
        : undefined;
    // The admin's create and edit pages check again, on the entry as written, what the policies do.
    const writePolicies = projectFilamentPermissions(doc, ir.roles).policies;
    const children: { ct: (typeof emitted)[number]; child: ChildTableEmit }[] = [];
    const componentPivots: ComponentPivot[] = [];
    // Constraints on an entry's own component relation keys, added once every table exists.
    const componentKeys = new Map<string, ForeignKeyColumn[]>();
    // The Strapi API style over Laravel storage keeps what Strapi's components hold all the way
    // down: relations inside them, and repeatables inside their items.
    const deepComponents = apiStyle === "strapi" && storage !== "strapi";
    emitted.forEach((ct) => {
      for (const f of ct.fields) {
        if (f.type === "relation" || f.type === "component") continue;
        // The Strapi API style keeps a dynamic zone as one child table per member component.
        if (f.type === "dynamicZone" && apiStyle === "strapi") continue;
        if (!isSupportedField(f.type)) {
          gaps.push({
            feature: f.type,
            location: { contentType: ct.name, field: f.name },
            severity: "downgrade",
            message: `field type "${f.type}" is not supported by the Filament target`,
          });
        }
      }
      const expansion = expandComponents(
        doc,
        ct,
        deepComponents ? { componentRelations: true, nestedTables: true } : {},
      );
      gaps.push(...expansion.gaps);
      // On the Strapi storage layout the schema, the admin panel and the models are Strapi's:
      // `emitStrapiStorage` owns every per-content-type file, so nothing below applies.
      if (storage === "strapi") return;
      // A shared embedded column is NOT NULL only when the component is always present;
      // `s.field.required` alone still speaks for validation, not for the column.
      // With a media library an embedded component's media field is a link from the entry, by its
      // path, not a column.
      const embeddedMedia = expansion.scalars.filter(
        (s) => fileModel !== undefined && s.field.type === "media",
      );
      // The Strapi API style's validator checks a component's unique fields as Strapi does.
      const indexed = (emit: FieldEmit): FieldEmit =>
        apiStyle === "strapi" ? withoutUniqueIndex(emit) : emit;
      const indexedChild = (child: ChildTableEmit): ChildTableEmit =>
        apiStyle === "strapi" ? childWithoutUniqueIndex(child) : child;
      const embeddedEmits = expansion.scalars
        .filter((s) => !embeddedMedia.includes(s))
        .map((s) => indexed(emitField(columnField(s), s.path.map(snakeColumn).join("_"))));
      const context = deepComponents ? { doc } : undefined;
      const ctChildren = expansion.tables.map((t) =>
        indexedChild(childTableEmit(ct, t, fileModel !== undefined, context)),
      );
      const zoneChildren =
        apiStyle === "strapi"
          ? expansion.zones.flatMap((z) =>
              z.members.map(
                (m): ChildTableEmit => ({
                  ...indexedChild(childTableEmit(ct, m.table, fileModel !== undefined, context)),
                  ordered: true,
                }),
              ),
            )
          : [];
      const allChildren = [...ctChildren, ...zoneChildren].flatMap(childTablesWithin);
      allChildren.forEach((child) => children.push({ ct, child }));
      const names = filamentNames(ct);
      const ownRelations = deepComponents
        ? componentRelations(doc, names.table, `${snake(ct.name)}_id`, expansion.relations)
        : [];
      componentPivots.push(
        ...[...allChildren.flatMap((c) => c.relations), ...ownRelations].flatMap((r) =>
          r.pivot === null ? [] : [r.pivot],
        ),
      );
      const ownKeys = ownRelations.flatMap((r) => (r.foreignKey === null ? [] : [r.foreignKey]));
      if (ownKeys.length > 0) componentKeys.set(ct.name, ownKeys);
      const pickers = relationPickers(ct, versioned, localized, adminScoped);
      const linkOrders = strapi?.linkOrders?.get(ct.name);
      const guarded = guardedModel(doc, ct.name);
      // With a media library a media field is a link to its files, not a column; a dynamic zone
      // lives in its members' tables.
      const mediaOf = fileModel === undefined ? [] : mediaFields(ct);
      const mediaItems = [...ctChildren, ...zoneChildren]
        .filter(linksFilesWithin)
        .map((c) => c.relationName);
      const columns = {
        ...ct,
        fields: ct.fields.filter(
          (f) =>
            !(f.type === "media" && mediaOf.length > 0) &&
            !(f.type === "dynamicZone" && apiStyle === "strapi"),
        ),
      };
      const camisTraits = [
        ...(apiStyle === "strapi"
          ? [
              "App\\Models\\Concerns\\EmitsStrapiEvents",
              "App\\Models\\Concerns\\HasDocumentId",
              "App\\Models\\Concerns\\HasCreatorFields",
              "App\\Models\\Concerns\\HasMillisecondTimestamps",
            ]
          : []),
        ...(versioned.has(ct.name) ? ["App\\Models\\Concerns\\HasDraftAndPublish"] : []),
        ...(localized.has(ct.name) ? ["App\\Models\\Concerns\\HasLocale"] : []),
        ...(mediaOf.length > 0 || mediaItems.length > 0 || embeddedMedia.length > 0
          ? ["App\\Models\\Concerns\\HasMedia"]
          : []),
        ...(linkOrders === undefined ? [] : ["App\\Models\\Concerns\\HasLinkOrder"]),
        ...(guarded === undefined ? [] : [guarded.trait]),
        ...(softDelete.soft.has(ct.name) ? ["Illuminate\\Database\\Eloquent\\SoftDeletes"] : []),
      ];
      const own = projectTraits(ct.name, options.modelTraits, camisTraits);
      gaps.push(...own.gaps);
      files.push({
        path: `app/Models/${names.model}.php`,
        content: emitModel(
          columns,
          [
            ...(rel.methods.get(ct.name) ?? []),
            ...(morphs.inverses.get(ct.name) ?? []).map((i) => i.method),
            ...[...ctChildren, ...zoneChildren].map(childRelationMethod),
            ...ownRelations.map(componentRelationMethod),
          ],
          hooks.observedModels.has(ct.name) || aiObservedModels.has(ct.name),
          embeddedEmits,
          [...(rel.fkNames.get(ct.name) ?? []), ...ownKeys.map((k) => k.column)],
          strapi?.scopeMethods.get(ct.name) !== undefined
            ? [strapi.scopeMethods.get(ct.name)!]
            : [],
          [...camisTraits, ...own.traits],
          [
            ...(guarded === undefined ? [] : [guarded.member]),
            ...(linkOrders === undefined ? [] : [linkOrdersConstant(linkOrders)]),
            ...(localized.has(ct.name) ? [sharedAcrossLocalesMethod(ct)] : []),
            ...mediaOf.map((f) => mediaRelationMethod(f.name, f.name, fileModel)),
            ...embeddedMedia.map((s) =>
              mediaRelationMethod(s.path.join("."), camelPath(s.path), fileModel),
            ),
            ...(mediaItems.length > 0 ? [mediaComponentsConstant(mediaItems)] : []),
          ],
        ),
      });
      const migration: GeneratedFile = {
        path: migrationFilename(ct, migrationOrdinal.get(ct.name)!),
        content: emitMigration(
          columns,
          [
            ...(rel.fkColumns.get(ct.name) ?? []).map((k) =>
              isDeferred(ct.name, k) ? k.definition : constrainedColumn(k),
            ),
            // Constrained once every table exists: the target's may come later.
            ...ownKeys.map((k) => k.definition),
            ...morphColumns(morphs.owners.get(ct.name) ?? []),
          ],
          embeddedEmits,
          {
            documentId: apiStyle === "strapi",
            draftPublish: versioned.has(ct.name),
            localized: localized.has(ct.name),
            creatorFields: apiStyle === "strapi",
            milliseconds: apiStyle === "strapi",
            softDelete: softDelete.soft.has(ct.name),
          },
        ),
      };
      files.push(
        ...(emailChange !== undefined && ct.name === EMAIL_CHANGE_TYPE
          ? emailChangeMigrations(migration)
          : [migration]),
      );
      files.push(
        ...emitResourceFiles(
          columns,
          [
            ...(rel.formFields.get(ct.name) ?? []),
            ...ownRelations.map((r) => componentRelationPicker(r, pickers, pickers.locale(0))),
          ],
          embeddedEmits,
          [
            ...ctChildren.map((c) =>
              repeaterComponent(
                c,
                pickers,
                1,
                contentManager === undefined ? undefined : doc.components,
              ),
            ),
            ...(apiStyle === "strapi"
              ? expansion.zones.map((z) =>
                  zoneBuilder(ct, z, fileModel !== undefined, context, pickers),
                )
              : []),
          ],
          {
            versioned: versioned.has(ct.name),
            localized: localized.has(ct.name),
            secured: ir.roles.length > 0,
            adminScoped: strapi?.adminScoped?.has(ct.name) === true,
            writtenChecks: writtenChecks(writePolicies, ct.name),
            transactional: rel.inverseHolders.has(ct.name),
            embed: embed !== undefined,
            gaps: listGaps,
            media: [
              ...mediaOf.map((f) => ({
                field: f.name,
                multiple: f.multiple === true,
                ...mediaFileTypes(f),
              })),
              ...embeddedMedia.map((s) => ({
                field: camelPath(s.path),
                multiple: s.field.type === "media" && s.field.multiple === true,
                ...mediaFileTypes(s.field),
                path: s.path,
              })),
            ],
            ...(contentManager === undefined
              ? {}
              : {
                  contentManager: {
                    fields: ct.fields,
                    relations: rel.adminRelations.get(ct.name) ?? [],
                    componentRelationPaths: ownRelations.map((r) => r.path),
                    extraPaths: expansion.scalars
                      .filter((s) => !embeddedMedia.includes(s))
                      .map((s) => s.path),
                    repeaterPaths: [
                      ...expansion.tables.map((t) => t.path),
                      ...(apiStyle === "strapi" ? expansion.zones.map((z) => [z.name]) : []),
                    ],
                    components: doc.components,
                    prohibited: prohibitedCloningFields(doc, ct),
                  },
                }),
            ...(contentManager === undefined
              ? {}
              : {
                  navigation: {
                    group: ct.kind === "single" ? "SingleTypes" : "CollectionTypes",
                    label: strapiNames(ct).displayName,
                    sort: contentManager.get(strapiNames(ct).displayName)!,
                  },
                }),
          },
        ),
      );
      allChildren.forEach((child) => {
        files.push({
          path: `app/Models/${child.model}.php`,
          content: emitChildModel(child, fileModel, apiStyle === "strapi"),
        });
      });
      if (apiStyle === "laravel") {
        // A field the server alone writes is never taken from a request.
        const ownEmits = ct.fields
          .filter((f) => f.type !== "relation" && f.type !== "component" && f.writable !== false)
          .map((f) => emitField(f));
        files.push({
          path: `app/Http/Controllers/Api/${names.model}ApiController.php`,
          content: emitApiController(
            ct,
            [
              ...ownEmits.map((e) => e.column),
              ...embeddedEmits.map((e) => e.column),
              ...(rel.fkNames.get(ct.name) ?? []),
            ],
            {
              secured: ir.roles.length > 0,
              createOnly: ct.fields
                .filter((f) => f.writable === "create")
                .map((f) => snakeColumn(f.name)),
              decimals: [...ownEmits, ...embeddedEmits].flatMap((e) =>
                e.decimalDigits === undefined ? [] : [{ column: e.column, ...e.decimalDigits }],
              ),
              lengths: [...ownEmits, ...embeddedEmits].flatMap((e) =>
                e.maxLength === undefined ? [] : [{ column: e.column, maxLength: e.maxLength }],
              ),
            },
          ),
        });
      }
    });

    if (strapi) {
      files.push(...strapi.files);
      gaps.push(...strapi.gaps);
    } else {
      files.push({
        path: "routes/api.php",
        content: emitApiRoutes(emitted, {
          secured: ir.roles.length > 0,
          hooked: routeHooks.hooked,
        }),
      });
    }
    files.push(apiCustomSeed());
    files.push(...decimalDigitsFiles(doc, files));
    // Edited in the admin, which the Strapi storage layout does not have.
    if (storage !== "strapi" && hasBlocksFields(doc)) {
      files.push(...emitBlocksFiles(fileModel !== undefined));
    }
    if (storage !== "strapi" && hasJsonFields(doc)) files.push(...emitJsonEditorFiles());
    files.push(...jsonCastFiles(doc), ...trimmedTextFiles(doc));
    if (storage !== "strapi") {
      const admin = emitAdminAccessFiles(
        ir.roles,
        emailChange === undefined ? undefined : authServiceProvider,
      );
      files.push(...admin.files);
      gaps.push(...admin.gaps);
    }

    // Pivot and child tables are Strapi's `_lnk` and component tables on the Strapi layout, so
    // there is nothing here to migrate.
    if (storage !== "strapi") {
      if (ownTables) {
        gaps.push(
          ...tableClashGaps(
            linkTables,
            new Map([
              ...doc.contentTypes.map((ct) => [filamentNames(ct).table, `"${ct.name}"`] as const),
              ...children.map(({ child }) => [child.table, "a component"] as const),
              ...componentPivots.map((p) => [p.table, "a component's relation"] as const),
            ]),
          ),
        );
      }
      const plainPivots = rel.pivots.filter((p) => p.own !== true);
      files.push(
        ...rel.pivots
          .filter((p) => p.own === true)
          .map((p) => ({ path: ownPivotMigrationFilename(p), content: emitPivotMigration(p) })),
      );
      plainPivots
        .sort((a, b) => a.table.localeCompare(b.table))
        .forEach((p, j) => {
          files.push({
            path: pivotMigrationFilename(p, emitted.length + 1 + j),
            content: emitPivotMigration(p),
          });
        });

      [...children]
        .sort((a, b) => a.child.table.localeCompare(b.child.table))
        .forEach(({ child }, k) => {
          files.push({
            path: childMigrationFilename(child, emitted.length + plainPivots.length + 1 + k),
            content: emitChildMigration(child, apiStyle === "strapi"),
          });
        });

      // After the child tables, which a link from an item's component names.
      const afterChildren = emitted.length + plainPivots.length + children.length;
      [...componentPivots]
        .sort((a, b) => a.table.localeCompare(b.table))
        .forEach((p, k) => {
          files.push({
            path: componentPivotMigrationFilename(p, afterChildren + 1 + k),
            content: emitComponentPivotMigration(p),
          });
        });

      // A polymorphic relation's link table names its owner's table only.
      const morphTables = migrationTypeOrder.flatMap((ct) =>
        (morphs.owners.get(ct.name) ?? []).flatMap((m) =>
          m.kind === "morphToMany" ? [{ m, table: filamentNames(ct).table }] : [],
        ),
      );
      const afterPivots = afterChildren + componentPivots.length;
      morphTables.forEach(({ m, table }, k) => {
        files.push({
          path: `database/migrations/0001_01_02_${String(afterPivots + 1 + k).padStart(6, "0")}_create_${m.table}_table.php`,
          content: emitMorphTableMigration(m, table),
        });
      });

      const afterTables = afterPivots + morphTables.length;
      migrationTypeOrder
        .map((ct) => ({
          ct,
          keys: [
            ...(rel.fkColumns.get(ct.name) ?? []).filter((k) => isDeferred(ct.name, k)),
            ...(componentKeys.get(ct.name) ?? []),
          ],
        }))
        .filter(({ keys }) => keys.length > 0)
        .forEach(({ ct, keys }, i) => {
          files.push({
            path: foreignKeysMigrationFilename(ct, afterTables + 1 + i),
            content: emitForeignKeysMigration(ct, keys),
          });
        });
    }

    const adminPages = pageFiles(
      doc.pages ?? [],
      doc.widgets ?? [],
      embed,
      ir.roles.filter((r) => r.admin === true).map((r) => r.name),
    );
    const perm = emitPermissions(
      doc,
      ir.roles,
      storage,
      guests,
      apiStyle === "strapi" && storage !== "strapi",
      apiStyle === "strapi" && storage !== "strapi",
      embed !== undefined,
    );
    const allFiles = [
      ...files,
      ...hooks.files,
      ...routeHooks.files,
      ...emitScheduleFiles(doc),
      ...perm.files,
      ...panelFieldFiles(emitted, embed !== undefined),
      ...actionFiles(
        emitted,
        (doc.pages ?? []).flatMap((p) => p.actions ?? []),
      ),
      ...emitted.flatMap((ct) =>
        detailFiles(ct, doc.contentTypes, ir.roles.length > 0, embed !== undefined),
      ),
      ...adminPages,
      ...listFiles(emitted),
      ...aiGenFiles,
      publicHtaccessFile(),
      failedQueriesFile(),
      ...(apiStyle === "strapi"
        ? [accountAddressesFile(), accountLimitsFile(), accountRowFile()]
        : []),
      ...guardsDependentsFiles(doc),
      deployFile(storage, {
        graphql: options.graphql === true && apiStyle === "strapi" && storage !== "strapi",
        documentation:
          options.documentation === true && apiStyle === "strapi" && storage !== "strapi",
        transfer: apiStyle === "strapi" && storage !== "strapi",
        schedules: (doc.schedules ?? []).length > 0,
        mcp: apiStyle === "strapi" && storage !== "strapi" && ir.roles.length > 0,
        cors: apiStyle === "strapi",
        sessions: apiStyle === "strapi" && storage !== "strapi",
        accountHooks: hasAccountHooks(doc, hooks.observedModels),
        emailChange: emailChange === undefined ? undefined : emailChangeDeploy(emailChange.minutes),
        endpoints: endpoints.served,
        upserts:
          apiStyle === "strapi" &&
          doc.contentTypes.some((ct) => ct.options?.upsertBy !== undefined),
        apiTokens: apiStyle === "strapi" && storage !== "strapi" && ir.roles.length > 0,
        selfRelations:
          storage === "strapi"
            ? []
            : [...linkTables].flatMap(([name, link]) =>
                link.own ? [[name, link.table] as const] : [],
              ),
      }),
    ];
    if (embed !== undefined) {
      const panel = embedFiles(allFiles, embed, ir.roles, [
        ...adminPages,
        ...embedTestFiles(embed, emitted, doc.pages ?? [], ir.roles),
      ]);
      const embedded = [
        ...gaps,
        ...perm.gaps,
        ...aiGaps,
        ...embedGaps(doc, ir.roles, { apiStyle, storage }),
        ...listGaps,
      ];
      if (rel.inverseHolders.size > 0) {
        embedded.push({
          feature: "embedInverseRelation",
          location: {},
          severity: "error",
          message:
            "a relation picked on the side that holds no key writes through support files an embedded panel does not write",
        });
      }
      return {
        files: panel.files,
        manifest: buildManifest(panel.files),
        gaps: { target: "filament", gaps: embedded },
        notices: panel.notices,
      };
    }
    const notices = onDeleteNotices(doc, storage);
    return {
      files: allFiles,
      manifest: buildManifest(allFiles),
      gaps: {
        target: "filament",
        gaps: [
          ...gaps,
          ...hooks.gaps,
          ...perm.gaps,
          ...aiGaps,
          ...hostEnumGaps(emitted),
          ...listGaps,
        ],
      },
      ...(notices.length > 0 ? { notices } : {}),
    };
  },
};
