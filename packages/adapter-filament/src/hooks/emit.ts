import type { GeneratedFile } from "@camis/adapter-kernel";
import type { CapabilityGap, Hook, IrDocument } from "@camis/ir-schema";
import { filamentNames } from "../names";
import { emitHookContract } from "./contract";
import { emitHookObserver } from "./observer";
import { emitHookStub } from "./stub";

/** The built-in User's observer, by a name no observer the host app wrote for its model has. */
const ACCOUNT_OBSERVER = "CamisUserObserver";

export interface HookEmission {
  files: GeneratedFile[];
  gaps: CapabilityGap[];
  observedModels: Set<string>;
}

const neverPublished = (h: Hook): CapabilityGap => ({
  feature: "hook",
  location: { contentType: h.contentType },
  severity: "downgrade",
  message: `hook "${h.name}" runs when an account is published, which none ever is: it does not run; use afterCreate`,
});

/** Whether the project has a hook that runs on its accounts. */
export const hasAccountHooks = (doc: IrDocument, observedModels: ReadonlySet<string>): boolean =>
  doc.contentTypes.some((ct) => ct.builtin === "user" && observedModels.has(ct.name));

export const emitHookFiles = (doc: IrDocument): HookEmission => {
  const hooks = doc.hooks ?? [];
  const files: GeneratedFile[] = [];
  const gaps: CapabilityGap[] = [];
  const observedModels = new Set<string>();
  for (const h of hooks) {
    files.push({ path: `app/Hooks/Contracts/${h.name}Hook.php`, content: emitHookContract(h) });
    files.push({ path: `app/Hooks/${h.name}.php`, content: emitHookStub(h), mode: "seed" });
  }
  for (const ct of doc.contentTypes) {
    const own = hooks.filter((h) => h.contentType === ct.name);
    if (own.length === 0) continue;
    if (ct.builtin === "user") {
      const run = own.filter((h) => h.trigger !== "onPublish");
      gaps.push(...own.filter((h) => !run.includes(h)).map(neverPublished));
      if (run.length === 0) continue;
      // The host app owns the model, so CamisAuthServiceProvider registers the observer on it.
      files.push({
        path: `app/Observers/${ACCOUNT_OBSERVER}.php`,
        content: emitHookObserver(run, ct, ACCOUNT_OBSERVER),
      });
      observedModels.add(ct.name);
      continue;
    }
    files.push({
      path: `app/Observers/${filamentNames(ct).model}Observer.php`,
      content: emitHookObserver(own, ct),
    });
    observedModels.add(ct.name);
  }
  return { files, gaps, observedModels };
};
