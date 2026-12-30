import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

// A fully qualified PHP class name without its leading separator: segments of a PHP label.
const CLASS_NAME =
  /^[A-Za-z_\x80-\uffff][A-Za-z0-9_\x80-\uffff]*(?:\\[A-Za-z_\x80-\uffff][A-Za-z0-9_\x80-\uffff]*)*$/;

const shortName = (trait: string): string => trait.slice(trait.lastIndexOf("\\") + 1);

const gap = (contentType: string, message: string): CapabilityGap => ({
  feature: "modelTraits",
  location: { contentType },
  severity: "error",
  message,
});

/** What is wrong with the target's modelTraits before any model is written. */
export const modelTraitGaps = (
  doc: IrDocument,
  modelTraits: Readonly<Record<string, readonly string[]>>,
): CapabilityGap[] =>
  Object.entries(modelTraits).flatMap(([type, traits]): CapabilityGap[] => {
    const ct = doc.contentTypes.find((c) => c.name === type);
    if (ct === undefined) {
      return [gap(type, `modelTraits names content type "${type}", which the IR does not have`)];
    }
    if (ct.builtin !== undefined) {
      return [
        gap(
          type,
          `modelTraits names the built-in "${type}", whose model is the app's own: use the trait in that model instead`,
        ),
      ];
    }
    return traits.flatMap((trait, i): CapabilityGap[] => {
      if (!CLASS_NAME.test(trait)) {
        return [
          gap(
            type,
            `modelTraits.${type}[${i}] "${trait}" is no PHP class name (Vendor\\Package\\Trait, no leading \\)`,
          ),
        ];
      }
      const first = traits.findIndex((t) => shortName(t) === shortName(trait));
      return first === i
        ? []
        : [
            gap(
              type,
              `modelTraits.${type} names "${shortName(trait)}" twice (${traits[first]}, ${trait}); one model cannot use two traits of one name`,
            ),
          ];
    });
  });

/** The project's traits for one model; the gap when one shares a name with a trait camis uses. */
export const projectTraits = (
  type: string,
  modelTraits: Readonly<Record<string, readonly string[]>> | undefined,
  camisTraits: readonly string[],
): { traits: readonly string[]; gaps: CapabilityGap[] } => {
  const traits = modelTraits?.[type] ?? [];
  const taken = new Set(camisTraits.map(shortName));
  const clashing = traits.filter((t) => taken.has(shortName(t)));
  return clashing.length === 0
    ? { traits, gaps: [] }
    : {
        traits: [],
        gaps: clashing.map((t) =>
          gap(
            type,
            `modelTraits.${type} names "${t}", whose name the trait camis gives the model has`,
          ),
        ),
      };
};
