import type { StorageLayout } from "@camis/adapter-kernel";
import type { ContentType } from "@camis/ir-schema";
import { PHP_MARKER } from "../../hooks/names";
import { snakeColumn } from "../../names";
import {
  authLine,
  createCheck,
  madeCheck,
  NESTED_STMT,
  routeKey,
  trimmedKey,
  STMT,
  validate,
} from "./controller-shared";
import { strapiControllerParts } from "../storage/controller-storage";
import type { ControllerLink } from "../storage/names";
import { itemsLinkAnything } from "./items-runtime";
import { writesJson } from "./serializer";
import type { WireShape } from "./wire-shape";

// The link shape is named by `storage/names.ts` (alongside `ownerLinks`, which builds it);
// re-exported here so a controller caller needs only one import.
export type { ControllerLink };

/** A nullable foreign key on another model's table that points at a row of this type. */
export interface InboundLink {
  model: string;
  column: string;
}

export interface ControllerSpec {
  shape: WireShape;
  ct: ContentType;
  assigns: string[];
  secured: boolean;
  scoped: boolean;
  /**
   * The nullable to-one foreign keys on other tables that point at this type's rows and would
   * block their delete (Laravel layout only).
   */
  inbound?: InboundLink[];
  /** Defaults to the Laravel layout, whose output this task leaves byte-identical. */
  layout?: StorageLayout;
  /** Strapi layout only: one entry per owning relation, in IR order. */
  links?: ControllerLink[];
  /** The `RULES` constant StrapiValidator checks each write against. */
  rules?: string;
  /** Whether a rule is unique, so the validator is handed the other entries' rows. */
  unique?: boolean;
  /**
   * The model's list scope holds exactly the rows the policy's view allows, so a list pages it
   * as it is. Otherwise a list filters its rows through the policy before it pages them.
   */
  exactScope?: boolean;
  /**
   * The actions a role holds under a condition, checked again on the entry as written inside the
   * write's transaction, so a write that leaves the entry outside its condition (moved to another
   * owner's parent, or made there) rolls back with 403: `store` for a create, `update`.
   */
  writtenChecks?: readonly ("store" | "update")[];
}

/** The written entry's check of `ability`, inside the write's transaction, when the spec asks it. */
const writtenCheck = (spec: ControllerSpec, ability: "store" | "update", indent: string): string =>
  spec.secured && spec.writtenChecks?.includes(ability) === true
    ? `${indent}    $this->authorize('${ability}', $m);\n`
    : "";

/** The per-layout halves of the controller; everything else is the shared class scaffold. */
export interface ControllerParts {
  /** Fully-qualified imports this layout needs on top of the shared ones. */
  uses: string[];
  /** The expression `scoped()` returns. */
  query: string;
  indexBody: string;
  showBody: string;
  storeBody: string;
  updateBody: string;
  destroyBody: string;
  /** Extra protected helpers this layout's bodies call, rendered after `find()`. */
  helpers?: string;
}

/**
 * A single type's routes: its one entry is found by any of its rows, whatever their version or
 * locale, as Strapi's single-type service finds its document id, and served by the collection
 * methods with that key.
 */
const singleMethods = (spec: ControllerSpec): string => {
  const M = spec.shape.model;
  const emptyDelete = spec.secured ? `            $this->authorize('delete', new ${M}());\n\n` : "";
  return `
    protected function singleKey(): ?string
    {
        $key = ${M}::query()->orderBy('id')->value(self::KEY);

        return $key === null ? null : (string) $key;
    }

    public function single(Request $request): JsonResponse
    {
        return $this->show($request, $this->singleKey() ?? '');
    }

    /** Strapi's createOrUpdate: the first put makes the entry, a later one updates it. */
    public function putSingle(Request $request): JsonResponse
    {
        if (! is_array($request->input('data'))) {
            throw new StrapiError(400, 'ValidationError', 'Missing "data" payload in the request body');
        }
        $key = $this->singleKey();

        return $key === null ? $this->store($request)->setStatusCode(200) : $this->update($request, $key);
    }

    /** The entry's documentId, which GraphQL's delete answers with. */
    public function singleDocumentId(): ?string
    {
        $documentId = ${M}::query()->orderBy('id')->value('document_id');

        return $documentId === null ? null : (string) $documentId;
    }

    public function destroySingle(Request $request): JsonResponse
    {
        $key = $this->singleKey();
        if ($key === null) {
${emptyDelete}            return response()->json(null, 204);
        }

        return $this->destroy($request, $key);
    }
`;
};

