// Many-to-many relations of a type to itself (issue #170) on the given dialect: the generated schema
// typechecks and is pushed, and the links written through its tables are each relation's own, read
// from both sides, beside a relation between two types. CI's adapter-express-boot
// workflow runs it as a step of its own on every leg:
// `pnpm --filter @camis/adapter-express smoke:links <dialect>`.
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import type { Dialect } from "../src/dialect";
import { fail, smokeProject } from "./smoke-project";

const manyToMany = (name: string, target: string, inverse: string): Field => ({
  type: "relation",
  name,
  relationKind: "manyToMany",
  target,
  inverse,
});
const title: Field = { type: "string", name: "title" };
const bundle: IrBundle = {
  document: {
    version: 1,
    components: [],
    contentTypes: [
      {
        // A name whose keys Drizzle would give names MySQL refuses.
        name: "ActivitySession",
        kind: "collection",
        fields: [
          title,
          manyToMany("related", "ActivitySession", "relatedTo"),
          manyToMany("follows", "ActivitySession", "followedBy"),
        ],
      },
      {
        name: "Post",
        kind: "collection",
        fields: [title, manyToMany("tags", "Tag", "posts")],
      },
      { name: "Tag", kind: "collection", fields: [title] },
    ],
  },
  roles: [],
};

// Run in the project, with its own Drizzle and driver.
const CHECK = `import { eq } from "drizzle-orm";
import { db } from "./src/db/client";
import * as schema from "./src/db/schema";

const { activity_sessions: sessions, activity_session_activity_session_related_lnk: related } = schema;
const { activity_session_activity_session_follows_lnk: follows, posts, tags, post_tag } = schema;
await db.insert(sessions).values([{ title: "a" }, { title: "b" }, { title: "c" }]);
const id = Object.fromEntries((await db.select().from(sessions)).map((row) => [row.title, row.id]));
await db.insert(related).values([
  { activity_session_id: id.a, inv_activity_session_id: id.b },
  { activity_session_id: id.b, inv_activity_session_id: id.c },
]);
const linked = await db.select({ title: sessions.title }).from(related)
  .innerJoin(sessions, eq(sessions.id, related.inv_activity_session_id)).where(eq(related.activity_session_id, id.b));
const linking = await db.select({ title: sessions.title }).from(related)
  .innerJoin(sessions, eq(sessions.id, related.activity_session_id)).where(eq(related.inv_activity_session_id, id.b));

await db.insert(posts).values({ title: "post" });
await db.insert(tags).values([{ title: "red" }, { title: "blue" }]);
const post = (await db.select().from(posts))[0].id;
const tag = Object.fromEntries((await db.select().from(tags)).map((row) => [row.title, row.id]));
await db.insert(post_tag).values({ post_id: post, tag_id: tag.red });
await db.insert(follows).values({ activity_session_id: id.c, inv_activity_session_id: id.a });
const followed = await db.select({ title: sessions.title }).from(follows)
  .innerJoin(sessions, eq(sessions.id, follows.inv_activity_session_id));
const tagged = await db.select({ title: tags.title }).from(post_tag).innerJoin(tags, eq(tags.id, post_tag.tag_id));

let refused = false;
try {
  await db.insert(related).values({ activity_session_id: id.a, inv_activity_session_id: 999 });
} catch {
  refused = true;
}
const answers = { linked, linking, followed, tagged, refused };
const expected = { linked: [{ title: "c" }], linking: [{ title: "a" }], followed: [{ title: "a" }], tagged: [{ title: "red" }], refused: true };
if (JSON.stringify(answers) !== JSON.stringify(expected)) {
  console.error("links read", JSON.stringify(answers));
  process.exit(1);
}
process.exit(0);
`;

const run = async (dialect: Dialect): Promise<void> => {
  const project = await smokeProject(bundle, dialect, "links", 0);
  try {
    await writeFile(join(project.dir, "check-links.ts"), CHECK);
    const checked = spawnSync("npx", ["tsx", "check-links.ts"], {
      cwd: project.dir,
      stdio: "inherit",
      env: project.env,
    });
    if (checked.status !== 0) fail("the links are not each relation's own");
    console.log(`link smoke (${dialect}): OK`);
  } finally {
    await project.stop();
  }
};

await run((process.argv[2] ?? "sqlite") as Dialect);
