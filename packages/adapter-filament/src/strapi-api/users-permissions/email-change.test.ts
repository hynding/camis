import { describe, expect, it } from "vitest";
import {
  EMAIL_CHANGE_VECTORS_BUNDLE,
  type ApiStyle,
  type StorageLayout,
} from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "../../generate";
import { EMAIL_CHANGES_DROPPED } from "./email-change";

// accounts.emailChange (#162) in the generated app; what it answers is scripts/php/EmailChangeTest.php.
const generate = (
  bundle: IrBundle,
  options: { apiStyle?: ApiStyle; storageLayout?: StorageLayout; graphql?: boolean } = {},
) => {
  const result = filamentAdapter.generate(bundle, {
    projectName: "p",
    apiStyle: "strapi",
    graphql: true,
    documentation: true,
    ...options,
  });
  return {
    ...result,
    paths: result.files.map((f) => f.path),
    at: (path: string): string => {
      const file = result.files.find((f) => f.path === path);
      if (file === undefined) throw new Error(`not generated: ${path}`);
      return file.content;
    },
  };
};
const plainDocument = { ...EMAIL_CHANGE_VECTORS_BUNDLE.document };
delete plainDocument.accounts;
const plain: IrBundle = { ...EMAIL_CHANGE_VECTORS_BUNDLE, document: plainDocument };
const on = generate(EMAIL_CHANGE_VECTORS_BUNDLE);
const RUNTIME = "app/Support/CamisEmailChanges.php";
const CONFIG = "config/camis-email-change.php";
const REPLACING = "database/migrations/9999_12_31_000002_replace_earlier_email_changes_table.php";

describe("a project that does not ask for it", () => {
  it.each<[string, Parameters<typeof generate>[1]]>([
    ["the Strapi API style", {}],
    ["the Strapi storage layout", { storageLayout: "strapi" }],
    ["the Laravel API style", { apiStyle: "laravel" }],
  ])("has nothing of it, in any file (%s)", (_, options) => {
    const off = generate(plain, options);
    for (const { path, content } of off.files) {
      expect(path).not.toMatch(/email.?changes?/i);
      expect(content, path).not.toMatch(/(?<!onfirm_)email.?changes?\b/i);
    }
    expect(off.gaps.gaps.filter(({ feature }) => feature === "emailChange")).toEqual([]);
  });
});