/**
 * The request's data as the serializer writes it: a type holding a json field takes each from the
 * body as sent (StrapiJson), where `input()` reads an empty object as an empty list.
 */
const wireData = (shape: WireShape): string =>
  writesJson(shape)
    ? `StrapiJson::data($request, ${shape.model}Serializer::JSON)`
    : "(array) $request->input('data', [])";

/**
 * The relation reader's arguments after the viewer and locale: the relations a grant assigns stay
 * the caller's, but Strapi still refuses one the caller may not read ("Invalid key").
 */
const assignedArg = (assigns: string[]): string =>
  assigns.length === 0 ? "" : `, assigned: [${assigns.map((a) => `'${a}'`).join(", ")}]`;

const LINK_DATA = "(array) $request->input('data', [])";

// A repeatable component's or a dynamic zone's items link files or other entries, or hold items
// that do: their references are resolved, or refused, with the entry's own links, before anything
// is written. `locale` is the writer's, which a localized target is linked in.
const itemLinks = (shape: WireShape, viewer: string, locale = ""): string =>
  (shape.children.some(itemsLinkAnything)
    ? `\n${STMT}$wire['children'] = StrapiRelations::items($wire['children'], ${shape.model}Serializer::FIELDS, ${viewer}${locale});`
    : "") +
  (shape.zones.some((z) =>
    z.members.some((m) => m.media.length + m.relations.length + m.children.length > 0),
  )
    ? `\n${STMT}$wire['children'] = StrapiRelations::zones($wire['children'], ${shape.model}Serializer::ZONES, ${viewer}${locale});`
    : "");

/**
 * Strapi deletes a document it cannot find as it deletes any other: 204, and nothing goes. A row
 * the caller may not see is one it cannot find.
 */
const GONE = (
  secured: boolean,
): string => `        if ($m === null${secured ? ` || ! Gate::allows('view', $m)` : ""}) {
            return response()->json(null, 204);
        }
`;

/**
 * The row's delete. Strapi keeps a to-one link in a link table, which the delete empties, so the
 * entries that pointed at the row keep going without it; here their foreign keys are cleared
 * first, which a key that blocks the delete would otherwise refuse.
 */
const removal = (inbound: readonly InboundLink[]): string =>
  inbound.length === 0
    ? `${STMT}$m->delete();`
    : `${STMT}DB::transaction(function () use ($m): void {
${inbound
  .map(
    (l) =>
      `${NESTED_STMT}\\App\\Models\\${l.model}::query()->where('${l.column}', $m->getKey())->update(['${l.column}' => null]);`,
  )
  .join("\n")}
${NESTED_STMT}$m->delete();
${STMT}});`;

