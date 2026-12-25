import { withMarker } from "@camis/adapter-kernel";
import type { Hook, ShapeField } from "@camis/ir-schema";
import { TS_TYPE } from "./names";

const iface = (name: string, fields: ShapeField[]): string =>
  `export interface ${name} {\n${fields.map((f) => `  ${f.name}: ${TS_TYPE[f.type]};`).join("\n")}\n}`;

/** `awaited`: what runs the hook waits for it, so it may return a promise. */
export const emitHookContract = (h: Hook, awaited = false): string => {
  const returns = h.output.length > 0;
  const result = returns ? `${h.name}Output` : "void";
  return withMarker(
    [
      iface(`${h.name}Input`, h.input),
      ...(returns ? [iface(`${h.name}Output`, h.output)] : []),
      `export interface ${h.name}Hook {\n  run(input: ${h.name}Input): ${awaited ? `${result} | Promise<${result}>` : result};\n}\n`,
    ].join("\n\n"),
  );
};
