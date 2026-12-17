import {
  TIER_BYTES,
  UNIQUE_INDEX_LIMIT,
  WORST_CASE_BYTES_PER_CHARACTER,
  stringsBeyondColumns,
  uniqueTextsBeyondIndex,
  type LocatedString,
  type LocatedUniqueText,
} from "@camis/adapter-kernel";
import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import type { Dialect } from "./dialect";

const message = ({ location, maxLength, column }: LocatedString): string =>
  column.kind === "string"
    ? `"${location.field}" is declared unique and bounded at ${maxLength} characters, more than a unique index holds (${UNIQUE_INDEX_LIMIT}); the Drizzle schema sizes it to what a unique index holds, a varchar(${column.length}), and the API refuses a value longer than ${column.length} characters`
    : `"${location.field}" is bounded at ${maxLength} characters, more than MySQL's largest text type (longtext, ${TIER_BYTES.large} bytes at up to ${WORST_CASE_BYTES_PER_CHARACTER} bytes a character) holds; the Drizzle schema makes it a longtext, which MySQL refuses a larger value in rather than truncating`;

const uniqueText = ({ location, maxLength, length }: LocatedUniqueText): string =>
  `"${location.field}" is a unique text ${maxLength === undefined ? "with no bound" : `bounded at ${maxLength} characters`}, longer than a unique index holds (${UNIQUE_INDEX_LIMIT}); the Drizzle schema keeps it in a varchar(${length}), and the API refuses a value longer than ${length} characters`;

/**
 * A string bound no column the Drizzle schema can give it holds, located: on MySQL a unique string
 * past what an index holds and a string past the largest text type; on PostgreSQL, whose text holds
 * any bound, a unique string only. SQLite's text holds any bound, indexed or not.
 */
export const expressStringLengthGaps = (doc: IrDocument, dialect: Dialect): CapabilityGap[] => [
  ...stringsBeyondColumns(doc)
    .filter(
      (located) => dialect === "mysql" || (dialect === "pgsql" && located.column.kind === "string"),
    )
    .map(
      (located): CapabilityGap => ({
        feature: "stringLength",
        location: located.location,
        severity: "downgrade",
        message: message(located),
      }),
    ),
  // A unique text is a varchar on MySQL and PostgreSQL only; SQLite indexes a text of any length.
  ...(dialect === "sqlite" ? [] : uniqueTextsBeyondIndex(doc)).map(
    (located): CapabilityGap => ({
      feature: "uniqueText",
      location: located.location,
      severity: "downgrade",
      message: uniqueText(located),
    }),
  ),
];