const laravelParts = (spec: ControllerSpec): ControllerParts => {
  const { shape, secured, scoped } = spec;
  const M = shape.model;
  const S = `${M}Serializer`;
  // The caller whose grants reach a relation's target; none in a project without roles.
  const viewer = secured ? "$request->user()" : "null";
  // The caller each row a link moves on the other type's side is checked as.
  const writer = secured ? ", $request->user()" : "";
  // syncChildren deletes the existing child rows before re-inserting them, so a failing insert
  // outside a transaction would leave the parent persisted with its children gone. The row, its
  // children and its relation links must commit or roll back together.
  const persist = (
    fill: string,
    indent: string = STMT,
    ability: "store" | "update" = "store",
  ): string =>
    `${indent}DB::transaction(function () use ($m, $wire, $links${secured ? ", $request" : ""}): void {
${indent}    ${fill}StrapiRelations::associate($m, $links);
${indent}    $m->save();
${indent}    ${S}::syncChildren($m, $wire['children']${writer});
${indent}    StrapiRelations::link($m, $links${writer});
${writtenCheck(spec, ability, indent)}${indent}});`;
  const readLinks = `${STMT}$links = StrapiRelations::read(${LINK_DATA}, ${S}::FIELDS, ${viewer}${assignedArg(spec.assigns)});${itemLinks(shape, viewer)}`;
  const auth = authLine(secured);
  const assign = spec.assigns
    .map((name) => `${STMT}$m->${snakeColumn(name)}_id = $request->user()?->id;`)
    .join("\n");
  const assignBlock = assign ? `${assign}\n` : "";
  const upsert = shape.upsert;

  const createBranch = upsert
    ? `
        if (${M}::query()->where(self::KEY, $key)->exists()) {
            abort(404); // claimed by another scope: never reach across owners
        }
${auth(`$this->authorize('create', ${M}::class);`)}${validate(spec, "true", STMT, routeKey(spec.ct), "$key")}        $m = new ${M}($wire['columns']);
        $m->{self::KEY} = $key;
${assignBlock}${persist("")}

        return response()->json(['data' => $this->wire($request, $m->fresh()), 'meta' => new \\stdClass()], 200);`
    : `
        abort(404);`;

  const base = {
    uses: [
      "App\\Support\\StrapiPopulate",
      "App\\Support\\StrapiQuery",
      "App\\Support\\StrapiRelations",
    ],
    query: scoped ? `${M}::query()->forUser($request->user())` : `${M}::query()`,
    indexBody: `${auth(`$this->authorize('viewAny', ${M}::class);`)}        $found = StrapiQuery::find($this->scoped($request), $request->query(), ${S}::FIELDS, ${viewer}${secured && spec.exactScope !== true ? `, fn (${M} $m): bool => Gate::allows('view', $m)` : ""});
        $rows = $found['rows'];

        return response()->json([
            'data' => StrapiPopulate::many($rows, $request->query(), ${S}::class, ${viewer}),
            'meta' => ['pagination' => $found['pagination']],
        ]);`,
    // Strapi checks the route's read grant before it looks for the row.
    showBody: `${auth(`$this->authorize('viewAny', ${M}::class);`)}        $m = $this->find($request, $key);

        return response()->json(['data' => $this->wire($request, $m), 'meta' => new \\stdClass()]);`,
    storeBody: `${createCheck(spec)}${validate(spec, "true")}        $wire = ${S}::fromWire(${wireData(shape)});
${readLinks}
        $m = new ${M}($wire['columns']);
${madeCheck(spec)}${assignBlock}${persist("")}

        return response()->json(['data' => $this->wire($request, $m->fresh()), 'meta' => new \\stdClass()], 201);`,
    updateBody: `        $wire = ${S}::fromWire(${wireData(shape)});
${readLinks}
        $m = $this->scoped($request)->where(self::KEY, $key)->first();
        if ($m !== null${secured ? ` && Gate::allows('view', $m)` : ""}) {
${auth(`$this->authorize('update', $m);`, NESTED_STMT)}${validate(spec, "false", NESTED_STMT, "", "$key")}${persist("$m->fill($wire['columns']);\n" + NESTED_STMT + "    ", NESTED_STMT, "update")}

            return response()->json(['data' => $this->wire($request, $m->fresh()), 'meta' => new \\stdClass()]);
        }
${createBranch}`,
    destroyBody: `${auth(`$this->authorize('deleteAny', ${M}::class);`)}        $m = $this->scoped($request)->where(self::KEY, $key)->first();
${GONE(secured)}${auth(`$this->authorize('delete', $m);`)}${removal(spec.inbound ?? [])}

        return response()->json(null, 204);`,
    helpers: `
    /** One row on the wire, shaped by the request's \`fields\` and \`populate\` parameters. */
    protected function wire(Request $request, ${M} $m): array
    {
        return StrapiPopulate::one($m, $request->query(), ${S}::class, ${viewer});
    }
`,
  };
  return shape.draftPublish || shape.localized
    ? { ...base, ...documentParts(spec, base.query, readLinks) }
    : base;
};

/**
 * A type whose documents span several rows. A draft-and-publish type reads the version its status
 * parameter names and writes through the draft: create and update save the draft and then publish
 * it unless status=draft (behind the publish grant, inside the same transaction), and delete
 * removes every version. A localized type reads and writes the locale its locale parameter names
 * (the default one otherwise); an update in a locale the document lacks creates it, and delete
 * removes the requested locale's rows.
 */
const documentParts = (
  spec: ControllerSpec,
  query: string,
  plainReadLinks: string,
): Pick<
  ControllerParts,
  "uses" | "query" | "storeBody" | "updateBody" | "destroyBody" | "helpers"
