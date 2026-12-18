import { describe, expect, it } from "vitest";
import { JSON_STORED_VECTORS } from "./json-stored-vectors";

describe("JSON_STORED_VECTORS", () => {
  it("stores each value as JavaScript's JSON.stringify writes it", () => {
    for (const { json, stored } of JSON_STORED_VECTORS)
      expect(JSON.stringify(JSON.parse(json)), json).toBe(stored);
  });
});
