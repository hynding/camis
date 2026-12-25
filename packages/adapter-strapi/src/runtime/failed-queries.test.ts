import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import type { Database, Model } from "@strapi/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hideQueryValues } from "./failed-queries";
import { openDatabase, SERVERS } from "./__fixtures__/servers";

// A failed query's error (issue #159), as knex and each driver make it: what Strapi logs, and what
// users-permissions' own controllers answer with.

const SECRET = "ada.lovelace@example.test";
const models = [
  {
    uid: "api::reader.reader",
    singularName: "reader",
    tableName: "readers",
    attributes: {
      id: { type: "increments" },
      email: { type: "string", column: { unique: true } },
      age: { type: "integer" },
    },
  },
] as unknown as Model[];

describe.each(SERVERS.filter(({ isolation }) => isolation === undefined))(
  "a failed query on $name",
  (server) => {
    describe.skipIf(server.url === undefined)("", () => {
      let db: Database;
      let directory: string;
      beforeAll(async () => {
        directory = mkdtempSync(join(tmpdir(), "camis-failed-queries-"));
        db = await openDatabase(server, directory, models);
        const strapi = { db };
        hideQueryValues(strapi);
        hideQueryValues(strapi);
        await db.getConnection("readers").delete();
        await db.getConnection("readers").insert({ email: SECRET });
      });
      afterAll(async () => {
        await db.destroy();
        rmSync(directory, { recursive: true, force: true });
      });

      const failure = async (query: () => PromiseLike<unknown>): Promise<Error> => {
        try {
          await query();
        } catch (error) {
          return error as Error;
        }
        throw new Error("the query did not fail");
      };

      it("keeps the statement and the driver's code, and no value anywhere in the error", async () => {
        const error = await failure(() => db.getConnection("readers").insert({ email: SECRET }));
        expect(error.message).toMatch(/insert into .readers. .*(?:\$1|\?).* - [\w:]+/);
        expect(error.stack).toContain(error.message);
        expect((error as { code?: string }).code).toBeTruthy();
        expect(inspect(error, { depth: 5 })).not.toContain(SECRET);
      });

      it("does so in a transaction, whose error is the same one", async () => {
        const error = await failure(() =>
          db.transaction(({ trx }) => trx("readers").insert({ email: SECRET })),
        );
        expect(inspect(error, { depth: 5 })).not.toContain(SECRET);
      });

      it("withholds a statement that may hold a value of its own", async () => {
        const error = await failure(() =>
          db.connection.raw(`select * from readers where no_such_column = '${SECRET}'`),
        );
        expect(error.message).toContain("withheld");
        expect(inspect(error, { depth: 5 })).not.toContain(SECRET);
      });

      it("leaves out a number written into it, and keeps its names and placeholders", async () => {
        const error = await failure(() =>
          db.connection.raw(
            "select 4111111111111111, 1.5e3, 0x41424344 from readers r1 where r1.no_such_column = ? and r1.age in (77,-88)",
            [5],
          ),
        );
        expect(error.message).toMatch(
          /^select \?, \?, \? from readers r1 where r1\.no_such_column = (\$1|\?) and r1\.age in \(\?,-\?\) - /,
        );
        expect(inspect(error, { depth: 5 })).not.toMatch(/4111|41424344|77|88/);
      });

      it("withholds a statement that may hold a value in double quotes, to MySQL a string", async () => {
        const error = await failure(() =>
          db.connection.raw(`select * from readers where no_such_column = "secret_word"`),
        );
        if (server.client === "mysql")
          expect(error.message).toMatch(/^select \[statement withheld/);
        // To the others it is the name of a column, which the schema knows.
        else expect(error.message).toContain(`"secret_word"`);
      });

      it.runIf(server.client === "postgres")("leaves out a value the driver quotes", async () => {
        const error = await failure(() => db.getConnection("readers").where({ age: SECRET }));
        expect(inspect(error, { depth: 5 })).not.toContain(SECRET);
        expect(error.message).toMatch(/ - 22P02/);
      });
    });
  },
);
