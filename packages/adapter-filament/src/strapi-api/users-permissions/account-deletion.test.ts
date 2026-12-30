import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { PHP_MARKER } from "../../hooks/names";
import { filamentAdapter } from "../../generate";
import { accountDeletionBundle } from "../__fixtures__/account-deletion";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { emitStrapiAccounts, emitStrapiOwnedRows } from "./account-deletion";
import { emitUserController } from "./users-permissions";

const generate = (bundle: IrBundle) =>
  filamentAdapter.generate(bundle, { projectName: "oyl", apiStyle: "strapi" });
const result = generate(accountDeletionBundle);
const content = (p: string, files = result.files): string => {
  const f = files.find((x) => x.path === p);
  if (!f) throw new Error(`not generated: ${p}`);
  return f.content;
};
const method = (php: string, name: string): string => {
  const start = php.indexOf(`public function ${name}(`);
  if (start === -1) throw new Error(`no method ${name}`);
  const next = php.indexOf("\n    public function ", start + 1);
  return php.slice(start, next === -1 ? undefined : next);
};

describe("DELETE /api/users/me", () => {
  const routes = content("routes/api.php");
  // A session's own route, so the account it deletes is the session's: no id is read.
  it("is a session's own route, its body JSON only, throttled per account after the session", () => {
    expect(routes).toContain(
      "Route::delete('/users/me', [UserController::class, 'destroyMe'])->middleware([StrapiJsonBody::class, StrapiThrottle::class.':account-deletion']);",
    );
    expect(routes.indexOf("Route::delete('/users/me'")).toBeLessThan(
      routes.indexOf("Route::delete('/users/{id}'"),
    );
  });
  it("needs a session and an active account where nothing else is guarded", () => {
    const unsecured = generate({ document: accountDeletionBundle.document, roles: [] });
    expect(content("routes/api.php", unsecured.files)).toContain(
      "Route::delete('/users/me', [UserController::class, 'destroyMe'])->middleware([StrapiJsonBody::class, 'auth:sanctum', StrapiActiveUser::class, StrapiThrottle::class.':account-deletion']);",
    );
  });
  it("counts its turns per account in a bucket of its own", () => {
    expect(content("app/Support/StrapiRateLimits.php")).toContain(
      "private const PER_ACCOUNT = ['password-change', 'account-deletion'];",
    );
  });
  it("checks the current password unless the project turns it off", () => {
    const destroyMe = method(emitUserController(true), "destroyMe");
    expect(destroyMe).toContain(
      "$user = $request->user() ?? throw new StrapiError(401, 'UnauthorizedError', 'Unauthorized');",
    );
    expect(destroyMe).toContain("StrapiAccounts::requiresPassword()");
    expect(destroyMe).toContain("StrapiUsers::passwordMatches($user, $password)");
    expect(destroyMe).toContain(
      "throw StrapiError::validation('The provided current password is invalid');",
    );
    expect(destroyMe).toContain("fn () => StrapiAccounts::delete($user));");
    // Read before the delete, as DELETE /users/:id answers.
    expect(destroyMe.indexOf("StrapiUsers::wire($user)")).toBeLessThan(
      destroyMe.indexOf("StrapiAccounts::delete($user)"),
    );
    expect(destroyMe).not.toContain("$id");
    expect(method(emitUserController(false), "destroyMe")).toContain(
      "fn () => StrapiAccounts::delete($user));",
    );
  });
  it("lets an administrator delete a user who owns rows, with those rows", () => {
    const destroy = method(emitUserController(true), "destroy");
    expect(destroy).toContain("fn () => StrapiAccounts::delete($user));");
    expect(destroy).not.toContain("$user->delete()");
  });
  it("reads the password setting from CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD, on by default", () => {
    expect(content("config/camis.php")).toContain(
      "'require_password' => ! in_array(env('CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD'), [false, '0'], true),",
    );
  });
  it("DEPLOY.md documents the route, its answers, its throttle and the password setting", () => {
    const deploy = content("DEPLOY.md");
    expect(deploy).toContain("## Deleting an account");
    expect(deploy).toContain("`DELETE /api/users/me`");
    expect(deploy).toContain("`CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD`");
    expect(deploy).toContain("| account-deletion | `DELETE /users/me`, per account | the same |");
  });
});

describe("StrapiAccounts", () => {
  it("is the runtime file, marked", () => {
    const php = content("app/Support/StrapiAccounts.php");
    expect(php).toBe(emitStrapiAccounts());
    expect(php).toContain(PHP_MARKER);
    expect(php.replace(`${PHP_MARKER}\n`, "")).toBe(
      readFileSync(new URL("./php/app/Support/StrapiAccounts.php", import.meta.url), "utf8"),
    );
  });
  // Owned rows first, then the sessions and tokens, then the account, in one transaction.
  it("deletes in one transaction, in order", () => {
    const php = emitStrapiAccounts();
    const order = [
      "CamisAccountRow::transaction(",
      "StrapiAccountCredentials::lock($user->getKey());",
      "StrapiOwnedRows::TYPES",
      "StrapiSessions::end($user);",
      "$user->delete();",
    ].map((part) => php.indexOf(part));
    expect(order.every((at) => at !== -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("golden", async () => {
    await expect(emitStrapiAccounts()).toMatchFileSnapshot(
      "../__golden__/strapi-api/StrapiAccounts.php",
    );
  });
});

describe("StrapiOwnedRows", () => {
  it("lists each owned type's model and assigned columns", async () => {
    await expect(content("app/Support/StrapiOwnedRows.php")).toMatchFileSnapshot(
      "../__golden__/account-deletion/StrapiOwnedRows.php",
    );
  });
  it("lists the strapi-api fixture's owned types", async () => {
    await expect(
      content("app/Support/StrapiOwnedRows.php", generate(strapiApiBundle).files),
    ).toMatchFileSnapshot("../__golden__/strapi-api/StrapiOwnedRows.php");
  });
  // A type holding a key to another owned type goes first, so the key never refuses the delete.
  it("deletes a type holding a key to another owned type first", () => {
    const owner = {
      type: "relation",
      name: "owner",
      relationKind: "manyToOne",
      target: "User",
    } as const;
    const bundle: IrBundle = {
      document: {
        version: 1,
        contentTypes: [
          { name: "User", kind: "collection", builtin: "user", fields: [] },
          { name: "Journal", kind: "collection", fields: [owner] },
          {
            name: "Entry",
            kind: "collection",
            fields: [
              owner,
              { type: "relation", name: "journal", relationKind: "manyToOne", target: "Journal" },
            ],
          },
        ],
        components: [],
      },
      roles: [
        {
          name: "authenticated",
          grants: ["Journal", "Entry"].map((contentType) => ({
            contentType,
            actions: ["create" as const],
            assign: { owner: "user.id" as const },
          })),
        },
      ],
    };
    const php = emitStrapiOwnedRows(bundle.document, bundle.roles);
    expect(php.indexOf("\\App\\Models\\Entry::class => ['owner_id']")).toBeLessThan(
      php.indexOf("\\App\\Models\\Journal::class => ['owner_id']"),
    );
  });
  it("lists nothing without roles", () => {
    expect(emitStrapiOwnedRows(accountDeletionBundle.document, [])).toContain(
      "public const TYPES = [];",
    );
  });
});

it("regenerates the same files", () => {
  expect(generate(accountDeletionBundle).files).toEqual(result.files);
});
