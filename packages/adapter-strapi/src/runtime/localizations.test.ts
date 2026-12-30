import { describe, expect, it } from "vitest";
import { tellLocalesAlone, type LocalizationsStrapi } from "./localizations";
import { registry } from "./__fixtures__/registry";

// What the Content Manager answers of an entry's other locales. @strapi/admin is not installed
// here: a stand-in takes out what a role may not read as its permissions manager does, but for
// `localizations`, which it passes whole. scripts/admin-roles-smoke.ts asks a real one.

const ARTICLE = "api::article.article";
const MEMO = "api::memo.memo";

type Row = Record<string, unknown>;

interface Manager {
  model: string;
  isAllowed: boolean;
  sanitizeOutput(data: unknown, options?: { action: string }): Promise<unknown>;
}

const managerOf = (types: readonly string[]) => {
  const asked: unknown[] = [];
  const services = registry(
    {
      "admin::permission": {
        conditionProvider: "conditions",
        createPermissionsManager: ({ model }: { model: string }) => ({
          model,
          get isAllowed() {
            return this.model === ARTICLE;
          },
          async sanitizeOutput(data: unknown, options?: unknown): Promise<unknown> {
            asked.push(options);
            const readable = (row: Row): Row =>
              Object.fromEntries(Object.entries(row).filter(([key]) => key !== "body"));
            return Array.isArray(data) ? data.map(readable) : data && readable(data as Row);
          },
        }),
      },
    },
    () => undefined,
  );
  tellLocalesAlone({ get: () => services } as unknown as LocalizationsStrapi, types);
  const service = services.get("admin::permission") as {
    conditionProvider: string;
    createPermissionsManager(of: { model: string }): Manager;
  };
  return {
    asked,
    service,
    manager: (model: string) => service.createPermissionsManager({ model }),
  };
};

const place = {
  id: 2,
  documentId: "a",
  locale: "fr",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-02",
  publishedAt: null,
};
const entry = (): Row => ({
  id: 1,
  documentId: "a",
  title: "t",
  body: "hidden",
  localizations: [{ ...place, status: "draft", title: "t", body: "hidden", seo: { heading: "h" } }],
});

describe("an entry's other locales, as the Content Manager answers them", () => {
  it("are told of by where they are and when they were written, not by what they hold", async () => {
    const { manager, asked } = managerOf([ARTICLE]);
    const options = { action: "read" };
    expect(await manager(ARTICLE).sanitizeOutput(entry(), options)).toEqual({
      id: 1,
      documentId: "a",
      title: "t",
      localizations: [{ ...place, status: "draft" }],
    });
    expect(asked).toEqual([options]);
  });

  it("are so in a list of entries, and in one read with some of their columns", async () => {
    const { manager } = managerOf([ARTICLE]);
    const some = { id: 3, localizations: [{ id: 4, locale: "fr", body: "hidden" }] };
    expect(await manager(ARTICLE).sanitizeOutput([entry(), some])).toEqual([
      { id: 1, documentId: "a", title: "t", localizations: [{ ...place, status: "draft" }] },
      { id: 3, localizations: [{ id: 4, locale: "fr" }] },
    ]);
    expect(await manager(ARTICLE).sanitizeOutput(some)).toEqual({
      id: 3,
      localizations: [{ id: 4, locale: "fr" }],
    });
  });

  it("leaves the stored entry, one without them, and no entry as they are", async () => {
    const { manager } = managerOf([ARTICLE]);
    const stored = entry();
    await manager(ARTICLE).sanitizeOutput(stored);
    expect(stored).toEqual(entry());
    expect(await manager(ARTICLE).sanitizeOutput({ id: 1 })).toEqual({ id: 1 });
    expect(await manager(ARTICLE).sanitizeOutput({ id: 1, localizations: null })).toEqual({
      id: 1,
      localizations: null,
    });
    for (const none of [null, undefined])
      expect(await manager(ARTICLE).sanitizeOutput(none)).toBe(none);
  });

  // A field may have that name on a type that keeps no locales.
  it("leaves a type without locales, and the rest of the service, alone", async () => {
    const { manager, service } = managerOf([ARTICLE]);
    const memo = { id: 1, localizations: [{ note: "its own" }] };
    expect(await manager(MEMO).sanitizeOutput(memo)).toEqual(memo);
    expect(service.conditionProvider).toBe("conditions");
    expect(manager(ARTICLE).isAllowed).toBe(true);
    expect(manager(MEMO).isAllowed).toBe(false);
  });
});