describe("a project that asks for it", () => {
  it("routes its endpoints to the generated handler, with nothing seeded for a hand", () => {
    const controller = on.at("app/Http/Controllers/Api/CamisEndpoints.php");
    const handler = "\\App\\Support\\CamisEmailChanges::class";
    expect(controller).toContain(
      `'RequestEmailChange' => [${handler}, ['authenticated', 'manager']],`,
    );
    expect(controller).toContain(
      `'ResendEmailChange' => [${handler}, ['authenticated', 'manager']],`,
    );
    expect(controller).toContain(`'ConfirmEmailChange' => [${handler}, null],`);
    expect(on.paths.filter((path) => path.startsWith("app/Hooks/"))).toEqual([]);
    const routes = on.at("routes/api.php");
    expect(routes).toContain("Route::post('/account/email-change', CamisEndpoints::class)");
    expect(routes).toContain("Route::post('/account/email-change/confirm', CamisEndpoints::class)");
  });

  it("keeps the type private but for the address and the expiry, and no stamp", () => {
    const serializer = on.at("app/Http/Serializers/EmailChangeSerializer.php");
    expect(serializer).toContain("newEmail");
    expect(serializer).toMatch(/'tokenHash' => \[[^\]]*'private' => true\]/);
    const migration = on.files.find((f) => f.path.endsWith("_create_email_changes_table.php"));
    expect(migration?.content).toContain("token_hash");
    expect(migration?.content).not.toContain("account_stamp");
    expect(on.at("routes/api.php")).toContain("Route::get('/email-changes',");
    expect(on.at("routes/api.php")).not.toContain("Route::put('/email-changes/{key}'");
  });

  it("deletes a waiting change with the credentials it was asked with, and with the account", () => {
    const credentials = on.at("app/Support/StrapiAccountCredentials.php");
    expect(credentials).toContain(
      `            CamisEmailChanges::forget($user->getKey());
            StrapiSessions::end($user);`,
    );
    // The account's row is held before the change's, as a confirmation holds the two.
    expect(credentials).not.toContain("User::deleting");
    const migration = on.files.find((f) => f.path.endsWith("_create_email_changes_table.php"));
    expect(migration?.content).toContain(
      "$table->foreignId('owner_id')->constrained('users')->cascadeOnDelete();",
    );
    // An event of its own, and no 409, is what a relation's own cascade gives: none is stated here.
    expect(on.paths.filter((path) => path.includes("GuardsDependents"))).toEqual([]);
    expect(on.gaps.gaps.filter(({ feature }) => feature === "onDelete")).toEqual([]);
    expect(on.notices).toBeUndefined();
  });

  it("reads its variables and texts from a config of its own", () => {
    const config = on.at(CONFIG);
    expect(config).toContain("env('CAMIS_EMAIL_CHANGE_URL')");
    expect(config).toContain("env('CAMIS_EMAIL_CHANGE_PER_HOUR')");
    expect(config).toContain("'minutes' => 30,");
    for (const kind of ["link", "taken", "asked", "changed"])
      expect(config).toContain(`'${kind}' => ['subject' => `);
  });

  it("writes a project's own texts and minutes, quotes and all", () => {
    const own = generate({
      ...EMAIL_CHANGE_VECTORS_BUNDLE,
      document: {
        ...EMAIL_CHANGE_VECTORS_BUNDLE.document,
        accounts: {
          emailChange: {
            expiresInMinutes: 60,
            mails: { taken: { subject: "It's {{site}}", text: "One\nTwo \\ three" } },
          },
        },
      },
    }).at(CONFIG);
    expect(own).toContain("'minutes' => 60,");
    expect(own).toContain("'subject' => 'It\\'s {{site}}'");
    expect(own).toContain("'text' => 'One\nTwo \\\\ three'");
  });

  it("describes the three routes in the OpenAPI document", () => {
    const { paths } = JSON.parse(on.at("public/documentation/openapi.json")) as {
      paths: Record<string, { post?: { requestBody?: unknown; responses: object } }>;
    };
    for (const path of ["", "/resend", "/confirm"])
      expect(Object.keys(paths[`/account/email-change${path}`]?.post?.responses ?? {})).toEqual(
        expect.arrayContaining(["200", "400", "415", "429", "503"]),
      );
    expect(paths["/account/email-change"]?.post?.requestBody).toBeDefined();
    expect(paths["/account/email-change/resend"]?.post?.requestBody).toBeUndefined();
    expect(paths["/email-changes"]).toBeDefined();
  });

  it("serves three mutations over GraphQL, and only where GraphQL is served", () => {
    const sdl = on.at("graphql/schema.graphql");
    expect(sdl).toContain(
      "requestEmailChange(email: String!, password: String!): EmailChangeSent!",
    );
    expect(sdl).toContain("resendEmailChange: EmailChangeSent!");
    expect(sdl).toContain("confirmEmailChange(token: String!): EmailChangeConfirmed!");
    expect(/^type EmailChange \{[^}]*\}/m.exec(sdl)?.[0]).not.toContain("tokenHash");
    expect(on.at("app/GraphQL/StrapiGraphqlPlugins.php")).toContain(
      "'emailChange' => CamisEmailChangeMutations::answer($verb, $args, $request),",
    );
    const without = generate(EMAIL_CHANGE_VECTORS_BUNDLE, { graphql: false });
    expect(without.paths.filter((path) => path.startsWith("app/GraphQL/"))).toEqual([]);
  });

  it("deletes each day those that expired, whatever routes/schedule.php holds", () => {
    const provider = "app/Providers/CamisAuthServiceProvider.php";
    expect(on.at(provider)).toContain(
      "        \\App\\Support\\CamisEmailChanges::schedule($this->app);\n",
    );
    expect(on.paths).not.toContain("routes/schedule.php");
    expect(on.at("DEPLOY.md")).toContain("php artisan schedule:run");
  });

  it("replaces a table of the same name that another migration made", () => {
    const [created] = on.files.filter((f) => f.path.endsWith("_create_email_changes_table.php"));
    const replacing = on.at(REPLACING);
    expect(created!.content).toContain("if (Schema::hasTable('email_changes')) {");
    expect(created!.path).toMatch(/\/0001_01_02_\d{6}_create_email_changes_table\.php$/);
    expect(replacing).toContain("glob(__DIR__.'/0001_01_02_*_create_email_changes_table.php')");
    // The columns it takes for the flow's own are the ones the flow's migration makes.
    const made = [
      ...created!.content.matchAll(/\$table->\w+\('(\w+)'(?:, \d+)?\)(->nullable\(\))?/g),
    ].map(([, name, nullable]) => [name!, nullable !== undefined] as const);
    const own = Object.fromEntries<boolean>([
      ["id", false],
      ...made,
      ["created_at", true],
      ["updated_at", true],
    ]);
    const known = [...replacing.matchAll(/'(\w+)' => (true|false),/g)].map(
      ([, name, nullable]) => [name!, nullable === "true"] as const,
    );
    expect(Object.fromEntries(known)).toEqual(own);
    expect(on.at("DEPLOY.md")).toContain("table `email_changes` of its own");
  });

  it("tells who deploys it of its settings", () => {
    const guide = on.at("DEPLOY.md");
    expect(guide).toContain("CAMIS_EMAIL_CHANGE_URL");
    expect(guide).toContain("CAMIS_EMAIL_CHANGE_PER_HOUR");
    // Before the flow is turned on again too: a link mailed before outlives a change of password.
    expect(guide).toContain("Before turning it on again");
    expect(guide).toContain(EMAIL_CHANGES_DROPPED);
    expect(guide).toContain("CAMIS_ENDPOINT_REQUEST_EMAIL_CHANGE_THROTTLE_PER_MINUTE");
  });

  it("leaves the Content-Type Builder the project's own document", () => {
    const builder = on.files.filter((f) => f.path.includes("ContentTypeBuilder"));
    expect(builder.length).toBeGreaterThan(0);
    for (const { path, content } of builder) expect(content, path).not.toContain("tokenHash");
  });

  it("generates the same bytes again", () => {
    expect(generate(EMAIL_CHANGE_VECTORS_BUNDLE).files).toEqual(on.files);
  });
});

