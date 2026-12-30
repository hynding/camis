import { describe, expect, it } from "vitest";
import { EMAIL_ADDRESS_VECTORS } from "./index";

describe("EMAIL_ADDRESS_VECTORS", () => {
  it("stores an address in lower case, and none outside printable ASCII or 254 characters", () => {
    for (const { address, stored } of EMAIL_ADDRESS_VECTORS) {
      if (stored === null) continue;
      expect(stored).toBe(address.toLowerCase());
      expect(address).toMatch(/^[\x21-\x7e]{1,254}$/);
    }
  });

  it("names each address once", () => {
    const addresses = EMAIL_ADDRESS_VECTORS.map(({ address }) => address);
    expect(new Set(addresses).size).toBe(addresses.length);
  });
});
