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
  [DEVICE]: {
    server: ["apiKey", "state", "issued", "meta", "day", "at"],
    creation: ["serial", "label", "slug"],
  },
  [SITE]: { server: [], creation: ["domain", "motto"] },
};

interface Lookup {
  documentId?: string;
  filters?: { documentId?: string };
  locale?: string;
  status?: string;
  limit?: number;
}

/** Entries by document, each one's versions by locale: a draft, unless its `status` says published. */
type Documents = Record<string, Record<string, Values>>;

/**
 * Strapi's document service over them: `locale: "*"` is every locale to findMany, and one no
 * version is in to findOne and findFirst, whose lookup is by equality.
 */
const documentService = (documents: Documents) => {
  const versions = ({ documentId, filters, locale, status = "draft" }: Lookup) =>
    Object.entries(documents)
      .filter(([id]) => id === (documentId ?? filters?.documentId ?? id))
      .flatMap(([id, held]) =>
        Object.entries(held).map(([at, values]) => ({ documentId: id, locale: at, ...values })),
      )
      .filter((version) => version.locale === (locale || "en"))
      .filter((version) => ((version as Values).status ?? "draft") === status);
  return {
    findOne: async (lookup: Lookup) => versions(lookup)[0] ?? null,
    findFirst: async (lookup: Lookup) => versions(lookup)[0] ?? null,
    findMany: async ({ limit, ...lookup }: Lookup) =>
      (lookup.locale === "*"
        ? [...new Set(Object.values(documents).flatMap((held) => Object.keys(held)))].flatMap(
            (locale) => versions({ ...lookup, locale }),
          )
        : versions(lookup)
      ).slice(0, limit),
  };
};

