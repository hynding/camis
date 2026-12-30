import type { Component, ContentType, IrDocument, IrError } from "@camis/ir-schema";
import { aiPlaceholders, emailChangeType, fieldApiName, inverseApiName } from "@camis/ir-schema";
import { duplicatePlurals } from "./duplicate-plurals";

const findDuplicates = (names: string[]): string[] => {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) dupes.add(n);
    seen.add(n);
  }
  return [...dupes];
};

const componentEdges = (components: Component[]): Map<string, string[]> => {
  const edges = new Map<string, string[]>();
  for (const c of components) {
    edges.set(
      c.name,
      c.fields.flatMap((f) => (f.type === "component" ? [f.component] : [])),
    );
  }
  return edges;
};

const hasCycle = (edges: Map<string, string[]>): boolean => {
  const state = new Map<string, 0 | 1 | 2>(); // 0=unseen 1=in-stack 2=done
  const visit = (node: string): boolean => {
    if (state.get(node) === 1) return true;
    if (state.get(node) === 2) return false;
    state.set(node, 1);
    for (const next of edges.get(node) ?? []) if (visit(next)) return true;
    state.set(node, 2);
    return false;
  };
  return [...edges.keys()].some(visit);
};

/**
 * The field types a server can own outright (writable: false): a value of the entry's own, not a
 * link or a nested shape.
 */
export const SERVER_OWNABLE: ReadonlySet<string> = new Set([
  "string",
  "text",
  "richText",
  "email",
  "uid",
  "integer",
  "bigInteger",
  "float",
  "decimal",
  "boolean",
  "enumeration",
  "date",
  "time",
  "dateTime",
  "timestamp",
  "json",
  "blocks",
  "color",
]);

/**
 * The plurals that clash, with those of the type accounts.emailChange adds: the project's own type
 * is blamed for that one, as its writer never sees the other.
 */
const clashingPlurals = ({ contentTypes, accounts }: IrDocument): IrError[] => {
  if (accounts?.emailChange === undefined) return duplicatePlurals(contentTypes);
  const project = duplicatePlurals(contentTypes);
  const known = new Set(project.map((e) => e.location.contentType));
  const added = emailChangeType("User", false);
  const taken = contentTypes.filter(
    (ct) =>
      !known.has(ct.name) && ct.name !== added.name && duplicatePlurals([added, ct]).length > 0,
  );
  return [
    ...project,
    ...taken.map(
      ({ name }): IrError => ({
        code: "email_change_name_taken",
        message: `content type "${name}" is named, or has a plural named, as the type "${added.name}" (plural "${added.names!.plural}") that accounts.emailChange adds, so give it another`,
        location: { contentType: name },
        path: [],
      }),
    ),
  ];
};

