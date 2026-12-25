// Keeps a failed query's values out of its error (issue #159), copied into each generated project
// as src/database/failed-queries.ts. knex writes them into the statement the error quotes, and
// PostgreSQL and MySQL quote the one they refused, so a failed insert put an address or a
// password's hash in Strapi's log, and in the answer of the users-permissions controllers that send
// an error's message on. What is left says what failed: the statement with its placeholders, and
// the driver's code.
//
// A query read as a stream (`.stream()`) fails past knex's event, so its error keeps what the
// driver wrote: Strapi sends none, and a project that does must not log that error as it is.

interface FailedQuery {
  sql?: string;
}

/** A driver's error: what the server said is beside its code, and quotes values. */
interface DriverError extends Error {
  code?: string;
  /** PostgreSQL's name for what refused the row: one of the schema's. */
  constraint?: string;
}

/** Where pg and mysql2 repeat the row, the value or the whole statement. */
const QUOTING = ["detail", "where", "internalQuery", "hint", "sql", "sqlMessage"] as const;

/** A number that is no part of a name or a placeholder. */
const NUMBER = /(?<![\w$])\d[\w.]*/g;

/**
 * The statement as the query builder writes it, its values bound to placeholders: a number written
 * into it shows as one too. One that may hold another literal is withheld but for its first word:
 * no masking reads every dialect's strings.
 */
const statement = (sql: string, client: string): string => {
  // To PostgreSQL and SQLite a name may stand in double quotes; to MySQL what does is a string.
  const names = client === "mysql" ? /\$\d+/g : /\$\d+|"[A-Za-z_][A-Za-z0-9_]*"/g;
  if (!/['"$#]|--|\/\*/.test(sql.replace(names, ""))) return sql.replace(NUMBER, "?");
  const verb = /^\s*([A-Za-z]+)/.exec(sql)?.[1]?.toLowerCase();
  return `${verb === undefined ? "" : `${verb} `}[statement withheld: it may hold a value]`;
};

const forgetValues = (error: DriverError, sql: string, client: string): void => {
  const { message, stack } = error;
  // With no code it is the driver's own error (a connection lost), which quotes nothing.
  const said =
    error.code === undefined
      ? message.slice(message.lastIndexOf(" - ") + 3)
      : `${error.code}${error.constraint === undefined ? "" : ` on ${error.constraint}`}`;
  error.message = `${statement(sql, client)} - ${said}`;
  // The stack begins with the message as it was when the driver made the error.
  const frames = stack?.indexOf("\n    at ") ?? -1;
  error.stack = `${error.name}: ${error.message}${frames === -1 ? "" : stack!.slice(frames)}`;
  for (const property of QUOTING)
    if (property in error) (error as unknown as Record<string, unknown>)[property] = undefined;
};

export interface QueriesStrapi {
  db: {
    connection: {
      on(event: "query-error", listener: (error: unknown, query: FailedQuery) => void): unknown;
    };
    dialect: { client: string };
  };
}

/** The Strapi instances listened to already: the extension and camis's safeguards both ask. */
const listening = new WeakSet<object>();

/**
 * Listens for every failed query, before whoever sent it is given its error. Called from a
 * register, which every project runs before it can send any but the schema's.
 */
export const hideQueryValues = (strapi: QueriesStrapi): void => {
  if (listening.has(strapi)) return;
  listening.add(strapi);
  const { db } = strapi;
  db.connection.on("query-error", (error, query) => {
    if (error instanceof Error) forgetValues(error, query.sql ?? "", db.dialect.client);
  });
};
