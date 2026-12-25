import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { permissionsBundle } from "./__fixtures__/permissions";

const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Article",
        kind: "collection",
        fields: [{ type: "string", name: "title", required: true }],
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [{ type: "string", name: "label", required: true }],
      },
    ],
    components: [],
  },
  roles: [],
};

describe("filamentAdapter", () => {
  const result = filamentAdapter.generate(bundle, { projectName: "blog" });
  const paths = result.files.map((f) => f.path);

  it("emits a model, an ordinal migration, and a resource set per content type", () => {
    expect(paths).toContain("app/Models/Article.php");
    expect(paths).toContain("database/migrations/0001_01_02_000001_create_articles_table.php");
    expect(paths).toContain("database/migrations/0001_01_02_000002_create_tags_table.php");
    expect(paths).toContain("app/Filament/Resources/Articles/ArticleResource.php");
  });
  it("builds a manifest and an empty gap report (scalars only)", () => {
    expect(result.manifest.files.length).toBe(result.files.length);
    expect(result.gaps).toEqual({ target: "filament", gaps: [] });
  });
  it("keeps a field with a source editor as its type, reporting the default input it shows", () => {
    const rated = filamentAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "Film",
              kind: "collection",
              fields: [
                { type: "integer", name: "rating", editor: { name: "plugin::stars.rating" } },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      },
      { projectName: "films" },
    );
    expect(rated.gaps.gaps.map((g) => g.feature)).toEqual(["fieldEditor"]);
    expect(rated.gaps.gaps[0]?.message).toContain(
      "unless app/CustomFields/Registrations.php registers it",
    );
    // The project's registered input, as Strapi's admin uses a custom field's; its type's own else.
    const form = rated.files.find((f) => f.path.endsWith("Schemas/FilmForm.php"));
    expect(form?.content).toContain(
      "(\\App\\Support\\CustomFields::input('plugin::stars.rating', 'rating', []) ?? TextInput::make('rating')->numeric())",
    );
    expect(rated.files.map((f) => f.path)).toContain("app/Support/CustomFields.php");
    const registrations = rated.files.find((f) => f.path === "app/CustomFields/Registrations.php");
    expect(registrations?.mode).toBe("seed");
    expect(registrations?.content).toContain("CustomFields::register([");
  });
  it("is deterministic / idempotent", () => {
    expect(filamentAdapter.generate(bundle, { projectName: "blog" })).toEqual(result);
  });
});

const relBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Article",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          {
            type: "relation",
            name: "author",
            relationKind: "manyToOne",
            target: "Author",
            inverse: "articles",
          },
          {
            type: "relation",
            name: "tags",
            relationKind: "manyToMany",
            target: "Tag",
            inverse: "articles",
          },
          { type: "component", name: "seo", component: "Seo", repeatable: false },
        ],
      },
      {
        name: "Author",
        kind: "collection",
        fields: [{ type: "string", name: "name", required: true }],
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [{ type: "string", name: "label", required: true }],
      },
    ],
    components: [{ name: "Seo", fields: [{ type: "string", name: "metaTitle" }] }],
  },
  roles: [],
};

describe("filamentAdapter relations + gaps", () => {
  const result = filamentAdapter.generate(relBundle, { projectName: "blog" });
  const paths = result.files.map((f) => f.path);
  it("emits a pivot migration after the content-type migrations", () => {
    expect(paths).toContain("database/migrations/0001_01_02_000004_create_article_tag_table.php");
  });
  it("injects the author_id FK into the articles migration", () => {
    const mig = result.files.find((f) => f.path.endsWith("create_articles_table.php"))!.content;
    expect(mig).toContain("$table->foreignId('author_id')->nullable()->constrained('authors');");
  });
  it("flattens the component field into embedded columns instead of a capability gap", () => {
    expect(result.gaps.gaps).toEqual([]);
    const mig = result.files.find((f) => f.path.endsWith("create_articles_table.php"))!.content;
    expect(mig).toContain("$table->string('seo_meta_title')->nullable();");
  });
});

describe("filamentAdapter permissions", () => {
  const result = filamentAdapter.generate(permissionsBundle, { projectName: "blog" });
  const paths = result.files.map((f) => f.path);
  it("emits the seeder, policy, and Ring1 support file", () => {
    expect(paths).toContain("database/seeders/RolePermissionSeeder.php");
    expect(paths).toContain("app/Policies/ArticlePolicy.php");
    expect(paths).toContain("app/Support/Ring1.php");
  });
  it("has no gaps for the user.*/record.* fixture", () => {
    expect(result.gaps.gaps).toEqual([]);
  });
});

