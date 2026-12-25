import { readFileSync } from "node:fs";
import { withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import {
  HOOK_TRIGGERS,
  type CapabilityGap,
  type ContentType,
  type Hook,
  type IrDocument,
} from "@camis/ir-schema";
import { hookSlug } from "./names";

export const ACCOUNT_HOOKS_PATH = "src/accounts/hooks.ts";
const RUN_HOOKS_PATH = "src/accounts/run-hooks.ts";

const isAccountType = (ct: ContentType): boolean => ct.builtin === "user";

const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * The hooks on the built-in User that can run. Its content type is the users-permissions plugin's,
 * so they run from the plugin's extension rather than from a lifecycles.ts of the project's.
 */
export const accountHooks = (doc: IrDocument): Hook[] => {
  const users = new Set(doc.contentTypes.filter(isAccountType).map((ct) => ct.name));
  return (doc.hooks ?? []).filter((h) => users.has(h.contentType) && h.trigger !== "onPublish");
};

const run = (h: Hook): string[] => {
  const input = h.input.map((f) => `${f.name}: record.${f.name} as never`).join(", ");
  const call = `await ${lower(h.name)}.run({ ${input} });`;
  if (h.output.length === 0) return [call];
  const out = `${lower(h.name)}Output`;
  return [`const ${out} = ${call}`, ...h.output.map((f) => `record.${f.name} = ${out}.${f.name};`)];
};

const emitAccountHooks = (hooks: Hook[]): string => {
  const imports = hooks
    .map((h) => h.name)
    .sort((a, b) => hookSlug(a).localeCompare(hookSlug(b)))
    .map((name) => `import { ${lower(name)} } from "../hooks/${hookSlug(name)}";`);
  const methods = HOOK_TRIGGERS.map((trigger) => ({
    trigger,
    body: hooks.filter((h) => h.trigger === trigger).flatMap(run),
  }))
    .filter(({ body }) => body.length > 0)
    .map(
      ({ trigger, body }) =>
        `  async ${trigger}(record) {\n${body.map((line) => `    ${line}`).join("\n")}\n  },`,
    );
  return withMarker(
    `${imports.join("\n")}\nimport type { AccountHooks } from "./run-hooks";\n\n` +
      `// The project's hooks on its accounts, each given only the fields it names.\n` +
      `export const accountHooks: AccountHooks = {\n${methods.join("\n")}\n};\n`,
  );
};

/** The hooks on accounts and what runs them, in a project that has any. */
export const accountHookFiles = (doc: IrDocument): GeneratedFile[] => {
  const hooks = accountHooks(doc);
  if (hooks.length === 0) return [];
  return [
    { path: ACCOUNT_HOOKS_PATH, content: emitAccountHooks(hooks) },
    {
      path: RUN_HOOKS_PATH,
      content: withMarker(
        readFileSync(new URL("../runtime/account-hooks.ts", import.meta.url), "utf8"),
      ),
    },
  ];
};

export const accountHookGaps = (doc: IrDocument): CapabilityGap[] => {
  const users = new Set(doc.contentTypes.filter(isAccountType).map((ct) => ct.name));
  return (doc.hooks ?? [])
    .filter((h) => users.has(h.contentType) && h.trigger === "onPublish")
    .map((h) => ({
      feature: "hook",
      location: { contentType: h.contentType },
      severity: "downgrade" as const,
      message: `hook "${h.name}" runs when an account is published, which none ever is: it does not run; use afterCreate`,
    }));
};

/** DEPLOY.md's section on them, where the project has any. */
export const accountHooksDeploy = (doc: IrDocument): string | undefined =>
  accountHooks(doc).length === 0
    ? undefined
    : `## Hooks on accounts

A hook on the built-in User runs from the users-permissions extension (\`runAccountHooks\`), whichever
code writes the account: the auth endpoints, the API, the Content Manager or the project's own.
\`afterPasswordChange\` runs once an account's stored password is another one, in the same
transaction where the write has one, and throwing there undoes the change. What cannot be undone (a
mail, a call to another service) belongs after the commit, or it is sent for a change that was
rolled back:

\`\`\`ts
await strapi.db.transaction(({ onCommit }) => onCommit(() => void sendMail()));
\`\`\`

The account's sessions have ended by the time a hook runs, and a hook that throws keeps none of
them. A hook is given only the fields it names, never the password. A write by SQL runs no hook, nor does one made while a data
transfer is open, when Strapi runs no lifecycles.
`;