/** A Strapi with one stored device a locale, and what reached its Content Manager's own services. */
const strapiWith = (
  stored: Record<string, Values>,
  sites: Record<string, Values> = {},
  hidden?: readonly string[],
  meanwhile?: () => void,
) => {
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
  /** The entry's rows as a locking read finds them, `meanwhile` committing once it has its lock. */
  const rows = (uid: string) => {
    const query = {
      select: () => query,
      where: () => query,
      forUpdate: () => {
        written.push({ via: "lock", args: [uid] });
        return query;
      },
      execute: async () => {
        const found = Object.keys(uid === SITE ? sites : stored).map((locale) => ({ locale }));
        meanwhile?.();
        return found;
      },
    };
    return query;
  };
  const strapi = {
    db: {
      dialect: { client: "postgres" },
      inTransaction: () => false,
      transaction: async (work: (scope: object) => Promise<unknown>) => {
        const raw = async (sql: string) => written.push({ via: sql, args: [] });
        return work({ trx: { raw } });
      },
      queryBuilder: rows,
    },
    get: (name: "services" | "controllers") => ({
      extend: (uid: string, wrap: (current: never) => object) => {
        const held = name === "services" ? services : controllers;
        held[uid] = wrap(held[uid] as never);
      },
    }),
    contentTypes: {
      [DEVICE]: {
        kind: "collectionType",
        options: { draftAndPublish: true },
        attributes: {
          name: { type: "string" },
          apiKey: { type: "string" },
          state: { type: "enumeration", default: "new" },
          issued: { type: "datetime" },
          meta: { type: "json" },
          serial: { type: "string" },
          label: { type: "string", pluginOptions: { i18n: { localized: true } } },
          slug: { type: "uid", pluginOptions: { i18n: { localized: false } } },
          day: { type: "date" },
          at: { type: "time" },
        },
      },
      [SITE]: {
        kind: "singleType",
        attributes: {
          domain: { type: "string" },
          motto: { type: "string", pluginOptions: { i18n: { localized: true } } },
        },
      },
    },
    documents: (uid: string) =>
      documentService(
        uid === SITE
          ? Object.keys(sites).length === 0
            ? {}
            : { s1: sites }
          : Object.keys(stored).length === 0
            ? {}
            : { d1: stored },
      ),
    requestContext: {
      get: () => (hidden === undefined ? undefined : { state: { userAbility: hidden } }),
    },
    plugin: () => ({
      service: () => ({
        getDefaultLocale: async () => "en",
        create: ({ userAbility }: { userAbility: readonly string[] }) => ({
          cannot: {
            read: (_entity: null, field?: string) =>
              userAbility.includes("*") || (field !== undefined && userAbility.includes(field)),
          },
        }),
      }),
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
    slug: "one",
    day: "2026-01-02",
    at: "10:20:00.000",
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

  it("reads a date and a time as Strapi stores them, whichever way they are written", async () => {
    const { manager, written } = strapiWith(STORED);
    for (const data of [
      { day: "2026-01-02" },
      { day: "2026-01-02T03:04:05.000Z" },
      { day: new Date("2026-01-02T00:00:00.000Z") },
      { at: "10:20" },
      { at: "10:20:00" },
      { at: "10:20:00.0" },
      { at: "10:20:00.000" },
    ])
      await manager.update("d1", DEVICE, { data });
    expect(written.map(({ args }) => (args[2] as { data: Values }).data)).toEqual(
      Array.from({ length: 7 }, () => ({})),
    );
    for (const data of [
      { day: "2026-01-03" },
      { at: "10:21" },
      { at: "10:20:01" },
      { at: "10:20:00.1" },
      { at: "10:20:00.001" },
    ])
      await expect(manager.update("d1", DEVICE, { data })).rejects.toMatchObject(
        refused(Object.keys(data)[0]!, SERVER_MESSAGE),
      );
  });

  it("answers a value alike, right or wrong, where the editor may not read the field", async () => {
    const { manager, written } = strapiWith(STORED, {}, ["apiKey", "serial"]);
    for (const [serial, locale] of [
      ["S1", "en"],
      ["S1", "fr"],
      ["S2", "en"],
      [null, "en"],
    ])
      await expect(
        manager.update("d1", DEVICE, { data: { serial }, locale }),
      ).rejects.toMatchObject(refused("serial", CREATION_MESSAGE));
    // One they may read is sent back as it is, and a new entry has nothing to tell of. Strapi's
    // form shows a non-writable attribute whatever fields the editor may read, and sends it back.
    await manager.update("d1", DEVICE, { data: { name: "a", apiKey: "k-1", label: "one" } });
    await manager.create(DEVICE, { data: { serial: "S9", apiKey: null } });
    expect(written.map((w) => w.via)).toEqual(["update", "create"]);

    // One who may read none of the type is shown none of it.
    const blind = strapiWith(STORED, {}, ["*"]).manager;
    for (const apiKey of ["k-1", "k-2"]) {
      const answer = refused("apiKey", SERVER_MESSAGE);
      await expect(blind.update("d1", DEVICE, { data: { apiKey } })).rejects.toMatchObject(answer);
      await expect(blind.clone("d1", { apiKey }, DEVICE)).rejects.toMatchObject(answer);
    }
  });

  it("holds the first version in a locale to what the entry's other versions share", async () => {
    const { manager, written } = strapiWith(STORED);
    await manager.update("d1", DEVICE, {
      data: { name: "un", apiKey: "k-1", state: "live" },
      locale: "fr",
    });
    expect((written[0]!.args[2] as { data: Values }).data).toEqual({ name: "un" });
    for (const [key, value] of [
      ["apiKey", "k-2"],
      ["state", "new"],
    ] as const)
      await expect(
        manager.update("d1", DEVICE, { data: { [key]: value }, locale: "fr" }),
      ).rejects.toMatchObject(refused(key, SERVER_MESSAGE));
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
    // Strapi keeps a uid in each locale whatever the attribute's option says.
    await manager.update("d1", DEVICE, {
      data: { label: "un", slug: "un", serial: "S1" },
      locale: "fr",
    });
    expect((written.at(-1)!.args[2] as { data: Values }).data).toEqual({
      label: "un",
      slug: "un",
    });
    // The locales share the serial, so another is a change.
    await expect(
      manager.update("d1", DEVICE, { data: { serial: "S2" }, locale: "fr" }),
    ).rejects.toMatchObject(refused("serial", CREATION_MESSAGE));
  });

  const update = (data: Values, locale?: string, id: string | undefined = "d1") => ({
    params: id === undefined ? {} : { id },
    query: locale === undefined ? {} : { locale },
    request: { body: { data } },
  });
  const invalidKey = (key: string) => ({
    name: "ValidationError",
    message: `Invalid key ${key}`,
    details: { key, path: key, source: "body" },
  });

  it("is refused in a content API update's body as a non-writable key is", async () => {
    const { api, written } = strapiWith(STORED);
    for (const [data, key] of [
      [{ name: "a", serial: "S1" }, "serial"],
      [{ label: "two" }, "label"],
    ] as const)
      for (const locale of [undefined, "en"])
        await expect(api(DEVICE).update(update(data, locale))).rejects.toMatchObject(
          invalidKey(key),
        );
    expect(written).toEqual([]);
    await expect(api(DEVICE).update(update({ name: "a" }))).resolves.toBe("updated");
    await expect(api(DEVICE).find()).resolves.toBe("found");
    // Its own, or users-permissions deletes the action's permissions at the next boot.
    expect(Object.keys(api(DEVICE)).sort()).toEqual(["find", "update"]);
  });

  it("is taken by the content API with the first version in a locale, unless shared", async () => {
    const { api } = strapiWith(STORED);
    await expect(api(DEVICE).update(update({ label: "un", slug: "un" }, "fr"))).resolves.toBe(
      "updated",
    );
    // No locale is the default one, which the entry may have no version in.
    const french = strapiWith({ fr: STORED.en }).api(DEVICE);
    await expect(french.update(update({ label: "un" }))).resolves.toBe("updated");
    await expect(
      api(DEVICE).update(update({ label: "un", serial: "S1" }, "fr")),
    ).rejects.toMatchObject(invalidKey("serial"));
    // No version of the entry at all, or no one locale: nothing is created.
    await expect(api(DEVICE).update(update({ label: "un" }, "fr", "d2"))).rejects.toMatchObject(
      invalidKey("label"),
    );
    await expect(api(DEVICE).update(update({ label: "un" }, "*"))).rejects.toMatchObject(
      invalidKey("label"),
    );
  });

  it("is taken by the single type's update that makes its entry, and by none after", async () => {
    const made = { en: { domain: "a.example", motto: "a" } };
    const given = (data: Values, locale?: string) => ({ ...update(data, locale), params: {} });
    await expect(
      strapiWith({})
        .api(SITE)
        .update(given({ domain: "a.example" })),
    ).resolves.toBe("updated");
    const { api } = strapiWith({}, made);
    for (const [data, locale, key] of [
      [{ domain: "b.example" }, undefined, "domain"],
      [{ motto: "b" }, undefined, "motto"],
      [{ domain: "b.example" }, "fr", "domain"],
    ] as const)
      await expect(api(SITE).update(given(data, locale))).rejects.toMatchObject(invalidKey(key));
    await expect(api(SITE).update(given({ motto: "b" }, "fr"))).resolves.toBe("updated");
  });

  const LOCKED = ["SET TRANSACTION ISOLATION LEVEL READ COMMITTED", "lock", "lock"];

  it("is given once by two first versions of a locale at a time, the entry's rows held", async () => {
    const alone = strapiWith(STORED);
    await alone.manager.update("d1", DEVICE, { data: { label: "un" }, locale: "fr" });
    await alone.api(DEVICE).update(update({ label: "un" }, "fr"));
    expect(alone.written.map((w) => w.via)).toEqual([...LOCKED, "update", ...LOCKED, "api update"]);

    // Another request's version is committed while this one waits for the lock.
    const raced = (locale: string) => {
      const stored: Record<string, Values> = locale === "fr" ? { ...STORED } : { de: STORED.en };
      return strapiWith(stored, {}, undefined, () => {
        stored[locale] = { ...STORED.en, label: "first" };
      });
    };
    for (const locale of ["fr", undefined]) {
      const manager = raced(locale ?? "en");
      await expect(
        manager.manager.update("d1", DEVICE, { data: { label: "un" }, locale }),
      ).rejects.toMatchObject(refused("label", CREATION_MESSAGE));
      const api = raced(locale ?? "en");
      await expect(api.api(DEVICE).update(update({ label: "un" }, locale))).rejects.toMatchObject(
        invalidKey("label"),
      );
      for (const { written } of [manager, api]) expect(written.map((w) => w.via)).toEqual(LOCKED);
    }
  });

  it("takes no lock for any other update", async () => {
    const { api, manager, written } = strapiWith(STORED);
    await manager.update("d1", DEVICE, { data: { name: "a", label: "one" } });
    await manager.update("d1", DEVICE, { data: { name: "a", serial: "S1" }, locale: "fr" });
    await api(DEVICE).update(update({ name: "a" }, "fr"));
    await strapiWith({})
      .api(SITE)
      .update({ params: {}, request: { body: { data: { domain: "a" } } } });
    expect(written.map((w) => w.via)).toEqual(["update", "update", "api update"]);
  });

  it("is held to by a published version left without its draft", async () => {
    const published = { ...STORED.en, status: "published" };
    const { api, manager, written } = strapiWith({ en: published });
    for (const [data, why] of [
      [{ label: "two" }, CREATION_MESSAGE],
      [{ serial: "S2" }, CREATION_MESSAGE],
      [{ apiKey: "k-2" }, SERVER_MESSAGE],
    ] as const) {
      const key = Object.keys(data)[0]!;
      for (const locale of key === "label" ? ["en"] : ["en", "fr"])
        await expect(
          manager.update("d1", DEVICE, { data: { ...data }, locale }),
        ).rejects.toMatchObject(refused(key, why));
    }
    await expect(api(DEVICE).update(update({ label: "two" }))).rejects.toMatchObject(
      invalidKey("label"),
    );
    // Its new draft takes from the form what Strapi does not copy from another version.
    await manager.update("d1", DEVICE, { data: { name: "a", label: "one", serial: "S1" } });
    expect(written.map(({ args }) => (args[2] as { data: Values }).data)).toEqual([
      { name: "a", label: "one" },
    ]);
  });
});