describe("filamentAdapter AI fields", () => {
  it("emits the AI provider + observer and marks the model observed for an AI content type", () => {
    const r = filamentAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "Article",
              kind: "collection",
              fields: [
                { type: "text", name: "body" },
                {
                  type: "text",
                  name: "summary",
                  ai: { prompt: "Sum {{body}}", trigger: "onCreate" },
                },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      } as never,
      { projectName: "blog" },
    );
    const paths = r.files.map((f) => f.path);
    expect(paths).toContain("app/Ai/Provider.php");
    expect(paths).toContain("app/Observers/ArticleObserver.php");
    expect(r.files.find((f) => f.path === "app/Models/Article.php")!.content).toContain(
      "ObservedBy",
    );
  });
  it("emits no AI files when no content type has an ai field", () => {
    const r = filamentAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            { name: "Article", kind: "collection", fields: [{ type: "text", name: "body" }] },
          ],
          components: [],
        },
        roles: [],
      } as never,
      { projectName: "blog" },
    );
    expect(r.files.some((f) => f.path === "app/Ai/Provider.php")).toBe(false);
  });
  it("gaps a content type with BOTH a hook and an ai field (observer collision)", () => {
    const r = filamentAdapter.generate(
      {
        document: {
          version: 1,
          hooks: [
            {
              name: "Enrich",
              trigger: "onPublish",
              contentType: "Article",
              input: [{ name: "body", type: "text" }],
              output: [{ name: "summary", type: "text" }],
            },
          ],
          contentTypes: [
            {
              name: "Article",
              kind: "collection",
              fields: [
                { type: "text", name: "body" },
                {
                  type: "text",
                  name: "summary",
                  ai: { prompt: "Sum {{body}}", trigger: "onCreate" },
                },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      } as never,
      { projectName: "blog" },
    );
    expect(
      r.gaps.gaps.some(
        (g) => g.feature === "aiHookCollision" && g.location.contentType === "Article",
      ),
    ).toBe(true);
    expect(r.files.filter((f) => f.path === "app/Observers/ArticleObserver.php")).toHaveLength(1);
  });
});

describe("builtin user", () => {
  const docWithBuiltinUser = {
    version: 1 as const,
    contentTypes: [
      {
        name: "Note",
        kind: "collection" as const,
        fields: [
          { type: "text" as const, name: "text" },
          {
            type: "relation" as const,
            name: "owner",
            relationKind: "manyToOne" as const,
            target: "User",
          },
        ],
      },
      {
        name: "User",
        kind: "collection" as const,
        builtin: "user" as const,
        fields: [
          { type: "string" as const, name: "username", required: true, unique: true },
          { type: "email" as const, name: "email", required: true },
        ],
      },
    ],
    components: [],
  };

  it("maps builtin User relations onto the stock Laravel User without emitting user files", () => {
    const result = filamentAdapter.generate(
      { document: docWithBuiltinUser, roles: [] },
      { projectName: "t" },
    );
    const paths = result.files.map((f) => f.path);
    expect(paths).not.toContain("app/Models/User.php");
    expect(paths.some((p) => p.includes("create_users_table"))).toBe(false);
    expect(paths.some((p) => p.startsWith("app/Filament/Resources/Users/"))).toBe(false);
    const note = result.files.find((f) => f.path === "app/Models/Note.php")!;
    expect(note.content).toContain("$this->belongsTo(User::class, 'owner_id')");
    const migration = result.files.find((f) => f.path.includes("create_notes_table"))!;
    expect(migration.content).toContain("->constrained('users')");
    expect(migration.path).toBe("database/migrations/0001_01_02_000001_create_notes_table.php");
    // Laravel's users are known by their name: the IR's username is no column of theirs.
    expect(result.gaps.gaps).toMatchObject([
      { feature: "builtinUserField", location: { contentType: "User", field: "username" } },
    ]);
  });
});

describe("component fields — embedded columns", () => {
  const moneyDoc = {
    version: 1 as const,
    contentTypes: [
      {
        name: "Transaction",
        kind: "collection" as const,
        fields: [
          { type: "string" as const, name: "category" },
          {
            type: "component" as const,
            name: "amount",
            component: "Money",
            repeatable: false,
          },
        ],
      },
    ],
    components: [
      {
        name: "Money",
        fields: [
          { type: "bigInteger" as const, name: "minor", required: true },
          { type: "string" as const, name: "currency", required: true },
          { type: "integer" as const, name: "exponent", default: 2 },
        ],
      },
    ],
  };

  it("flattens a non-repeatable component into prefixed columns across migration/model/form", () => {
    const result = filamentAdapter.generate(
      { document: moneyDoc, roles: [] },
      { projectName: "t" },
    );
    expect(result.gaps.gaps).toEqual([]);
    const migration = result.files.find((f) => f.path.includes("create_transactions_table"))!;
    // `amount` is an optional component reference: a transaction may carry no amount at all,
    // so the flattened columns stay nullable however required their fields are inside Money.
    expect(migration.content).toContain("$table->bigInteger('amount_minor')->nullable()");
    expect(migration.content).toContain("$table->string('amount_currency')->nullable()");
    expect(migration.content).toContain(
      "$table->integer('amount_exponent')->nullable()->default(2)",
    );
    const model = result.files.find((f) => f.path === "app/Models/Transaction.php")!;
    expect(model.content).toContain("'amount_minor',");
    expect(model.content).toContain("'amount_currency',");
    const form = result.files.find((f) => f.path.endsWith("Schemas/TransactionForm.php"))!;
    // Scoped to the embedded fields: an optional component reference makes its subfields
    // optional in the form too, whatever the rest of the form contains.
    expect(form.content).toContain("TextInput::make('amount_minor')->numeric(),");
    expect(form.content).toContain("TextInput::make('amount_currency'),");
    const table = result.files.find((f) => f.path.endsWith("Schemas/TransactionsTable.php"))!;
    expect(table.content).toContain("TextColumn::make('amount_currency')");
  });

  it("keeps the columns NOT NULL when the component reference itself is required", () => {
    const required = {
      ...moneyDoc,
      contentTypes: [
        {
          ...moneyDoc.contentTypes[0]!,
          fields: [
            moneyDoc.contentTypes[0]!.fields[0]!,
            { ...moneyDoc.contentTypes[0]!.fields[1]!, required: true },
          ],
        },
      ],
    };
    const result = filamentAdapter.generate(
      { document: required, roles: [] },
      { projectName: "t" },
    );
    const migration = result.files.find((f) => f.path.includes("create_transactions_table"))!;
    expect(migration.content).toContain("$table->bigInteger('amount_minor');");
    expect(migration.content).toContain("$table->string('amount_currency');");
    // …and the form asks for them again, since the component is now always there.
    const form = result.files.find((f) => f.path.endsWith("Schemas/TransactionForm.php"))!;
    expect(form.content).toContain("TextInput::make('amount_minor')->numeric()->required(),");
    expect(form.content).toContain("TextInput::make('amount_currency')->required(),");
  });
});

describe("component fields — repeatable child tables", () => {
  const sessionDoc = {
    version: 1 as const,
    contentTypes: [
      {
        name: "ActivitySession",
        kind: "collection" as const,
        fields: [
          { type: "dateTime" as const, name: "occurredAt", required: true },
          {
            type: "component" as const,
            name: "quantities",
            component: "Quantity",
            repeatable: true,
          },
        ],
      },
    ],
    components: [
      {
        name: "Quantity",
        fields: [
          { type: "decimal" as const, name: "amount", required: true },
          { type: "string" as const, name: "unit", required: true },
        ],
      },
    ],
  };

  it("emits a child table, child model, parent HasMany, and a Repeater form", () => {
    const result = filamentAdapter.generate(
      { document: sessionDoc, roles: [] },
      { projectName: "t" },
    );
    expect(result.gaps.gaps).toEqual([]);
    const paths = result.files.map((f) => f.path);

    const childMig = result.files.find((f) =>
      f.path.endsWith("create_activity_sessions_quantities_table.php"),
    )!;
    expect(childMig).toBeDefined();
    expect(childMig.content).toContain(
      "$table->foreignId('activity_session_id')->constrained('activity_sessions')->cascadeOnDelete();",
    );
    expect(childMig.content).toContain("$table->decimal('amount');");
    expect(childMig.path).toBe(
      "database/migrations/0001_01_02_000002_create_activity_sessions_quantities_table.php",
    );

    expect(paths).toContain("app/Models/ActivitySessionQuantities.php");
    const childModel = result.files.find(
      (f) => f.path === "app/Models/ActivitySessionQuantities.php",
    )!;
    expect(childModel.content).toContain("protected $table = 'activity_sessions_quantities';");
    expect(childModel.content).toContain("'amount',");

    const parentModel = result.files.find((f) => f.path === "app/Models/ActivitySession.php")!;
    expect(parentModel.content).toContain("public function quantities(): HasMany");
    // Items keep the order they were written in: PostgreSQL returns rows an update moved last.
    expect(parentModel.content).toContain(
      "return $this->hasMany(ActivitySessionQuantities::class, 'activity_session_id')->orderBy('id');",
    );

    const form = result.files.find((f) => f.path.endsWith("Schemas/ActivitySessionForm.php"))!;
    expect(form.content).toContain("Repeater::make('quantities')");
    expect(form.content).toContain("->relationship()");
    expect(form.content).toContain("TextInput::make('amount')->numeric()->required()");
  });

  // A repeatable's child-table row exists only when the item does, so required scalars on the
  // item itself are genuine NOT NULLs — but an OPTIONAL sub-component reference inside the item
  // may still be absent, and its flattened columns are shared by the whole sub-component. They
  // have to stay nullable, or every line item without a price is rejected on insert.
  it("keeps an optional sub-component's columns nullable inside the child table", () => {
    const orderDoc = {
      version: 1 as const,
      contentTypes: [
        {
          name: "Order",
          kind: "collection" as const,
          fields: [
            { type: "component" as const, name: "items", component: "LineItem", repeatable: true },
          ],
        },
      ],
      components: [
        {
          name: "LineItem",
          fields: [
            { type: "integer" as const, name: "qty", required: true },
            { type: "component" as const, name: "money", component: "Money", repeatable: false },
          ],
        },
        {
          name: "Money",
          fields: [
            { type: "bigInteger" as const, name: "minor", required: true },
            { type: "string" as const, name: "currency", required: true },
          ],
        },
      ],
    };
    const result = filamentAdapter.generate(
      { document: orderDoc, roles: [] },
      { projectName: "t" },
    );
    expect(result.gaps.gaps).toEqual([]);
    const childMig = result.files.find((f) => f.path.endsWith("create_orders_items_table.php"))!;
    expect(childMig).toBeDefined();
    expect(childMig.content).toContain("$table->integer('qty');");
    expect(childMig.content).toContain("$table->bigInteger('money_minor')->nullable();");
    expect(childMig.content).toContain("$table->string('money_currency')->nullable();");
    const form = result.files.find((f) => f.path.endsWith("Schemas/OrderForm.php"))!;
    expect(form.content).toContain("TextInput::make('qty')->numeric()->required(),");
    expect(form.content).toContain("TextInput::make('money_minor')->numeric(),");
  });
});

describe("DEPLOY.md", () => {
  it("is emitted with env-driven DB selection and migrate/seed steps", () => {
    const result = filamentAdapter.generate(bundle, { projectName: "blog" });
    const deploy = result.files.find((f) => f.path === "DEPLOY.md");
    expect(deploy).toBeDefined();
    expect(deploy!.content).toContain("DB_CONNECTION");
    expect(deploy!.content).toContain("php artisan migrate");
    expect(deploy!.content).toContain("RolePermissionSeeder");
    expect(deploy!.content).toContain("public/");
  });
  // The auth throttle is an operational knob, so an operator must be able to find it without
  // reading the generated config: too low locks out an office NAT, too high is a guessing oracle.
  it("documents the Strapi-style auth env knobs", () => {
    const result = filamentAdapter.generate(bundle, { projectName: "blog" });
    const deploy = result.files.find((f) => f.path === "DEPLOY.md")!;
    expect(deploy.content).toContain("CAMIS_AUTH_THROTTLE_PER_MINUTE");
    // Sanctum's own expiry is a global cap by token age that no generated file sets; the token
    // lifetimes are Strapi's, set on each token, so the docs must name those and warn off the cap.
    expect(deploy.content).not.toContain("`SANCTUM_TOKEN_EXPIRATION` bounds token lifetime");
    expect(deploy.content).toContain("CAMIS_JWT_LIFESPAN");
    expect(deploy.content).toContain("CAMIS_ACCESS_TOKEN_LIFESPAN");
    expect(deploy.content).toContain("leave `expiration` null in `config/sanctum.php`");
    // The rate is interpolated into the middleware string at route registration, so a cached
    // route file holds the old number: clearing only the config cache silently does nothing.
    expect(deploy.content).toContain("the rate is baked into the cached route definition");
  });
});

describe("Filament v5 resource compatibility", () => {
  it("declares navigationIcon with the v5 BackedEnum union type", () => {
    const result = filamentAdapter.generate(bundle, { projectName: "blog" });
    const resource = result.files.find((f) => f.path.endsWith("ArticleResource.php"))!;
    expect(resource.content).toContain(
      "protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-rectangle-stack';",
    );
    expect(resource.content).toContain("use BackedEnum;");
  });
});

describe("relation FK mass assignment", () => {
  it("includes owning-relation FK columns in the model fillable", () => {
    const result = filamentAdapter.generate(relBundle, { projectName: "blog" });
    const article = result.files.find((f) => f.path === "app/Models/Article.php")!;
    expect(article.content).toContain("'author_id',");
  });
});

describe("API emission", () => {
  const apiDoc = {
    version: 1 as const,
    contentTypes: [
      {
        name: "Note",
        kind: "collection" as const,
        options: { upsertBy: "recordId" },
        fields: [
          { type: "string" as const, name: "recordId", required: true, unique: true },
          { type: "text" as const, name: "text" },
          {
            type: "relation" as const,
            name: "owner",
            relationKind: "manyToOne" as const,
            target: "User",
          },
        ],
      },
      {
        name: "User",
        kind: "collection" as const,
        builtin: "user" as const,
        fields: [{ type: "string" as const, name: "username" }],
      },
    ],
    components: [],
  };

  it("emits controllers, generated api routes, and the protected custom seam", () => {
    const result = filamentAdapter.generate({ document: apiDoc, roles: [] }, { projectName: "t" });
    const paths = result.files.map((f) => f.path);
    expect(paths).toContain("app/Http/Controllers/Api/NoteApiController.php");
    expect(paths).not.toContain("app/Http/Controllers/Api/UserApiController.php");

    const routes = result.files.find((f) => f.path === "routes/api.php")!;
    expect(routes.content).toContain("Route::apiResource('notes', NoteApiController::class);");
    expect(routes.content).toContain("require __DIR__.'/api-custom.php';");
    expect(routes.content).not.toContain("middleware('auth')");

    const custom = result.files.find((f) => f.path === "routes/api-custom.php")!;
    expect(custom.mode).toBe("seed");

    const controller = result.files.find(
      (f) => f.path === "app/Http/Controllers/Api/NoteApiController.php",
    )!;
    expect(controller.content).toContain(
      "private const FIELDS = ['record_id', 'text', 'owner_id'];",
    );
    expect(controller.content).toContain(
      "updateOrCreate(['record_id' => $payload['record_id'] ?? null]",
    );
  });

  it("wraps generated api routes in auth middleware when roles are configured", () => {
    const roles = [
      { name: "member", grants: [{ contentType: "Note", actions: ["read" as const] }] },
    ];
    const result = filamentAdapter.generate({ document: apiDoc, roles }, { projectName: "t" });
    const routes = result.files.find((f) => f.path === "routes/api.php")!;
    expect(routes.content).toContain("Route::middleware('auth')->group(");
    const controller = result.files.find(
      (f) => f.path === "app/Http/Controllers/Api/NoteApiController.php",
    )!;
    expect(controller.content).toContain("$this->authorize('view', $note);");
  });
});

describe("filamentAdapter — owning relations that reference each other", () => {
  // Strapi keeps every relation in a link table, so two types pointing at each other is ordinary
  // there (getstarted's Tag and Kitchensink); here a foreign key needs its table to exist first.
  const cyclic: IrBundle = {
    document: {
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            { type: "string", name: "title" },
            {
              type: "relation",
              name: "featuredComment",
              relationKind: "manyToOne",
              target: "Comment",
            },
          ],
        },
        {
          name: "Comment",
          kind: "collection",
          fields: [
            { type: "string", name: "body" },
            { type: "relation", name: "article", relationKind: "manyToOne", target: "Article" },
          ],
        },
      ],
      components: [],
    },
    roles: [],
  };
  const result = filamentAdapter.generate(cyclic, { projectName: "blog" });
  const file = (part: string) => result.files.find((f) => f.path.includes(part));

  it("generates, with no gap", () => {
    expect(result.gaps.gaps).toEqual([]);
  });

  it("creates the first table with the column but not yet its constraint", () => {
    const articles = file("create_articles_table")!;
    expect(articles.path).toBe("database/migrations/0001_01_02_000001_create_articles_table.php");
    expect(articles.content).toContain("$table->foreignId('featured_comment_id')->nullable();");
    expect(articles.content).not.toContain("constrained('comments')");
    expect(file("create_comments_table")!.content).toContain(
      "$table->foreignId('article_id')->nullable()->constrained('articles');",
    );
  });

  it("adds the deferred constraint once every table exists, and drops it on the way down", () => {
    const keys = file("add_articles_foreign_keys")!;
    expect(keys.path).toBe("database/migrations/0001_01_02_000003_add_articles_foreign_keys.php");
    expect(keys.content).toContain("Schema::table('articles', function (Blueprint $table): void {");
    expect(keys.content).toContain(
      "$table->foreign('featured_comment_id')->references('id')->on('comments');",
    );
    expect(keys.content).toContain("$table->dropForeign(['featured_comment_id']);");
  });
});