export const validateInvariants = (doc: IrDocument): IrError[] => {
  const errors: IrError[] = [];
  const typeByName = new Map(doc.contentTypes.map((t) => [t.name, t] as const));
  const componentNames = new Set(doc.components.map((c) => c.name));

  const checkFields = (
    fields: ContentType["fields"],
    location: IrError["location"],
    upsertBy?: string,
  ) => {
    for (const f of fields) {
      if (f.type === "relation" && f.onDelete !== undefined) {
        const refusal =
          location.component !== undefined
            ? `relation "${f.name}" is in a component: only a content type's own relation states onDelete`
            : f.relationKind !== "manyToOne" && f.relationKind !== "oneToOne"
              ? `relation "${f.name}" is ${f.relationKind}: only a manyToOne or oneToOne relation, whose entry holds the link, states onDelete`
              : f.onDelete === "setNull" && f.required === true
                ? `relation "${f.name}" is required, so deleting its entry cannot leave it empty (onDelete: setNull)`
                : undefined;
        if (refusal !== undefined)
          errors.push({
            code: "invalid_on_delete",
            message: refusal,
            location: { ...location, field: f.name },
            path: [],
          });
      }
      if (f.type === "relation" && f.includeDeleted === true) {
        const refusal =
          f.relationKind !== "manyToOne" && f.relationKind !== "oneToOne"
            ? `relation "${f.name}" is ${f.relationKind}: only a manyToOne or oneToOne relation, whose entry holds the link, states includeDeleted`
            : typeByName.has(f.target) && typeByName.get(f.target)?.options?.softDelete !== true
              ? `relation "${f.name}" reads deleted "${f.target}" entries (includeDeleted), but "${f.target}" removes a deleted entry: give it softDelete`
              : undefined;
        if (refusal !== undefined)
          errors.push({
            code: "invalid_include_deleted",
            message: refusal,
            location: { ...location, field: f.name },
            path: [],
          });
      }
      if (f.type === "relation") {
        if (typeByName.get(f.target)?.builtin === "file") {
          errors.push({
            code: "relation_to_builtin_file",
            message: `relation "${f.name}" targets the builtin file type "${f.target}"; link files through a media field`,
            location: { ...location, field: f.name },
            path: [],
          });
        } else if (!typeByName.has(f.target)) {
          errors.push({
            code: "unknown_relation_target",
            message: `relation target "${f.target}" does not exist`,
            location: { ...location, field: f.name },
            path: [],
          });
        } else if (
          f.inverse !== undefined &&
          typeByName
            .get(f.target)!
            .fields.some((tf) => tf.name === f.inverse || fieldApiName(tf) === inverseApiName(f))
        ) {
          errors.push({
            code: "inverse_field_collision",
            message: `inverse field "${f.inverse}" (API key "${inverseApiName(f)}") already exists on "${f.target}"`,
            location: { ...location, field: f.name },
            path: [],
          });
        }
      }
      if (f.type === "polymorphicInverse") {
        const source = typeByName.get(f.target);
        if (source === undefined) {
          errors.push({
            code: "unknown_relation_target",
            message: `relation target "${f.target}" does not exist`,
            location: { ...location, field: f.name },
            path: [],
          });
        } else if (
          !source.fields.some((s) => s.name === f.via && s.type === "polymorphicRelation")
        ) {
          errors.push({
            code: "invalid_polymorphic_inverse",
            message: `polymorphic inverse "${f.name}" reads "${f.target}.${f.via}", which is not a polymorphic relation`,
            location: { ...location, field: f.name },
            path: [],
          });
        }
      }
      if (f.type === "component" && !componentNames.has(f.component)) {
        errors.push({
          code: "unknown_component_ref",
          message: `component "${f.component}" does not exist`,
          location: { ...location, field: f.name },
          path: [],
        });
      }
      if (f.type === "dynamicZone") {
        for (const c of f.components) {
          if (!componentNames.has(c)) {
            errors.push({
              code: "unknown_component_ref",
              message: `component "${c}" does not exist`,
              location: { ...location, field: f.name },
              path: [],
            });
          }
        }
      }
      const writable = (f as { writable?: boolean | "create" }).writable;
      const unwritable = writable === false;
      const createOnly = writable === "create";
      if (
        (unwritable || createOnly) &&
        (location.component !== undefined || !SERVER_OWNABLE.has(f.type))
      ) {
        errors.push({
          code: "unwritable_field",
          message: unwritable
            ? `field "${f.name}" cannot be writable: false: only a content type's own scalar field is written by the server alone`
            : `field "${f.name}" cannot be writable: "create": only a content type's own scalar field is fixed once its entry is created`,
          location: { ...location, field: f.name },
          path: [],
        });
      }
      if ((unwritable || createOnly) && upsertBy === f.name) {
        errors.push({
          code: "unwritable_field",
          message: unwritable
            ? `field "${f.name}" keys the upsert, which the client sends, so it cannot be writable: false`
            : `field "${f.name}" keys the upsert, which sends it on every update, so it cannot be writable: "create"`,
          location: { ...location, field: f.name },
          path: [],
        });
      }
      const af = f as { ai?: { prompt: string }; computed?: unknown };
      if (af.ai) {
        if (af.computed !== undefined) {
          errors.push({
            code: "ai_computed_conflict",
            message: `field "${f.name}" cannot be both an AI field and computed`,
            location: { ...location, field: f.name },
            path: [],
          });
        }
        const scalarNames = new Set(
          fields
            .filter(
              (g) => g.type !== "relation" && g.type !== "component" && g.type !== "dynamicZone",
            )
            .map((g) => g.name),
        );
        for (const src of aiPlaceholders(af.ai.prompt)) {
          if (src === f.name || !scalarNames.has(src)) {
            errors.push({
              code: "unknown_ai_source",
              message: `AI field "${f.name}" references unknown source "${src}"`,
              location: { ...location, field: f.name },
              path: [],
            });
          }
        }
      }
    }
  };

  for (const ct of doc.contentTypes) {
    checkFields(ct.fields, { contentType: ct.name }, ct.options?.upsertBy);
    if (ct.builtin === "file" && ct.fields.length > 0) {
      errors.push({
        code: "builtin_file_fields",
        message: `builtin file type "${ct.name}" declares fields; a file's fields are the media library's own`,
        location: { contentType: ct.name },
        path: [],
      });
    }
    const upsertBy = ct.options?.upsertBy;
    if (upsertBy !== undefined) {
      const field = ct.fields.find((f) => f.name === upsertBy);
      if (!field) {
        errors.push({
          code: "unknown_upsert_field",
          message: `upsertBy field "${upsertBy}" does not exist`,
          location: { contentType: ct.name },
          path: [],
        });
      } else if ((field as { unique?: boolean }).unique !== true) {
        errors.push({
          code: "non_unique_upsert_field",
          message: `upsertBy field "${upsertBy}" must be a unique scalar field`,
          location: { contentType: ct.name, field: upsertBy },
          path: [],
        });
      }
    }
  }
  for (const c of doc.components)
    checkFields(c.fields as ContentType["fields"], { component: c.name });

  const files = doc.contentTypes.filter((t) => t.builtin === "file");
  for (const extra of files.slice(1)) {
    errors.push({
      code: "duplicate_builtin_file",
      message: `"${extra.name}" is a second builtin file type; "${files[0]!.name}" already is one`,
      location: { contentType: extra.name },
      path: [],
    });
  }
  for (const name of findDuplicates(doc.contentTypes.map((t) => t.name))) {
    errors.push({
      code: "duplicate_content_type_name",
      message: `duplicate content type "${name}"`,
      location: { contentType: name },
      path: [],
    });
  }
  errors.push(...clashingPlurals(doc));
  for (const name of findDuplicates(doc.components.map((c) => c.name))) {
    errors.push({
      code: "duplicate_component_name",
      message: `duplicate component "${name}"`,
      location: { component: name },
      path: [],
    });
  }
  if (hasCycle(componentEdges(doc.components))) {
    errors.push({
      code: "cyclic_component_reference",
      message: "component references form a cycle",
      location: { rule: "acyclic_components" },
      path: [],
    });
  }
  return errors;
};
