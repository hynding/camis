import { EMAIL_ADDRESS_VECTORS } from "@camis/adapter-kernel";
import { beforeEach, describe, expect, it } from "vitest";
import { guardAddresses, storedAddress } from "./addresses";

// The addresses an account may be given (issue #159), on users-permissions' controllers and
// providers as they call them.

const MESSAGE = "email must be a valid email";
const QUOTED = '"a b"@[127.0.0.1]';

type Row = Record<string, unknown>;
type Context = { request: { body: unknown }; params: Row };

let accounts: Row[];
let ran: string[];
const strapi = {
  db: {
    query: () => ({
      findOne: async ({ where }: { where: Row }) =>
        accounts.find((row) =>
          Object.entries(where).every(([k, v]) => String(row[k]) === String(v)),
        ) ?? null,
      findMany: async ({ where }: { where: { email: string } }) =>
        // As MySQL's collation compares them: e and é are one letter.
        accounts.filter((row) => plain(String(row.email)) === plain(where.email)),
    }),
  },
};
const plain = (address: string): string => address.normalize("NFD").replace(/\u0301/g, "");

const action = (name: string) => async (): Promise<void> => void ran.push(name);
let profile: Row;
const guarded = () => {
  const plugin = {
    controllers: {
      auth: () => ({ register: action("register"), callback: action("callback") }),
      user: { create: action("create"), update: action("update") },
      contentmanageruser: { create: action("cm create"), update: action("cm update") },
    },
    services: {
      "providers-registry": () => ({ run: async () => profile }),
    } as Record<string, (deps: { strapi: unknown }) => object>,
  };
  guardAddresses(plugin);
  return plugin;
};
const controller = (name: string): Record<string, (ctx: Context) => Promise<void>> => {
  const found = (guarded().controllers as Record<string, unknown>)[name];
  return (typeof found === "function" ? found({ strapi }) : found) as ReturnType<typeof controller>;
};
const context = (body: unknown, params: Row = {}): Context => ({ request: { body }, params });

beforeEach(() => {
  ran = [];
  accounts = [
    { id: 1, documentId: "one", email: QUOTED, provider: "local" },
    { id: 2, documentId: "two", email: "élodie@example.com", provider: "google" },
    { id: 3, documentId: "three", email: "kate@example.com", provider: "google" },
  ];
  (globalThis as { strapi?: unknown }).strapi = strapi;
});

describe("an account's address", () => {
  it.each(EMAIL_ADDRESS_VECTORS)(
    "is held to the shared vectors: $address",
    ({ address, stored }) => {
      expect(storedAddress(address)).toBe(stored ?? undefined);
    },
  );

  it.each([
    ["auth", "register", "register", {}],
    ["user", "create", "create", {}],
    ["user", "update", "update", { id: 3 }],
    ["contentmanageruser", "create", "cm create", {}],
    ["contentmanageruser", "update", "cm update", { id: "three" }],
  ])("is checked by %s.%s, with Strapi's own message", async (name, method, runs, params) => {
    await expect(
      controller(name)[method]!(context({ email: QUOTED }, params)),
    ).rejects.toMatchObject({
      name: "ValidationError",
      message: MESSAGE,
      details: { errors: [{ path: ["email"], message: MESSAGE, name: "ValidationError" }] },
    });
    expect(ran).toEqual([]);
    await controller(name)[method]!(context({ email: "New@example.com" }, params));
    expect(ran).toEqual([runs]);
  });

  it("is left to Strapi's own validation where it is missing, empty or no string", async () => {
    for (const body of [{}, { email: "" }, { email: 5 }, undefined])
      await controller("auth").register!(context(body));
    expect(ran).toHaveLength(4);
  });

  it("stays as it is on an account that has another, sent back unchanged", async () => {
    await controller("user").update!(context({ email: QUOTED.toUpperCase() }, { id: 1 }));
    await controller("contentmanageruser").update!(context({ email: QUOTED }, { id: "one" }));
    expect(ran).toEqual(["update", "cm update"]);
    // A Kelvin sign lowercases to the k the account has.
    await expect(
      controller("user").update!(context({ email: "\u212aate@example.com" }, { id: 3 })),
    ).rejects.toThrow(MESSAGE);
  });

  it("is given by a sign-in provider only where it is one, or the account's own", async () => {
    const run = (email: unknown): Promise<unknown> => {
      profile = { username: "x", email };
      const registry = guarded().services["providers-registry"]!({ strapi }) as {
        run(options: Row): Promise<unknown>;
      };
      return registry.run({ provider: "google" });
    };
    await expect(run("New@example.com")).resolves.toMatchObject({ email: "New@example.com" });
    await expect(run("Élodie@example.com")).resolves.toMatchObject({ username: "x" });
    await expect(run(undefined)).resolves.toMatchObject({ username: "x" });
    await expect(run("\u212aate@example.com")).rejects.toThrow(MESSAGE);
    await expect(run(QUOTED)).rejects.toThrow(MESSAGE);
    await expect(run("k\u00e1te@example.com")).rejects.toThrow(MESSAGE);
    // A database may find an account whose address only looks like the provider's.
    await expect(run("elodie@example.com")).rejects.toThrow("Email is already taken.");
  });
});