describe("private fields", () => {
  const privateBundle = {
    document: {
      version: 1 as const,
      contentTypes: [
        {
          name: "Review",
          kind: "collection" as const,
          fields: [{ type: "text" as const, name: "moderatorNote", private: true }],
        },
      ],
      components: [],
    },
    roles: [],
  };
  it("are kept out of the Strapi API style's answers, so nothing is reported", () => {
    const result = filamentAdapter.generate(privateBundle, {
      projectName: "blog",
      apiStyle: "strapi",
    });
    expect(result.gaps.gaps.filter((g) => g.feature === "privateField")).toEqual([]);
  });
  it("are reported on the Laravel API style, which answers with every column", () => {
    const result = filamentAdapter.generate(privateBundle, { projectName: "blog" });
    expect(result.gaps.gaps.filter((g) => g.feature === "privateField")).toHaveLength(1);
  });
});

describe("timestamps on the Strapi API style", () => {
  const stampedBundle: IrBundle = {
    document: {
      version: 1,
      contentTypes: [
        {
          name: "Episode",
          kind: "collection",
          fields: [
            { type: "dateTime", name: "airsAt" },
            { type: "media", name: "still", allowedTypes: ["image"] },
            { type: "component", name: "cues", component: "Cue", repeatable: true },
          ],
        },
      ],
      components: [{ name: "Cue", fields: [{ type: "dateTime", name: "at" }] }],
    },
    roles: [],
  };
  const file = (result: ReturnType<typeof filamentAdapter.generate>, end: string): string =>
    result.files.find((f) => f.path.endsWith(end))?.content ?? "";
  const strapi = filamentAdapter.generate(stampedBundle, { projectName: "tv", apiStyle: "strapi" });

  // Strapi keeps milliseconds, and a client sorting by updatedAt needs them to tell rows apart.
  it("keep milliseconds in the columns and models of types, components and files", () => {
    expect(file(strapi, "create_episodes_table.php")).toContain("$table->timestamps(3);");
    expect(file(strapi, "create_episodes_table.php")).toContain("$table->dateTime('airs_at', 3)");
    expect(file(strapi, "app/Models/Episode.php")).toContain("use HasMillisecondTimestamps;");
    const cues = strapi.files.find((f) => /create_\w*cues\w*_table\.php$/.test(f.path));
    expect(cues?.content).toContain("$table->timestamps(3);");
    expect(cues?.content).toContain("$table->dateTime('at', 3)");
    const cueModel = strapi.files.find(
      (f) => f.path.startsWith("app/Models/") && f.content.includes("_cues'"),
    );
    expect(cueModel?.content).toContain("use \\App\\Models\\Concerns\\HasMillisecondTimestamps;");
    expect(file(strapi, "create_files_table.php")).toContain("$table->timestamps(3);");
    expect(file(strapi, "app/Models/File.php")).toContain("use HasMillisecondTimestamps;");
    expect(file(strapi, "app/Models/UploadFolder.php")).toContain("use HasMillisecondTimestamps;");
    expect(file(strapi, "app/Models/Concerns/HasMillisecondTimestamps.php")).toContain(
      "'Y-m-d H:i:s.v'",
    );
  });
  it("are left to Laravel's defaults on the Laravel API style", () => {
    const laravel = filamentAdapter.generate(stampedBundle, { projectName: "tv" });
    expect(file(laravel, "create_episodes_table.php")).toContain("$table->timestamps();");
    expect(file(laravel, "app/Models/Episode.php")).not.toContain("HasMillisecondTimestamps");
  });
});
