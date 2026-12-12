import type { IssueText } from "./report";

/** The watcher's open issues, by label, with the strapi-php commit each last described. */
export type OpenIssues = {
  drift?: { number: number; head: string };
  oracleBroken?: { number: number; head: string };
};

export type Finding =
  | { kind: "drift"; issue: IssueText; head: string }
  | { kind: "oracle-broken"; issue: IssueText; head: string }
  | { kind: "verified"; head: string };

export type Action =
  | { kind: "open"; issue: IssueText }
  | { kind: "update"; number: number; issue: IssueText; comment: string }
  | { kind: "close"; number: number; comment: string }
  | { kind: "bump" };

/** One standing issue per kind of trouble: opened once, updated when strapi-php moves, closed when it clears. */
const raise = (
  finding: Extract<Finding, { issue: IssueText }>,
  open: { number: number; head: string } | undefined,
): Action[] => {
  if (open === undefined) return [{ kind: "open", issue: finding.issue }];
  if (open.head === finding.head) return [];
  const comment =
    finding.kind === "drift"
      ? `strapi-php moved to ${finding.head} and the replay still differs; the description now lists this run.`
      : `strapi-php moved to ${finding.head} and the oracle still fails; the description now lists this run.`;
  return [{ kind: "update", number: open.number, issue: finding.issue, comment }];
};

export const planActions = (finding: Finding, open: OpenIssues): Action[] => {
  if (finding.kind === "oracle-broken") return raise(finding, open.oracleBroken);
  const recovered: Action[] =
    open.oracleBroken === undefined
      ? []
      : [
          {
            kind: "close",
            number: open.oracleBroken.number,
            comment: `The oracle ran again at ${finding.head}.`,
          },
        ];
  if (finding.kind === "drift") return [...recovered, ...raise(finding, open.drift)];
  const cleared: Action[] =
    open.drift === undefined
      ? []
      : [
          {
            kind: "close",
            number: open.drift.number,
            comment: `Every recorded suite passes against ${finding.head}; the record moves forward.`,
          },
        ];
  return [...recovered, { kind: "bump" }, ...cleared];
};

const HEAD_MARKER = /<!-- strapi-php-watch head=([0-9a-f]+) -->/;

/** The commit an issue the watcher wrote last described. */
export const issueHead = (body: string): string => HEAD_MARKER.exec(body)?.[1] ?? "";
