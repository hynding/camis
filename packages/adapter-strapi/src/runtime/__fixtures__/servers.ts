import { join } from "node:path";
import { Database, type Model } from "@strapi/database";

// The databases a runtime's tests run on, through Strapi's own query engine: a throwaway SQLite
// file, and PostgreSQL and MySQL where CAMIS_TEST_POSTGRES_URL and CAMIS_TEST_MYSQL_URL name a
// server.

export type Server = {
  name: string;
  client: "sqlite" | "postgres" | "mysql";
  url: string | undefined;
  /** The isolation level every transaction runs at, where not the server's default. */
  isolation?: "READ COMMITTED" | "REPEATABLE READ";
};

// PostgreSQL defaults to read committed, MySQL to repeatable read: each runs at both.
export const SERVERS: Server[] = [
  { name: "SQLite", client: "sqlite", url: "" },
  { name: "PostgreSQL", client: "postgres", url: process.env.CAMIS_TEST_POSTGRES_URL },
  {
    name: "PostgreSQL, repeatable read",
    client: "postgres",
    url: process.env.CAMIS_TEST_POSTGRES_URL,
    isolation: "REPEATABLE READ",
  },
  { name: "MySQL", client: "mysql", url: process.env.CAMIS_TEST_MYSQL_URL },
  {
    name: "MySQL, read committed",
    client: "mysql",
    url: process.env.CAMIS_TEST_MYSQL_URL,
    isolation: "READ COMMITTED",
  },
];

/** Each new connection set to the server's isolation level, as a deployment may configure it. */
const isolated = ({ client, isolation }: Server) =>
  isolation === undefined
    ? {}
    : {
        afterCreate: (
          connection: { query(sql: string, done: (error: Error | null) => void): void },
          done: (error: Error | null, connection: unknown) => void,
        ): void => {
          // Not returned: the pool would await mysql2's query, which refuses to be awaited.
          connection.query(
            client === "postgres"
              ? `SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL ${isolation}`
              : `SET SESSION TRANSACTION ISOLATION LEVEL ${isolation}`,
            (error) => done(error, connection),
          );
        },
      };

const quiet = () => undefined;

/** A server's URL as the connection Strapi's dialects take: they set options on it. */
const serverConnection = (url: string) => {
  const { hostname, port, username, password, pathname } = new URL(url);
  return {
    host: hostname,
    port: Number(port),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: pathname.slice(1),
  };
};

/** A database over the server, its tables made (or brought up to date) from the models. */
export const openDatabase = async (
  server: Server,
  directory: string,
  models: Model[],
): Promise<Database> => {
  const { client, url } = server;
  const database = new Database({
    connection:
      client === "sqlite"
        ? {
            client,
            connection: { filename: join(directory, "test.db") },
            useNullAsDefault: true,
          }
        : {
            client,
            connection: serverConnection(url!),
            pool: { min: 0, max: 10, ...isolated(server) },
          },
    settings: { runMigrations: false, migrations: { dir: directory } },
    logger: { info: quiet, warn: quiet, debug: quiet, error: quiet },
  } as ConstructorParameters<typeof Database>[0]);
  await database.init({ models });
  await database.schema.sync();
  return database;
};
