import { describe, expect, it } from "vitest";
import { irDocument } from "./document";
import { endpoint, hook } from "./hooks";

const base = {
  version: 1,
  components: [],
  contentTypes: [
    { name: "Article", kind: "collection", fields: [{ type: "string", name: "title" }] },
  ],
};

const issues = (doc: unknown): { code: unknown; path: (string | number)[] }[] => {
  const r = irDocument.safeParse(doc);
  return r.success
    ? []
    : r.error.issues.map((i) => ({
        code: (i as { params?: { irCode?: unknown } }).params?.irCode,
        path: i.path,
      }));
};

describe("lifecycle hooks", () => {
  const lifecycle = (trigger: string, output: unknown[] = []) => ({
    name: "Stamp",
    trigger,
    contentType: "Article",
    input: [{ name: "title", type: "string" }],
    output,
  });

  it.each([
    "beforeCreate",
    "afterCreate",
    "beforeUpdate",
    "afterUpdate",
    "beforeDelete",
    "afterDelete",
  ])("accepts a %s hook", (trigger) => {
    expect(hook.safeParse(lifecycle(trigger)).success).toBe(true);
  });

  it("lets a hook that runs before the write change the record", () => {
    for (const trigger of ["onPublish", "beforeCreate", "beforeUpdate"]) {
      expect(hook.safeParse(lifecycle(trigger, [{ name: "title", type: "string" }])).success).toBe(
        true,
      );
    }
  });

  it("refuses an output on a hook that runs after the write or on a delete", () => {
    for (const trigger of ["afterCreate", "afterUpdate", "beforeDelete", "afterDelete"]) {
      const r = hook.safeParse(lifecycle(trigger, [{ name: "title", type: "string" }]));
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.path).toEqual(["output"]);
      expect(r.error?.issues[0]?.message).toBe(
        `a ${trigger} hook cannot change the record, so its output must be empty`,
      );
    }
  });

  it("refuses a hook field the content type does not have", () => {
    expect(
      issues({ ...base, hooks: [lifecycle("beforeCreate", [{ name: "slug", type: "string" }])] }),
    ).toEqual([{ code: "unknown_hook_field", path: ["hooks", 0, "output", 0, "name"] }]);
  });
});

// The built-in User declares only what the project adds to it, so a hook on it may also name what
// every target keeps of an account, but never what proves who it is (issue #159).
describe("hooks on the built-in User", () => {
  const user = { name: "User", kind: "collection", builtin: "user", fields: [] };
  const doc = (hooks: unknown[]) => ({
    ...base,
    contentTypes: [...base.contentTypes, user],
    hooks,
  });
  const onUser = (trigger: string, input: string[], contentType = "User") => ({
    name: "TellOwner",
    trigger,
    contentType,
    input: input.map((name) => ({ name, type: name === "id" ? "integer" : "string" })),
    output: [],
  });

  it("run after a password change, and on the record's own triggers", () => {
    for (const trigger of ["afterPasswordChange", "afterCreate", "beforeDelete", "afterDelete"])
      expect(issues(doc([onUser(trigger, ["id", "username", "email"])])), trigger).toEqual([]);
  });

  it("refuses a password trigger on any other type", () => {
    expect(issues(doc([onUser("afterPasswordChange", ["title"], "Article")]))).toEqual([
      { code: "password_hook_not_user", path: ["hooks", 0, "trigger"] },
    ]);
  });

  it("refuses an output, since the change is written", () => {
    const hooks = [
      { ...onUser("afterPasswordChange", ["id"]), output: [{ name: "id", type: "integer" }] },
    ];
    expect(issues(doc(hooks)).map(({ code }) => code)).toContain("hook_output_not_written");
  });

  it("never hands a hook the password, declared or not", () => {
    const declared = {
      ...user,
      fields: [{ name: "password", type: "string", required: false }],
    };
    for (const type of [user, declared])
      expect(
        issues({
          ...base,
          contentTypes: [...base.contentTypes, type],
          hooks: [onUser("afterUpdate", ["password"])],
        }).map(({ code }) => code),
      ).toEqual(["hook_field_secret"]);
  });

  // What else proves an account is a field of the target's own users, for its adapter to refuse.
  it("knows no other field a target keeps of an account", () => {
    expect(issues(doc([onUser("afterUpdate", ["resetPasswordToken"])]))).toEqual([
      { code: "unknown_hook_field", path: ["hooks", 0, "input", 0, "name"] },
    ]);
  });

  it("names no id on another type, as before", () => {
    expect(issues(doc([onUser("afterCreate", ["id"], "Article")]))).toEqual([
      { code: "unknown_hook_field", path: ["hooks", 0, "input", 0, "name"] },
    ]);
  });
});

