import { describe, expect, it } from "vitest";
import { JSON_BYTES_VECTORS } from "./json-bytes-vectors";

describe("JSON_BYTES_VECTORS", () => {
  it("counts each value as JavaScript's JSON.stringify writes it, in UTF-8", () => {
    for (const { json, bytes } of JSON_BYTES_VECTORS)
      expect(Buffer.byteLength(JSON.stringify(JSON.parse(json)), "utf8"), json).toBe(bytes);
  });
});
