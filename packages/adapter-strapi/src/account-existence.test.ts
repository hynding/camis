import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";
import { ACCOUNT_EXISTENCE_GAP } from "./account-existence";
import { blog } from "./__fixtures__/blog";
import { ownershipBundle } from "./__fixtures__/ownership";

// Strapi's users-permissions answers a taken address, an account still to be confirmed and a
// blocked one each with its own error. Equalising sign-in alone would hide nothing while
// registration still names a taken address, so the generated project keeps Strapi's answers and
// the report says so (issue #140).
describe("account existence on Strapi", () => {
  const result = strapiAdapter.generate({ document: blog, roles: [] }, { projectName: "blog" });

  it("reports that Strapi's own auth answers tell whether an account exists", () => {
    expect(result.gaps.gaps.filter((g) => g.feature === "accountExistence")).toEqual([
      ACCOUNT_EXISTENCE_GAP,
    ]);
    expect(ACCOUNT_EXISTENCE_GAP.severity).toBe("downgrade");
    for (const answer of [
      "Email or Username are already taken",
      "Your account email is not confirmed",
      "Your account has been blocked by an administrator",
      "Already confirmed",
    ])
      expect(ACCOUNT_EXISTENCE_GAP.message).toContain(answer);
  });

  it("is reported for a project with roles too", () => {
    const owned = strapiAdapter.generate(ownershipBundle, { projectName: "notes" });
    expect(owned.gaps.gaps.filter((g) => g.feature === "accountExistence")).toHaveLength(1);
  });
});
