import { EMAIL_ADDRESS_VECTORS } from "@camis/adapter-kernel";
import { beforeEach, describe, expect, it } from "vitest";
import { guardAddresses, storedAddress } from "./addresses";
import { registry, withAction } from "./__fixtures__/registry";

// The addresses an account may be given (issue #159), on users-permissions' controllers and
// providers as they call them.

const MESSAGE = "email must be a valid email";
const QUOTED = '"a b"@[127.0.0.1]';

type Row = Record<string, unknown>;
type Context = { request: { body: unknown }; params: Row };

let accounts: Row[];
let ran: string[];
const db = {
  query: () => ({
    findOne: async ({ where }: { where: Row }) =>
      accounts.find((row) =>
        Object.entries(where).every(([k, v]) => String(row[k]) === String(v)),
      ) ?? null,
    findMany: async ({ where }: { where: Row }) =>
      where.email === undefined
        ? accounts.filter((row) => row.documentId === where.documentId)
        : // As MySQL's collation compares them: e and é are one letter.
          accounts.filter((row) => plain(String(row.email)) === plain(String(where.email))),
  }),
};
const plain = (address: string): string => address.normalize("NFD").replace(/\u0301/g, "");

interface Write {
  uid: string;
  action: string;
  params: Row;
}
type Middleware = (write: Write, next: () => Promise<unknown>) => Promise<unknown>;
let middlewares: Middleware[];

const action = (name: string) => async (): Promise<void> => void ran.push(name);
let profile: Row;
const guarded = () => {
  const controllers = registry(
    {
      "plugin::users-permissions.auth": () => ({
        register: action("register"),
        callback: action("callback"),
      }),
      "plugin::users-permissions.user": { create: action("create"), update: action("update") },
      "plugin::users-permissions.contentmanageruser": {
        create: action("cm create"),
        update: action("cm update"),
      },
    },
    () => strapi,
  );
  const services = registry(
    { "plugin::users-permissions.providers-registry": () => ({ run: async () => profile }) },
    () => strapi,
  );
  const strapi = {
    db,
    documents: { use: (middleware: Middleware) => void middlewares.push(middleware) },
    get: (name: "controllers" | "services") => (name === "controllers" ? controllers : services),
  };
  controllers.extend("plugin::users-permissions.user", (user) =>
    withAction(user, { destroyMe: action("destroyMe") }),
  );
  guardAddresses(strapi);
  guardAddresses(strapi);
  return strapi;
};
const controller = (name: string): Record<string, (ctx: Context) => Promise<void>> =>
  guarded().get("controllers").get(`plugin::users-permissions.${name}`) as never;
const context = (body: unknown, params: Row = {}): Context => ({ request: { body }, params });

beforeEach(() => {
  ran = [];
  middlewares = [];
  accounts = [
    { id: 1, documentId: "one", email: QUOTED, provider: "local" },
    { id: 2, documentId: "two", email: "élodie@example.com", provider: "google" },
    { id: 3, documentId: "three", email: "kate@example.com", provider: "google" },
  ];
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

  it("is all that is wrapped: another action runs as it did", async () => {
    await controller("user").destroyMe!(context({}));
    await controller("auth").callback!(context({ email: QUOTED }));
    expect(ran).toEqual(["destroyMe", "callback"]);
  });

  // At each boot users-permissions deletes the permissions of the actions no controller has as its own.
  it("leaves every action the controller's own", () => {
    expect(Object.keys(controller("auth")).sort()).toEqual(["callback", "register"]);
    expect(Object.keys(controller("user")).sort()).toEqual(["create", "destroyMe", "update"]);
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

  it("is checked in every write through the document service, as the admin's MCP server makes", async () => {
    guarded();
    expect(middlewares).toHaveLength(1);
    const write = (action: string, params: Row, uid = "plugin::users-permissions.user") =>
      middlewares[0]!({ uid, action, params }, async () => void ran.push(action));
    const kelvin = "\u212aate@example.com";
    for (const action of ["create", "clone"])
      await expect(write(action, { data: { email: kelvin } })).rejects.toThrow(MESSAGE);
    await expect(
      write("update", { documentId: "three", data: { email: kelvin } }),
    ).rejects.toMatchObject({ name: "ValidationError", message: MESSAGE });
    expect(ran).toEqual([]);
    // The one it has, one that is right, none, and another type's.
    await write("update", { documentId: "one", data: { email: QUOTED } });
    await write("create", { data: { email: "New@example.com" } });
    await write("update", { documentId: "three", data: { username: "kate" } });
    await write("findMany", {});
    await write("create", { data: { email: kelvin } }, "api::reader.reader");
    expect(ran).toEqual(["update", "create", "update", "findMany", "create"]);
  });

  it("is given by a sign-in provider only where it is one, or the account's own", async () => {
    const run = (email: unknown): Promise<unknown> => {
      profile = { username: "x", email };
      const providers = guarded()
        .get("services")
        .get("plugin::users-permissions.providers-registry") as unknown as {
        run(options: Row): Promise<unknown>;
      };
      return providers.run({ provider: "google" });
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