describe("route policies and middlewares", () => {
  it("accepts a policy and a middleware on some or all of a type's actions", () => {
    expect(
      irDocument.safeParse({
        ...base,
        policies: [{ name: "IsOwner", contentType: "Article", actions: ["update", "delete"] }],
        middlewares: [{ name: "Audit", contentType: "Article" }],
      }).success,
    ).toBe(true);
  });

  it("refuses an action the content API does not have", () => {
    expect(
      irDocument.safeParse({
        ...base,
        policies: [{ name: "IsOwner", contentType: "Article", actions: ["publish"] }],
      }).success,
    ).toBe(false);
  });

  it("refuses an unknown content type", () => {
    expect(issues({ ...base, middlewares: [{ name: "Audit", contentType: "Ghost" }] })).toEqual([
      { code: "unknown_hook_content_type", path: ["middlewares", 0, "contentType"] },
    ]);
  });
});

describe("schedules", () => {
  it("accepts a five-field cron expression", () => {
    for (const cron of ["0 * * * *", "*/15 9-17 * * 1-5", "0 0 1 jan,jul *"]) {
      expect(irDocument.safeParse({ ...base, schedules: [{ name: "Digest", cron }] }).success).toBe(
        true,
      );
    }
  });

  it("refuses an expression with seconds, or none at all", () => {
    for (const cron of ["0 0 * * * *", "hourly", ""]) {
      expect(irDocument.safeParse({ ...base, schedules: [{ name: "Digest", cron }] }).success).toBe(
        false,
      );
    }
  });
});

describe("Ring 2 names", () => {
  it("are unique across hooks, policies, middlewares and schedules", () => {
    expect(
      issues({
        ...base,
        policies: [{ name: "Guard", contentType: "Article" }],
        middlewares: [{ name: "Guard", contentType: "Article" }],
        schedules: [{ name: "Guard", cron: "0 * * * *" }],
      }),
    ).toEqual([
      { code: "duplicate_hook", path: ["middlewares", 0, "name"] },
      { code: "duplicate_hook", path: ["schedules", 0, "name"] },
    ]);
  });
});

describe("endpoints", () => {
  const like = {
    name: "ArticleLike",
    contentType: "Article",
    method: "POST",
    path: "/articles/:id/like",
  };

  it("keeps a route of its own with hand-written code behind it", () => {
    expect(
      issues({
        ...base,
        endpoints: [like, { ...like, name: "Ping", method: "GET", path: "/ping", public: true }],
      }),
    ).toEqual([]);
  });

  it("rejects a path that is not Strapi's /segment/:param form", () => {
    expect(endpoint.safeParse({ ...like, path: "articles/like" }).success).toBe(false);
    expect(endpoint.safeParse({ ...like, path: "/articles/{id}" }).success).toBe(false);
    expect(endpoint.safeParse({ ...like, method: "OPTIONS" }).success).toBe(false);
  });

  it("rejects an unknown type, a name another hook has, and a route another endpoint has", () => {
    expect(
      issues({
        ...base,
        policies: [{ name: "ArticleLike", contentType: "Article" }],
        endpoints: [
          { ...like, contentType: "Nope", name: "Other", path: "/other" },
          like,
          { ...like, name: "Again" },
        ],
      }),
    ).toEqual([
      { code: "unknown_hook_content_type", path: ["endpoints", 0, "contentType"] },
      { code: "duplicate_hook", path: ["endpoints", 1, "name"] },
      { code: "duplicate_endpoint_route", path: ["endpoints", 2, "path"] },
    ]);
  });
});

describe("endpoint middlewares", () => {
  const like = {
    name: "ArticleLike",
    contentType: "Article",
    method: "POST",
    path: "/articles/:id/like",
  };

  it("wraps an endpoint in hand-written middlewares, one a content route may share", () => {
    const doc = {
      ...base,
      middlewares: [{ name: "AuditTrail", contentType: "Article" }],
      endpoints: [{ ...like, middlewares: ["RateGuard", "AuditTrail"] }],
    };
    expect(issues(doc)).toEqual([]);
    expect(irDocument.parse(doc).endpoints?.[0]?.middlewares).toEqual(["RateGuard", "AuditTrail"]);
  });

  it("rejects a middleware named twice on one endpoint, or none at all", () => {
    expect(issues({ ...base, endpoints: [{ ...like, middlewares: ["A", "B", "A"] }] })).toEqual([
      { code: "duplicate_endpoint_middleware", path: ["endpoints", 0, "middlewares", 2] },
    ]);
    expect(endpoint.safeParse({ ...like, middlewares: [] }).success).toBe(false);
    expect(endpoint.safeParse({ ...like, middlewares: ["not a name"] }).success).toBe(false);
  });

  it("rejects a middleware named as a hook, policy, schedule or endpoint, whose class it would be", () => {
    expect(
      issues({
        ...base,
        policies: [{ name: "Guard", contentType: "Article" }],
        schedules: [{ name: "Digest", cron: "0 * * * *" }],
        endpoints: [
          { ...like, middlewares: ["Guard", "Digest", "Ping"] },
          { ...like, name: "Ping", method: "GET", path: "/ping", middlewares: ["Ping"] },
        ],
      }),
    ).toEqual([
      { code: "endpoint_middleware_name_taken", path: ["endpoints", 0, "middlewares", 0] },
      { code: "endpoint_middleware_name_taken", path: ["endpoints", 0, "middlewares", 1] },
      { code: "endpoint_middleware_name_taken", path: ["endpoints", 0, "middlewares", 2] },
      { code: "endpoint_middleware_name_taken", path: ["endpoints", 1, "middlewares", 0] },
    ]);
  });
});

