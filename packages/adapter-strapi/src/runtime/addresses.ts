// The addresses an account may be given (issue #159), copied into each generated project as
// src/accounts/addresses.ts: those every mailer sends as they stand and every database compares
// alike, so the check for an address in use is of the address mailed. That is printable ASCII, a
// dot-atom local part and a domain name: no quoted local part, address literal or comment, and no
// letter outside ASCII, which a mailer or a collation may read as another (an international domain
// is written in its xn-- form). An account that already has another address keeps it.

import { errors } from "@strapi/utils";

const USER_UID = "plugin::users-permissions.user";
const MESSAGE = "email must be a valid email";

const MAX_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;
const ASCII = /^\p{ASCII}*$/u;
/** RFC 5322's atext. */
const ATOM = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
// The last label is no number, as in an IPv4 address.
const ADDRESS = new RegExp(String.raw`^${ATOM}(?:\.${ATOM})*@(?:${LABEL}\.)+(?!\d+$)${LABEL}$`);

/** The address as stored, in lower case, or undefined for a value that is not one to give an account. */
export const storedAddress = (value: unknown): string | undefined => {
  // ASCII before lowercasing, which maps some letters outside it (a Kelvin sign) into it.
  if (typeof value !== "string" || value.length > MAX_LENGTH || !ASCII.test(value))
    return undefined;
  const address = value.toLowerCase();
  return address.indexOf("@") <= MAX_LOCAL_PART_LENGTH && ADDRESS.test(address)
    ? address
    : undefined;
};

type Row = Record<string, unknown>;

interface Context {
  request: { body?: unknown };
  params: { id?: unknown };
}

interface AddressesStrapi {
  db: {
    query(uid: string): {
      findOne(params: { select: string[]; where: Row }): Promise<Row | null>;
      findMany(params: { select: string[]; where: Row }): Promise<Row[]>;
    };
  };
}

type Action = (this: unknown, ctx: Context, ...rest: unknown[]) => Promise<unknown>;

const users = () =>
  (globalThis as unknown as { strapi: AddressesStrapi }).strapi.db.query(USER_UID);

/** Strapi's own refusal of a body's address (validateYupSchema's). */
const refusal = (value: unknown): Error =>
  new errors.ValidationError(MESSAGE, {
    errors: [{ path: ["email"], message: MESSAGE, name: "ValidationError", value }],
  });

/** Whether an account's address is the one sent back, but for case. */
const unchanged = (value: string, kept: unknown): boolean =>
  value === kept || (ASCII.test(value) && value.toLowerCase() === String(kept).toLowerCase());

/**
 * An action of a controller, its body's address checked first. Strapi's own validation answers for
 * one that is missing, empty or no string.
 */
const checked = (action: Action, key?: "id" | "documentId"): Action =>
  async function (this: unknown, ctx, ...rest) {
    const email = (ctx.request.body as { email?: unknown } | null | undefined)?.email;
    if (typeof email === "string" && email !== "" && storedAddress(email) === undefined) {
      const account =
        key === undefined
          ? null
          : await users().findOne({ select: ["id", "email"], where: { [key]: ctx.params.id } });
      if (account === null || !unchanged(email, account.email)) throw refusal(email);
    }
    return action.call(this, ctx, ...rest);
  };

/** The actions that give an account an address: how each names an account that already has one. */
const ACTIONS: Record<string, Record<string, "id" | "documentId" | undefined>> = {
  auth: { register: undefined },
  user: { create: undefined, update: "id" },
  // The Content Manager's.
  contentmanageruser: { create: undefined, update: "documentId" },
};

const checkedController = (controller: object, actions: (typeof ACTIONS)[string]): object => {
  const result: Row = { ...controller };
  for (const [name, key] of Object.entries(actions))
    if (typeof result[name] === "function") result[name] = checked(result[name] as Action, key);
  return result;
};

type Factory = (deps: { strapi: unknown }) => object;

interface ProvidersRegistry {
  run(options: { provider: string }): Promise<{ email?: unknown } | null | undefined>;
}

/**
 * The providers registry, which asks a provider for the account signing in. users-permissions
 * looks the address up in lower case, so one that only looks like an account's (in the database's
 * collation, or once lowercased) would sign in as it.
 */
const checkedRegistry = (registry: ProvidersRegistry): ProvidersRegistry => ({
  ...registry,
  async run(options) {
    const profile = await registry.run.call(this, options);
    const email = profile?.email;
    if (typeof email !== "string" || email === "") return profile;
    const folded = email.toLowerCase();
    const found = await users().findMany({
      select: ["id", "email", "provider"],
      where: { email: folded },
    });
    const accounts = found.filter(({ provider }) => provider === options.provider);
    if (storedAddress(email) === undefined) {
      const same = ASCII.test(email) || !ASCII.test(folded);
      if (!same || !accounts.some(({ email }) => String(email).toLowerCase() === folded))
        throw refusal(email);
    }
    if (accounts.some((account) => String(account.email).toLowerCase() !== folded))
      throw new errors.ApplicationError("Email is already taken.");
    return profile;
  },
});

/** Wraps users-permissions, in its extension: what gives an account its address. */
export const guardAddresses = (plugin: { controllers: object; services: object }): void => {
  const controllers = plugin.controllers as Record<string, object | Factory>;
  for (const [name, actions] of Object.entries(ACTIONS)) {
    const controller = controllers[name];
    if (controller === undefined) continue;
    controllers[name] =
      typeof controller === "function"
        ? (deps: { strapi: unknown }) => checkedController((controller as Factory)(deps), actions)
        : checkedController(controller, actions);
  }
  const services = plugin.services as Record<string, Factory>;
  const registry = services["providers-registry"];
  if (registry !== undefined)
    services["providers-registry"] = (deps) => checkedRegistry(registry(deps) as ProvidersRegistry);
};
