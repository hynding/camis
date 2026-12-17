import { describe, expect, it } from "vitest";
import { emitAuthController, emitUsernameMigration, USERNAME_MIGRATION_PATH } from "./auth";
import { emitStrapiErrorsMiddleware } from "../core/errors";

describe("strapi-api auth", () => {
  it("auth controller golden (with defaultRole)", async () => {
    await expect(emitAuthController("authenticated")).toMatchFileSnapshot(
      "../__golden__/strapi-api/AuthController.php",
    );
  });
  it("omits role assignment without a defaultRole", () => {
    expect(emitAuthController(undefined)).not.toContain("assignRole");
  });
  it("escapes a defaultRole containing a single quote and backslash", () => {
    expect(emitAuthController("it's-role")).toContain("where('name', 'it\\'s-role')");
    expect(emitAuthController("back\\slash")).toContain("where('name', 'back\\\\slash')");
  });
  // Strapi's callback: a local account whose lowercased email or exact username is the identifier.
  it("resolves login by lowercased email or username among local accounts", () => {
    const php = emitAuthController(undefined);
    expect(php).toContain("User::query()->where('provider', 'local')");
    expect(php).toContain(
      "$q->where('email', mb_strtolower($identifier))->orWhere('username', $identifier)",
    );
  });
  it("username migration golden sorts before the generated tables", async () => {
    expect(USERNAME_MIGRATION_PATH < "database/migrations/0001_01_02_000001_x.php").toBe(true);
    await expect(emitUsernameMigration()).toMatchFileSnapshot(
      "../__golden__/strapi-api/add_username_to_users_table.php",
    );
  });
  // Strapi's columns are all nullable, a required username is the API's rule, not the table's: an
  // admin made with make:filament-user, or a user who predates the column, has none.
  it("adds username as a nullable unique column", () => {
    expect(emitUsernameMigration()).toContain(
      "$table->string('username')->nullable()->unique()->after('name');",
    );
  });
  // A throttled request's Retry-After, or any header an HTTP exception carries, must survive the
  // envelope: a client backs off by it.
  it("keeps an HTTP exception's headers on the error it renders", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain(
      "$e instanceof HttpExceptionInterface => $this->errorForStatus($e->getStatusCode(), $e->getMessage(), $e->getHeaders()),",
    );
    expect(php).toContain("return response()->json($body, $status, $headers);");
  });
  // Strapi's rate limiter answers RateLimitError with its own words, as camis's GraphQL does.
  it("renders a throttled request as Strapi's RateLimitError, keeping its headers", () => {
    expect(emitStrapiErrorsMiddleware()).toContain(
      "429 => $this->error(429, 'RateLimitError', 'Too many requests, please try again later.', headers: $headers),",
    );
  });
  it("errors middleware golden", async () => {
    await expect(emitStrapiErrorsMiddleware()).toMatchFileSnapshot(
      "../__golden__/strapi-api/StrapiErrors.php",
    );
  });
  // Illuminate\Routing\Pipeline renders every exception (via the bound ExceptionHandler) at the
  // pipe/destination layer where it is thrown — before it can ever bubble up as a thrown PHP
  // exception to an outer middleware's own try/catch around $next(). A middleware that wraps
  // `try { return $next($request); } catch (...)` therefore never actually catches anything:
  // proven against a real Laravel 12 app in Task 11 (a wrong-password login returned Laravel's
  // default 422 validation shape, not the Strapi { error: {...} } shape). The middleware must
  // instead register a renderable callback with the exception handler, which IS consulted by
  // that same per-layer rendering.
  it("registers a renderable callback instead of relying on try/catch around $next (Illuminate\\Routing\\Pipeline renders exceptions before they reach an outer middleware's catch)", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain("->renderable(");
    expect(php).not.toMatch(/try\s*\{\s*return \$next\(\$request\);/);
  });
  // Handler::render() calls prepareException($e) BEFORE renderViaCallbacks(), rewriting
  // ModelNotFoundException -> NotFoundHttpException and AuthorizationException ->
  // AccessDeniedHttpException — so by the time our callback runs, neither instanceof check can
  // ever be true; both always land in the generic HttpExceptionInterface arm. Name by HTTP status
  // instead of (already-lost) exception class, and delete the dead arms/imports.
  it("names HttpExceptionInterface errors by status code, not by the (already-rewritten) original exception class", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain("NotFoundError");
    expect(php).toContain("ForbiddenError");
    expect(php).not.toContain("ModelNotFoundException");
    expect(php).not.toContain("AuthorizationException");
  });
  // Under FPM the exception handler is built fresh per request, so a guard would protect nothing;
  // under a long-lived worker (Octane) the same handler instance survives, and re-registering per
  // request would grow its renderCallbacks by one entry per request — that is the case a static
  // guard exists for. This app targets FPM, so there is no guard; revisit under Octane.
  it("registers per request with no static guard (correct under FPM; revisit under Octane)", () => {
    expect(emitStrapiErrorsMiddleware()).not.toContain("static bool $registered");
  });
  // A missing required column reaches the handler as a QueryException (a NOT NULL violation from
  // the driver), which without an arm falls into `default` and becomes a 500 — the caller sent a
  // bad request, so it must be a 400. Only a database that cannot be reached or a deployment left
  // unfinished (a listed state) is a 503, so a client retries rather than dropping what it sent
  // (#131); no input can make one, so any state no list names stays the caller's 400. The messages
  // are fixed so raw SQL never reaches the wire.
  it("maps a database unreachable or unfinished to a 503 and any other QueryException to a 400, with no SQL text on the wire", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain("use Illuminate\\Database\\QueryException;");
    const unavailable = php.search(
      /PDOException && self::databaseIsUnavailable\(\$e\)\s*=>\s*\$this->error\(503, 'ServiceUnavailableError', 'Service Unavailable'\)/,
    );
    const refused = php.search(
      /QueryException\s*=>\s*\$this->error\(400, 'ValidationError', 'Validation failed'\)/,
    );
    expect(unavailable).toBeGreaterThan(-1);
    // A QueryException is a PDOException: the listed failures are picked out first.
    expect(refused).toBeGreaterThan(unavailable);
    const arms = php
      .split("\n")
      .filter(
        (l) =>
          l.includes("$e instanceof QueryException") || l.includes("$e instanceof PDOException"),
      );
    expect(arms).toHaveLength(2);
    for (const arm of arms) expect(arm).not.toContain("getMessage");
  });
  // HttpResponseException does not implement HttpExceptionInterface, so without an explicit arm
  // it falls into `default` and gets mis-shaped as a 500 — it must instead pass through (return
  // null) so Laravel's default handling emits the response the exception already carries.
  it("passes HttpResponseException through instead of mis-shaping it as a 500", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain("HttpResponseException");
    expect(php).toMatch(/HttpResponseException\s*=>\s*null/);
  });
  // Illuminate\Auth\Middleware\Authenticate::unauthenticated() only throws AuthenticationException
  // (→ our 401 UnauthorizedError arm) when Request::expectsJson() is true; without an incoming
  // Accept: application/json header (the OYL browser client never sends one) it instead calls
  // redirectTo(), which calls route('login') — a route the generated app never defines — so a
  // RouteNotFoundException surfaces as a 500 InternalServerError instead of a 401. Forcing the
  // Accept header before $next($request) makes expectsJson() true regardless of what the client
  // sent, so Authenticate always throws AuthenticationException on api/* routes.
  it("forces Accept: application/json before calling $next so Authenticate sees expectsJson() and throws AuthenticationException instead of redirecting to a nonexistent login route", () => {
    const php = emitStrapiErrorsMiddleware();
    expect(php).toContain("$request->headers->set('Accept', 'application/json');");
    const forceIndex = php.indexOf("$request->headers->set('Accept', 'application/json');");
    const nextIndex = php.indexOf("$next($request)");
    expect(forceIndex).toBeGreaterThan(-1);
    expect(nextIndex).toBeGreaterThan(-1);
    expect(forceIndex).toBeLessThan(nextIndex);
  });
});
