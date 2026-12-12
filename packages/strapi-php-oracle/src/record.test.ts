import { describe, expect, it } from "vitest";
import { formatRecord, parseRecord, type OracleRecord } from "./record";

const record: OracleRecord = {
  repository: "hynding/strapi-php",
  branch: "main",
  commit: "3e98fbf6e70f490dcf7018ee7a2012971bcc551d",
  version: "5.56.0-beta.1",
  verifiedOn: "2026-12-12",
  toolchain: {
    php: "8.3.6",
    packages: { "doctrine/dbal": "4.6.0", "nikic/fast-route": "1.4.0" },
    laravel: "12.40.0",
    filament: "5.11.3",
  },
  suites: ["i18n", "populate"],
};

describe("parseRecord", () => {
  it("reads a record back from its own formatting", () => {
    expect(parseRecord(JSON.parse(formatRecord(record)))).toEqual({ ok: true, value: record });
  });

  it("names the field that is wrong", () => {
    const result = parseRecord({ ...record, commit: "main" });
    expect(result).toEqual({ ok: false, error: "commit: expected a 40-character commit sha" });
  });

  it("refuses a suite listed twice", () => {
    const result = parseRecord({ ...record, suites: ["populate", "populate"] });
    expect(result).toEqual({ ok: false, error: "suites: populate is listed twice" });
  });
});

describe("formatRecord", () => {
  it("sorts suites and packages so a bump changes only what moved", () => {
    const text = formatRecord({
      ...record,
      toolchain: {
        ...record.toolchain,
        packages: { "nikic/fast-route": "1.4.0", "doctrine/dbal": "4.6.0" },
      },
      suites: ["populate", "i18n"],
    });
    expect(text.indexOf('"doctrine/dbal"')).toBeLessThan(text.indexOf('"nikic/fast-route"'));
    expect(text.indexOf('"i18n"')).toBeLessThan(text.indexOf('"populate"'));
    expect(text.endsWith("}\n")).toBe(true);
  });
});

describe("strapi-php.json", () => {
  it("is a valid record in its own formatting, so the watcher can read and rewrite it", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../strapi-php.json", import.meta.url), "utf8");
    const parsed = parseRecord(JSON.parse(text));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(formatRecord(parsed.value)).toBe(text);
  });
});
