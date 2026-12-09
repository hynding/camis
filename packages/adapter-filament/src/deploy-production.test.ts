import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";
import { catalog } from "./__fixtures__/catalog";
import { forStrapiApiStyle } from "./__fixtures__/strapi-api-style";
import { strapiApiBundle } from "./strapi-api/__fixtures__/strapi-api";
import { storageBundle } from "./strapi-api/storage/__fixtures__/storage";

const deploy = (result: ReturnType<typeof filamentAdapter.generate>): string =>
  result.files.find((f) => f.path === "DEPLOY.md")!.content;
const section = (text: string, heading: string): string => {
  const start = text.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const next = text.indexOf("\n## ", start + heading.length + 2);
  return text.slice(start, next === -1 ? undefined : next);
};

const strapi = deploy(
  filamentAdapter.generate(strapiApiBundle, { projectName: "oyl", apiStyle: "strapi" }),
);
const storage = deploy(
  filamentAdapter.generate(storageBundle, {
    projectName: "oyl",
    apiStyle: "strapi",
    storageLayout: "strapi",
  }),
);
const laravel = deploy(filamentAdapter.generate(catalog, { projectName: "blog" }));
const open = deploy(
  filamentAdapter.generate(forStrapiApiStyle(catalog), { projectName: "blog", apiStyle: "strapi" }),
);

// What an operator sets before the app takes public traffic (issue #142).
describe("DEPLOY.md's Production settings", () => {
  it("are written for every layout and API style", () => {
    for (const text of [strapi, storage, laravel, open]) {
      const settings = section(text, "## Production settings");
      for (const needle of [
        "`APP_ENV`",
        "`production`",
        "`APP_DEBUG`",
        "`false`",
        "`APP_KEY`",
        "php artisan key:generate",
        "`APP_URL`",
        "https://",
        "`CACHE_STORE`",
        "storage/",
        "bootstrap/cache",
        "php artisan config:cache",
      ])
        expect(settings, needle).toContain(needle);
    }
  });

  it("name the CORS origins and never `*` on the Strapi API style", () => {
    const settings = section(strapi, "## Production settings");
    expect(settings).toContain("`CAMIS_CORS_ORIGIN`");
    expect(settings).toMatch(/never `\*`/);
    expect(section(laravel, "## Production settings")).not.toContain("CAMIS_CORS_ORIGIN");
  });

  it("list every header variable with its default, an empty one turning the header off", () => {
    for (const text of [strapi, storage]) {
      const settings = section(text, "## Production settings");
      for (const needle of [
        "`CAMIS_X_CONTENT_TYPE_OPTIONS`",
        "`nosniff`",
        "`CAMIS_REFERRER_POLICY`",
        "`no-referrer`",
        "`CAMIS_X_FRAME_OPTIONS`",
        "`DENY`",
        "`CAMIS_PERMISSIONS_POLICY`",
        "`CAMIS_CONTENT_SECURITY_POLICY`",
        "`default-src 'none'; frame-ancestors 'none'`",
        "`CAMIS_HSTS_MAX_AGE`",
        "`CAMIS_HSTS_INCLUDE_SUBDOMAINS`",
        "`CAMIS_HSTS_PRELOAD`",
        "An empty value sends no such header",
        "CamisSecurityHeaders",
      ])
        expect(settings, needle).toContain(needle);
    }
    expect(laravel).not.toContain("CAMIS_X_FRAME_OPTIONS");
  });

  it("say what CAMIS_FORCE_HTTPS does, and that a proxy must be trusted", () => {
    const settings = section(strapi, "## Production settings");
    expect(settings).toContain("`CAMIS_FORCE_HTTPS`");
    expect(settings).toContain("308");
    expect(settings).toContain("HTTPS is required");
    expect(settings).toContain("trustProxies");
  });

  it("explain the content API throttle and its token bucket where it is served", () => {
    const settings = section(strapi, "## Production settings");
    for (const needle of [
      "`CAMIS_REST_THROTTLE_PER_MINUTE`",
      "`CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE`",
      "per client address",
      "per token",
      "Retry-After",
    ])
      expect(settings, needle).toContain(needle);
    expect(storage).not.toContain("CAMIS_REST_THROTTLE_PER_MINUTE");
    const withGraphql = deploy(
      filamentAdapter.generate(strapiApiBundle, {
        projectName: "oyl",
        apiStyle: "strapi",
        graphql: true,
      }),
    );
    expect(section(withGraphql, "## Production settings")).toContain(
      "a GraphQL request is one turn",
    );
  });

  it("make and rotate an API token with camis:token where the app keeps API tokens", () => {
    const settings = section(strapi, "## Production settings");
    expect(settings).toContain(
      "php artisan camis:token ingest --type=custom --permissions=ingest-actions.json --lifespan=90",
    );
    expect(settings).toContain("--regenerate");
    expect(settings).toContain("stdout");
    expect(open).not.toContain("camis:token");
    expect(storage).not.toContain("camis:token");
  });

  // The Strapi API style signs its own tokens; Sanctum's global expiry is not what bounds them.
  it("name the token lifetime the Strapi API style reads", () => {
    const settings = section(strapi, "## Production settings");
    expect(settings).toContain("`CAMIS_JWT_LIFESPAN`");
    expect(strapi).not.toMatch(/SANCTUM_TOKEN_EXPIRATION`? (bounds|sets|limits)/);
  });
});

describe("DEPLOY.md's document root at the app directory", () => {
  it("gives the .htaccess that forwards every request into public/ and refuses the rest", () => {
    for (const text of [strapi, storage, laravel]) {
      const root = section(text, "## Document root at the app directory");
      expect(root).toContain(`\`\`\`apache
<IfModule mod_rewrite.c>
    RewriteEngine On
    RewriteCond %{REQUEST_URI} !^/public/
    RewriteRule ^(.*)$ public/$1 [L]
</IfModule>
<IfModule !mod_rewrite.c>
    Require all denied
</IfModule>
\`\`\``);
      expect(root).toContain(".env");
    }
  });
});
