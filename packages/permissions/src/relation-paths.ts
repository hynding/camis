import { freeVars, type Expression } from "@camis/expr";
import type { ContentType } from "@camis/ir-schema";
import { recordVariables, relationHops, type RecordVariable } from "./record-filter";

export { relationHops };

/**
 * How many relations a condition may follow from its record. One join per path keeps a
 * condition a fixed, bounded read of the row (Ring 1 stays pure and total), and every target
 * answers it as a single join or a single related row.
 */
export const MAX_RELATION_HOPS = 1;

/** `record.<relation>.<variable>`: a record variable of the entry an owning relation holds. */
export interface RelationPathVariable {
  /** The owning (`manyToOne`/`oneToOne`) relation followed. */
  relation: string;
  /** The content type it points at. */
  target: string;
  /** The target's own record variable read, as `record.<field>` or `record.<relation>Id`. */
  variable: string;
  read: RecordVariable;
}

/** The most relations any variable of `condition` crosses. */
export const conditionHops = (condition: Expression): number =>
  Math.max(0, ...freeVars(condition).map(relationHops));

const owning = (ct: ContentType) =>
  ct.fields.flatMap((f) =>
    f.type === "relation" && (f.relationKind === "manyToOne" || f.relationKind === "oneToOne")
      ? [{ name: f.name, target: f.target }]
      : [],
  );

/**
 * The relation path variables a condition may read on `ct`: for each owning relation whose
 * target `types` declares, `record.<relation>.<name>` for each `record.<name>` of the target. A
 * path is bound only where the relation holds an entry; where it holds none the variable is
 * absent, so Ring 1 answers any comparison with it UNKNOWN_VAR and the grant denies.
 */
export const relationPathVariables = (
  ct: ContentType,
  types: readonly ContentType[],
): Map<string, RelationPathVariable> => {
  const paths = new Map<string, RelationPathVariable>();
  for (const relation of owning(ct)) {
    const target = types.find((t) => t.name === relation.target);
    if (target === undefined) continue;
    for (const [variable, read] of recordVariables(target)) {
      const name = `record.${relation.name}.${variable.slice("record.".length)}`;
      paths.set(name, { relation: relation.name, target: target.name, variable, read });
    }
  }
  return paths;
};
