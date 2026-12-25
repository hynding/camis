// Keeps a failed query's values out of its error (issue #159), copied into each generated project
// as src/database/failed-queries.ts. knex writes them into the statement the error quotes, and
// PostgreSQL and MySQL quote the one they refused, so a failed insert put an address or a
// password's hash in Strapi's log, and in the answer of the users-permissions controllers that send
// an error's message on. What is left says what failed: the statement with its placeholders, and
// the driver's code.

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

/**
 * The statement as the query builder writes it, its values bound to placeholders. One that may hold
 * a literal is withheld but for its first word: no masking reads every dialect's strings.
 */
const statement = (sql: string, client: string): string => {
  // To PostgreSQL and SQLite a name may stand in double quotes; to MySQL what does is a string.
  const names = client === "mysql" ? /\$\d+/g : /\$\d+|"[A-Za-z_][A-Za-z0-9_]*"/g;
  if (!/['"$#]|--|\/\*/.test(sql.replace(names, ""))) return sql;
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

interface QueriesStrapi {
  db: {
    connection: {
      on(event: "query-error", listener: (error: unknown, query: FailedQuery) => void): unknown;
    };
    dialect: { client: string };
  };
}

interface QueriesPlugin {
  register?: ((deps: { strapi: unknown }) => unknown) | undefined;
}

/**
 * Listens for every failed query, before whoever sent it is given its error. From a plugin's
 * register, which every project runs before it can send any but the schema's.
 */
export const hideQueryValues = (plugin: QueriesPlugin): void => {
  const { register } = plugin;
  plugin.register = async (deps) => {
    const { db } = deps.strapi as QueriesStrapi;
    db.connection.on("query-error", (error, query) => {
      if (error instanceof Error) forgetValues(error, query.sql ?? "", db.dialect.client);
    });
    await register?.(deps);
  };
};
