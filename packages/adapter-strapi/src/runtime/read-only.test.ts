import { describe, expect, it } from "vitest";
import {
  CREATION_MESSAGE,
  guardReadOnlyFields,
  SERVER_MESSAGE,
  type DocumentManager,
  type ReadOnlyRules,
  type ReadOnlyStrapi,
} from "./read-only";

type Values = Record<string, unknown>;

const DEVICE = "api::device.device";
const SITE = "api::site.site";
const NOTE = "api::note.note";
const RULES: ReadOnlyRules = {
  [DEVICE]: { server: ["apiKey", "state", "issued", "meta"], creation: ["serial", "label"] },
  [SITE]: { server: [], creation: ["domain"] },
};

/** A Strapi with one stored device a locale, and what reached its Content Manager's own services. */
const strapiWith = (stored: Record<string, Values>, singleEntry?: Values) => {
  const written: { via: string; args: unknown[] }[] = [];
  const record =
    (via: string) =>
    async (...args: unknown[]) => {
      written.push({ via, args });
      return "written";
    };
  const services: Record<string, unknown> = {
    "plugin::content-manager.document-manager": {
      create: record("create"),
      update: record("update"),
      clone: record("clone"),
      publish: record("publish"),
    },
    "plugin::content-manager.content-types": {
      findConfiguration: async ({ uid }: { uid: string }) => ({
        uid,
        settings: { mainField: "name" },
        metadatas: {
          name: { edit: { editable: true, label: "name" }, list: {} },
          apiKey: { edit: { editable: true, label: "Key" }, list: { sortable: true } },
          serial: { edit: { editable: true }, list: {} },
        },
      }),
      async updateConfiguration(contentType: { uid: string }) {
        return (
          this as unknown as { findConfiguration(ct: { uid: string }): Promise<unknown> }
        ).findConfiguration(contentType);
      },
    },
  };
  const core = {
    async update(this: unknown, ctx: unknown) {
      written.push({ via: "api update", args: [ctx] });
      return "updated";
    },
    async find() {
      return "found";
    },
  };
  const controllers: Record<string, object> = {
    // Strapi's core actions are inherited, not the controller's own.
    [DEVICE]: Object.create(core) as object,
    [SITE]: Object.create(core) as object,
  };
  const strapi = {
    get: (name: "services" | "controllers") => ({
      extend: (uid: string, wrap: (current: never) => object) => {
        const held = name === "services" ? services : controllers;
        held[uid] = wrap(held[uid] as never);
      },
    }),
    contentTypes: {
      [DEVICE]: {
        kind: "collectionType",
        attributes: {
          name: { type: "string" },
          apiKey: { type: "string" },
          state: { type: "enumeration", default: "new" },
          issued: { type: "datetime" },
          meta: { type: "json" },
          serial: { type: "string" },
          label: { type: "string", pluginOptions: { i18n: { localized: true } } },
        },
      },
      [SITE]: { kind: "singleType", attributes: { domain: { type: "string" } } },
    },
    documents: (uid: string) => ({
      findOne: async ({ locale }: { locale?: string }) => stored[locale ?? "en"] ?? null,
      findFirst: async () => (uid === SITE ? singleEntry : Object.values(stored)[0]) ?? null,
    }),
  };
  guardReadOnlyFields(strapi as unknown as ReadOnlyStrapi, RULES);
  return {
    written,
    manager: services["plugin::content-manager.document-manager"] as DocumentManager & {
      publish(): Promise<unknown>;
    },
    types: services["plugin::content-manager.content-types"] as {
      findConfiguration(ct: { uid: string }): Promise<{ metadatas: Record<string, Values> }>;
      updateConfiguration(ct: { uid: string }): Promise<{ metadatas: Record<string, Values> }>;
    },
    api: (uid: string) =>
      controllers[uid] as {
        update(ctx: unknown): Promise<unknown>;
        find(): Promise<unknown>;
      },
  };
};

const STORED = {
  en: {
    apiKey: "k-1",
    state: "live",
    issued: "2026-01-02T03:04:05.000Z",
    meta: { a: 1, b: [2] },
    serial: "S1",
    label: "one",
  },
};
const refused = (attribute: string, why: string) => ({
  name: "ValidationError",
  message: `${attribute} ${why}`,
  details: {
    errors: [{ path: [attribute], message: `${attribute} ${why}`, name: "ValidationError" }],
  },
});

