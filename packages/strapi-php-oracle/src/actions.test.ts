import { describe, expect, it } from "vitest";
import { planActions, type OpenIssues } from "./actions";
import type { IssueText } from "./report";

const drift: IssueText = {
  title: "drift",
  body: "<!-- strapi-php-watch head=bbb -->\nbody",
  labels: ["strapi-php-drift"],
};
const broken: IssueText = {
  title: "broken",
  body: "<!-- strapi-php-watch head=bbb -->\nbody",
  labels: ["strapi-php-oracle-broken"],
};
const none: OpenIssues = {};

describe("planActions", () => {
  it("opens a drift issue when none is open", () => {
    expect(planActions({ kind: "drift", issue: drift, head: "bbb" }, none)).toEqual([
      { kind: "open", issue: drift },
    ]);
  });

  it("updates the open drift issue and comments, so you hear that strapi-php moved again", () => {
    const open: OpenIssues = { drift: { number: 7, head: "aaa" } };
    expect(planActions({ kind: "drift", issue: drift, head: "bbb" }, open)).toEqual([
      {
        kind: "update",
        number: 7,
        issue: drift,
        comment:
          "strapi-php moved to bbb and the replay still differs; the description now lists this run.",
      },
    ]);
  });

  it("leaves the open drift issue alone when the replay saw the same commit", () => {
    expect(
      planActions(
        { kind: "drift", issue: drift, head: "bbb" },
        { drift: { number: 7, head: "bbb" } },
      ),
    ).toEqual([]);
  });

  it("closes a broken-oracle issue once the oracle runs again, whatever it found", () => {
    const open: OpenIssues = { oracleBroken: { number: 3, head: "aaa" } };
    expect(planActions({ kind: "drift", issue: drift, head: "bbb" }, open)).toEqual([
      { kind: "close", number: 3, comment: "The oracle ran again at bbb." },
      { kind: "open", issue: drift },
    ]);
  });

  it("raises a broken oracle on its own issue and leaves a drift issue open", () => {
    const open: OpenIssues = { drift: { number: 7, head: "aaa" } };
    expect(planActions({ kind: "oracle-broken", issue: broken, head: "bbb" }, open)).toEqual([
      { kind: "open", issue: broken },
    ]);
  });

  it("moves the record forward and closes what is open once everything passes", () => {
    const open: OpenIssues = {
      drift: { number: 7, head: "aaa" },
      oracleBroken: { number: 3, head: "aaa" },
    };
    expect(planActions({ kind: "verified", head: "bbb" }, open)).toEqual([
      { kind: "close", number: 3, comment: "The oracle ran again at bbb." },
      { kind: "bump" },
      {
        kind: "close",
        number: 7,
        comment: "Every recorded suite passes against bbb; the record moves forward.",
      },
    ]);
  });
});