> => {
  const { shape, secured } = spec;
  const M = shape.model;
  const S = `${M}Serializer`;
  const versioned = shape.draftPublish;
  const localized = shape.localized;
  const viewer = secured ? "$request->user()" : "null";
  const writer = secured ? ", $request->user()" : "";
  const auth = authLine(secured);
  const assign = spec.assigns
    .map((name) => `${STMT}$m->${snakeColumn(name)}_id = $request->user()?->id;`)
    .join("\n");
  const assignBlock = assign ? `${assign}\n` : "";
  const forWrite = "StrapiLocales::forWrite($request->query())";
  const readLinks = localized
    ? `${STMT}$links = StrapiRelations::read(${LINK_DATA}, ${S}::FIELDS, ${viewer}, ${forWrite}${assignedArg(spec.assigns)});${itemLinks(spec.shape, viewer, `, ${forWrite}`)}`
    : plainReadLinks;
  const publish = versioned
    ? `${STMT}    if (! StrapiDocuments::draftOnly($request->query())) {
${auth(`$this->authorize('publish', $m);`, `${STMT}        `)}${STMT}        $m = StrapiDocuments::publish($m, ${S}::class);
${STMT}    }

`
    : "";
  const persist = (
    fill: string,
    ability: "store" | "update" = "store",
  ): string => `${STMT}$m = DB::transaction(function () use (${versioned || secured ? "$request, " : ""}$m, $wire, $links): ${M} {
${fill}${STMT}    StrapiRelations::associate($m, $links);
${STMT}    $m->save();
${STMT}    ${S}::syncChildren($m, $wire['children']${writer});
${STMT}    StrapiRelations::link($m, $links${writer});
${writtenCheck(spec, ability, STMT)}${publish}${STMT}    return $m;
${STMT}});`;
  const lookup = versioned
    ? "StrapiDocuments::draft($this->documents($request), $key)"
    : "$this->documents($request)->where(self::KEY, $key)->first()";
  const visible = secured ? ` || ! Gate::allows('view', $m)` : "";
  const notFound = `        if ($m === null${visible}) {
            abort(404);
        }
`;
  // Strapi creates a locale the document lacks when an update is written in it.
  const missingLocale = localized
    ? `
            ?? StrapiLocales::localization(${query}->where(self::KEY, $key), ${forWrite})`
    : "";
  const destroyBody = localized
    ? `${auth(`$this->authorize('deleteAny', ${M}::class);`)}        $rows = $this->documents($request)->where(self::KEY, $key)->get()${secured ? `->filter(fn (${M} $m) => Gate::allows('view', $m))` : ""};
        if ($rows->isEmpty()) {
            return response()->json(null, 204);
        }
${secured ? `        foreach ($rows as $m) {\n            $this->authorize('delete', $m);\n        }\n` : ""}        DB::transaction(fn () => $rows->each->delete());

        return response()->json(null, 204);`
    : `${auth(`$this->authorize('deleteAny', ${M}::class);`)}        $m = ${lookup};
${GONE(secured)}${auth(`$this->authorize('delete', $m);`)}        StrapiDocuments::destroy($m);

        return response()->json(null, 204);`;
  const documents = localized ? `StrapiLocales::narrow(${query}, $request->query())` : query;
  return {
    uses: [
      ...(versioned ? ["App\\Support\\StrapiDocuments"] : []),
      ...(localized ? ["App\\Support\\StrapiLocales"] : []),
      "App\\Support\\StrapiPopulate",
      "App\\Support\\StrapiQuery",
      "App\\Support\\StrapiRelations",
    ],
    query: versioned
      ? "StrapiDocuments::version($this->documents($request), $request->query())"
      : "$this->documents($request)",
    storeBody: `${createCheck(spec)}${validate(spec, "true")}        $wire = ${S}::fromWire(${wireData(shape)});
${readLinks}
        $m = new ${M}($wire['columns']);
${localized ? `${STMT}$m->locale = ${forWrite};\n` : ""}${madeCheck(spec)}${assignBlock}${persist("")}

        return response()->json(['data' => $this->wire($request, $m->fresh()), 'meta' => new \\stdClass()], 201);`,
    updateBody: `        $wire = ${S}::fromWire(${wireData(shape)});
${readLinks}
        $m = ${lookup}${missingLocale};
${notFound}${auth(`$this->authorize('update', $m);`)}${validate(spec, localized ? "! $m->exists" : "false", STMT, "", "$key")}${persist(`${STMT}    $m->fill($wire['columns']);\n`, "update")}

        return response()->json(['data' => $this->wire($request, $m->fresh()), 'meta' => new \\stdClass()]);`,
    destroyBody,
    helpers: `
    /** ${
      localized
        ? `The requested locale's rows${versioned ? ", every version," : ""} of the documents the caller may see${versioned ? "; scoped() narrows them to one status" : ""}.`
        : "Every version of every document the caller may see; scoped() narrows it to one status."
    } */
    protected function documents(Request $request): Builder
    {
        return ${documents};
    }

    /** One row on the wire, shaped by the request's \`fields\` and \`populate\` parameters. */
    protected function wire(Request $request, ${M} $m): array
    {
        return StrapiPopulate::one($m, $request->query(), ${S}::class, ${viewer});
    }
`,
  };
};

/**
 * The rows a unique value must not be among: Strapi's published ones, in the locale written,
 * of every document but the one written. Unscoped: a value is taken whoever may see its entry.
 */
const others = (spec: ControllerSpec): string => {
  const { shape } = spec;
  const published = spec.layout === "strapi" || shape.draftPublish;
  const query = [
    `${shape.model}::query()`,
    ...(published ? ["->whereNotNull('published_at')"] : []),
    ...(shape.localized && spec.layout !== "strapi"
      ? ["->where('locale', StrapiLocales::forWrite($request->query()))"]
      : []),
    "->when($key !== null, fn (Builder $q) => $q->where(self::KEY, '!=', $key))",
  ].join("");
  return `
    /** The other entries' rows, among which a unique field's value must not already be. */
    protected function others(Request $request, ?string $key): Builder
    {
        return ${query};
    }
`;
};

export const emitGeneratedController = (spec: ControllerSpec): string => {
  const { shape, secured } = spec;
  const M = shape.model;
  const parts = spec.layout === "strapi" ? strapiControllerParts(spec) : laravelParts(spec);
  const single = spec.ct.kind === "single";
  const validated = spec.rules !== undefined;

  const uses = [
    "App\\Http\\Controllers\\Controller",
    `App\\Http\\Serializers\\${M}Serializer`,
    `App\\Models\\${M}`,
    ...parts.uses,
    ...(single ? ["App\\Support\\StrapiError"] : []),
    ...(shape.upsert ? ["App\\Support\\StrapiUpserts"] : []),
    ...(spec.layout !== "strapi" && writesJson(shape) ? ["App\\Support\\StrapiJson"] : []),
    ...(validated ? ["App\\Support\\StrapiValidator"] : []),
    ...(secured ? ["Illuminate\\Foundation\\Auth\\Access\\AuthorizesRequests"] : []),
    "Illuminate\\Database\\Eloquent\\Builder",
    "Illuminate\\Http\\JsonResponse",
    "Illuminate\\Http\\Request",
    "Illuminate\\Support\\Facades\\DB",
    // The gate answers for a caller without a session too, which the user object cannot.
    ...(secured ? ["Illuminate\\Support\\Facades\\Gate"] : []),
  ]
    .sort()
    .map((u) => `use ${u};`)
    .join("\n");

  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api\\Generated;

${uses}

class ${M}ApiController extends Controller
{
${secured ? "    use AuthorizesRequests;\n\n" : ""}    private const KEY = '${shape.keyColumn}';
${validated ? `\n${spec.rules}` : ""}
    protected function scoped(Request $request): Builder
    {
        return ${parts.query};
    }

    /** Fail closed: a row outside the caller's view is indistinguishable from a missing one. */
    protected function find(Request $request, string $key): ${M}
    {
        $m = $this->scoped($request)->where(self::KEY, $key)->first();
        if ($m === null${secured ? ` || ! Gate::allows('view', $m)` : ""}) {
            abort(404);
        }

        return $m;
    }
${parts.helpers ?? ""}${spec.unique === true ? others(spec) : ""}
    public function index(Request $request): JsonResponse
    {
${parts.indexBody}
    }

    public function show(Request $request, string $key): JsonResponse
    {
${parts.showBody}
    }

    public function store(Request $request): JsonResponse
    {
${parts.storeBody}
    }

${
  shape.upsert
    ? `    public function update(Request $request, string $key): JsonResponse
    {
${trimmedKey(spec.ct)}        // A PUT that finds no row creates one: two of one new key at once would both create it.
        return StrapiUpserts::serialize(${M}::class, $key, fn (): JsonResponse => $this->upsert($request, $key));
    }

    /** The update, or the creation of a missing entry, while this write holds its key. */
    protected function upsert(Request $request, string $key): JsonResponse
    {
${parts.updateBody}
    }
`
    : `    public function update(Request $request, string $key): JsonResponse
    {
${parts.updateBody}
    }
`
}
    public function destroy(Request $request, string $key): JsonResponse
    {
${parts.destroyBody}
    }
${single ? singleMethods(spec) : ""}}
`;
};

// Protected seam (mode: seed): hand-written overrides go here and survive regeneration.
export const emitProtectedController = (model: string): string => `<?php

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api;

use App\\Http\\Controllers\\Api\\Generated\\${model}ApiController as Generated;

// Hand-written overrides for ${model}. camis seeds this file once and never overwrites it.
// Override store()/update()/index() here and call parent:: for the generated behavior.
class ${model}ApiController extends Generated
{
}
`;