describe("the Content Manager's writes of a field the server alone writes", () => {
  it("refuses a changed value and says so, writing nothing", async () => {
    const { manager, written } = strapiWith(STORED);
    for (const apiKey of ["k-2", null, ""])
      await expect(
        manager.update("d1", DEVICE, { data: { name: "a", apiKey } }),
      ).rejects.toMatchObject(refused("apiKey", SERVER_MESSAGE));
    expect(written).toEqual([]);
  });

  it("leaves out what the form sends back as it is, whichever way it writes it", async () => {
    const { manager, written } = strapiWith(STORED);
    await manager.update("d1", DEVICE, {
      data: {
        name: "a",
        apiKey: "k-1",
        issued: "2026-01-02T03:04:05Z",
        meta: '{"b":[2],"a":1}',
        serial: "S1",
      },
      populate: ["x"],
    });
    expect(written).toEqual([
      { via: "update", args: ["d1", DEVICE, { data: { name: "a" }, populate: ["x"] }] },
    ]);
  });

  it("takes nothing or the default on create, and no other value", async () => {
    const { manager, written } = strapiWith({});
    await manager.create(DEVICE, {
      data: { name: "a", apiKey: null, issued: undefined, state: "new", serial: "S1" },
    });
    expect((written[0]!.args[1] as { data: Values }).data).toEqual({
      name: "a",
      apiKey: null,
      issued: undefined,
      serial: "S1",
    });
    await expect(manager.create(DEVICE, { data: { apiKey: "mine" } })).rejects.toMatchObject(
      refused("apiKey", SERVER_MESSAGE),
    );
    await expect(manager.create(DEVICE, { data: { state: "live" } })).rejects.toMatchObject(
      refused("state", SERVER_MESSAGE),
    );
  });

  it("holds a clone to the entry cloned, and lets it give a field given on create", async () => {
    const { manager, written } = strapiWith(STORED);
    await manager.clone("d1", { name: "b", apiKey: "k-1", serial: "S2" }, DEVICE);
    expect(written[0]!.args).toEqual(["d1", { name: "b", serial: "S2" }, DEVICE]);
    await expect(manager.clone("d1", { apiKey: "k-9" }, DEVICE)).rejects.toMatchObject(
      refused("apiKey", SERVER_MESSAGE),
    );
    await manager.clone("d1", undefined, DEVICE);
    expect(written[1]!.args).toEqual(["d1", undefined, DEVICE]);
  });

  it("shows it in the form as one no one edits, after the view is configured too", async () => {
    const { types } = strapiWith(STORED);
    for (const configuration of [
      await types.findConfiguration({ uid: DEVICE }),
      await types.updateConfiguration({ uid: DEVICE }),
    ]) {
      expect(configuration.metadatas.apiKey).toEqual({
        edit: { editable: false, label: "Key" },
        list: { sortable: true },
      });
      expect(configuration.metadatas.name).toMatchObject({ edit: { editable: true } });
      expect(configuration.metadatas.serial).toMatchObject({ edit: { editable: true } });
    }
    expect((await types.findConfiguration({ uid: NOTE })).metadatas.apiKey).toMatchObject({
      edit: { editable: true },
    });
  });

  it("leaves another type's writes, and the service's other methods, alone", async () => {
    const { manager, written } = strapiWith(STORED);
    await manager.update("n1", NOTE, { data: { apiKey: "x" } });
    await manager.publish();
    expect(written.map((w) => w.via)).toEqual(["update", "publish"]);
  });
});

describe("a field given when the entry is created", () => {
  it("is refused by the Content Manager once it would change", async () => {
    const { manager } = strapiWith(STORED);
    await expect(manager.update("d1", DEVICE, { data: { serial: "S2" } })).rejects.toMatchObject(
      refused("serial", CREATION_MESSAGE),
    );
  });

  it("is given with the first version in a locale where each keeps its own", async () => {
    const { manager, written } = strapiWith(STORED);
    await manager.update("d1", DEVICE, { data: { label: "un", serial: "S1" }, locale: "fr" });
    expect((written[0]!.args[2] as { data: Values }).data).toEqual({ label: "un" });
    // The locales share the serial, so another is a change.
    await expect(
      manager.update("d1", DEVICE, { data: { serial: "S2" }, locale: "fr" }),
    ).rejects.toMatchObject(refused("serial", CREATION_MESSAGE));
  });

  it("is refused in a content API update's body as a non-writable key is", async () => {
    const { api, written } = strapiWith(STORED);
    await expect(
      api(DEVICE).update({ request: { body: { data: { name: "a", serial: "S1" } } } }),
    ).rejects.toMatchObject({
      name: "ValidationError",
      message: "Invalid key serial",
      details: { key: "serial", path: "serial", source: "body" },
    });
    expect(written).toEqual([]);
    await expect(api(DEVICE).update({ request: { body: { data: { name: "a" } } } })).resolves.toBe(
      "updated",
    );
    await expect(api(DEVICE).find()).resolves.toBe("found");
  });

  it("is taken by the single type's update that makes its entry, and by none after", async () => {
    const ctx = { request: { body: { data: { domain: "a.example" } } } };
    await expect(strapiWith({}).api(SITE).update(ctx)).resolves.toBe("updated");
    await expect(strapiWith({}, { documentId: "s1" }).api(SITE).update(ctx)).rejects.toMatchObject({
      message: "Invalid key domain",
    });
  });
});