describe("endpoint guards", () => {
  const ingest = {
    name: "ArticleIngest",
    contentType: "Article",
    method: "POST",
    path: "/articles/ingest",
    public: true,
    throttle: { perMinute: 60 },
    maxBodyBytes: 65536,
    accepts: ["application/json", "text/plain"],
    crossOrigin: { headers: ["Content-Type", "X-Idg-Write-Key"] },
  };

  it("keeps a throttle, a body size limit, the media types taken and the browsers answered", () => {
    expect(issues({ ...base, endpoints: [ingest] })).toEqual([]);
    expect(endpoint.parse(ingest)).toEqual(ingest);
  });

  it("answers browsers from any origin only on a public endpoint", () => {
    const closed: Record<string, unknown> = { ...ingest };
    delete closed.public;
    expect(issues({ ...base, endpoints: [closed] })).toEqual([
      { code: "cross_origin_not_public", path: ["endpoints", 0, "crossOrigin"] },
    ]);
    expect(issues({ ...base, endpoints: [{ ...ingest, public: false }] })).toEqual([
      { code: "cross_origin_not_public", path: ["endpoints", 0, "crossOrigin"] },
    ]);
  });

  it("rejects a request header name that is not an HTTP token", () => {
    expect(
      issues({
        ...base,
        endpoints: [{ ...ingest, crossOrigin: { headers: ["X-Key", "Bad Header", "", "X:Key"] } }],
      }),
    ).toEqual([
      { code: "invalid_header_name", path: ["endpoints", 0, "crossOrigin", "headers", 1] },
      { code: "invalid_header_name", path: ["endpoints", 0, "crossOrigin", "headers", 2] },
      { code: "invalid_header_name", path: ["endpoints", 0, "crossOrigin", "headers", 3] },
    ]);
  });

  it("rejects a media type that is not type/subtype, or carries parameters", () => {
    expect(
      issues({
        ...base,
        endpoints: [
          { ...ingest, accepts: ["json", "text/plain; charset=utf-8", "application/vnd.api+json"] },
        ],
      }),
    ).toEqual([
      { code: "invalid_media_type", path: ["endpoints", 0, "accepts", 0] },
      { code: "invalid_media_type", path: ["endpoints", 0, "accepts", 1] },
    ]);
    expect(endpoint.safeParse({ ...ingest, accepts: [] }).success).toBe(false);
  });

  it("rejects a rate or a size that is not a whole number of at least one", () => {
    for (const bad of [0, -1, 1.5]) {
      expect(endpoint.safeParse({ ...ingest, throttle: { perMinute: bad } }).success).toBe(false);
      expect(endpoint.safeParse({ ...ingest, maxBodyBytes: bad }).success).toBe(false);
    }
  });

  // A target writes the number as a literal: past 2^31 - 1 some write it in exponent form.
  it("rejects a rate or a size above 2147483647", () => {
    const largest = 2_147_483_647;
    expect(endpoint.safeParse({ ...ingest, throttle: { perMinute: largest } }).success).toBe(true);
    expect(endpoint.safeParse({ ...ingest, maxBodyBytes: largest }).success).toBe(true);
    for (const bad of [largest + 1, 1e21]) {
      expect(endpoint.safeParse({ ...ingest, throttle: { perMinute: bad } }).success).toBe(false);
      expect(endpoint.safeParse({ ...ingest, maxBodyBytes: bad }).success).toBe(false);
    }
  });

  it("rejects a wildcard media type, which names no type a body has", () => {
    expect(
      issues({
        ...base,
        endpoints: [{ ...ingest, accepts: ["*/*", "text/*", "application/json"] }],
      }),
    ).toEqual([
      { code: "invalid_media_type", path: ["endpoints", 0, "accepts", 0] },
      { code: "invalid_media_type", path: ["endpoints", 0, "accepts", 1] },
    ]);
  });

  // How a target tells its endpoints apart is the target's own: no path parameter name is reserved.
  it("takes any path parameter name, endpoint included", () => {
    for (const path of ["/articles/:endpoint/ingest", "/articles/:endpointId/ingest"])
      expect(issues({ ...base, endpoints: [{ ...ingest, path }] })).toEqual([]);
  });
});