describe("a target that serves no such flow", () => {
  const gapsOf = (result: ReturnType<typeof generate>) =>
    result.gaps.gaps.filter(({ feature }) => ["emailChange", "endpoint"].includes(feature));

  it("reports it on the Laravel API style, and generates what it did", () => {
    const laravel = generate(EMAIL_CHANGE_VECTORS_BUNDLE, { apiStyle: "laravel" });
    expect(gapsOf(laravel).map(({ feature }) => feature)).toEqual(["emailChange"]);
    expect(laravel.files).toEqual(generate(plain, { apiStyle: "laravel" }).files);
  });

  it("reports each route on the Strapi storage layout, whose Strapi app serves them", () => {
    const storage = generate(EMAIL_CHANGE_VECTORS_BUNDLE, { storageLayout: "strapi" });
    expect(gapsOf(storage).map(({ location }) => location.rule)).toEqual([
      "RequestEmailChange",
      "ResendEmailChange",
      "ConfirmEmailChange",
    ]);
    expect(storage.paths).not.toContain(RUNTIME);
    // The table is Strapi's, whose rows hold the stamp.
    expect(storage.at("app/Models/EmailChange.php")).toContain("account_stamp");
  });

  it("reports a project without roles", () => {
    const open = generate({ ...EMAIL_CHANGE_VECTORS_BUNDLE, roles: [] });
    expect(gapsOf(open).map(({ feature }) => feature)).toEqual(["emailChange"]);
    expect(open.paths.filter((path) => /email.?change/i.test(path))).toEqual([]);
  });
});
