import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { embedBundle, embedOptions } from "./__fixtures__/embed";

const v = (name: string) => ({ kind: "var", name });
const lit = (value: unknown) => ({ kind: "lit", value });

/** The host's Test gets Unpublish (only while public) and a typed Delete; its users, Deactivate. */
export const withActions = (): IrBundle => {
  const bundle = structuredClone(embedBundle);
  const [user, test] = bundle.document.contentTypes as unknown as Record<string, unknown>[];
  user!.builtin = undefined;
  delete user!.builtin;
  user!.fields = [
    { type: "string", name: "name" },
    { type: "email", name: "email" },
    { type: "enumeration", name: "role", values: ["teacher", "admin"], source: { enum: "Role" } },
  ];
  user!.actions = [
    {
      name: "deactivate",
      label: "Deactivate",
      confirm: "They can no longer sign in.",
      color: "danger",
      allowWhen: {
        kind: "and",
        args: [
          { kind: "ne", left: v("record.id"), right: v("user.id") },
          { kind: "ne", left: v("record.role"), right: lit("admin") },
        ],
      },
      handler: "DeactivateUser",
    },
    {
      name: "deleteAccount",
      label: "Delete account",
      requires: "delete",
      confirmWith: "email",
      color: "danger",
      handler: "DeleteAccount",
    },
    {
      name: "changeRole",
      label: "Change role",
      input: [
        {
          type: "enumeration",
          name: "role",
          values: ["teacher", "admin"],
          required: true,
          source: { enum: "Role", allowedBy: "selfAssignableValues" },
        },
      ],
      handler: "ChangeRole",
    },
  ];
  test!.actions = [
    {
      name: "unpublish",
      label: "Unpublish",
      bulk: true,
      allowWhen: { kind: "eq", left: v("record.visibility"), right: lit("public") },
      handler: "UnpublishTest",
    },
  ];
  bundle.roles[0]!.grants.push({ contentType: "User", actions: ["read", "update", "delete"] });
  return bundle;
};

describe("admin actions in an embedded panel", () => {
  const result = filamentAdapter.generate(withActions(), embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";

  it("offers each action on the list's rows, behind its policy method", async () => {
    const table = content("app/Filament/Resources/Users/Schemas/UsersTable.php");
    expect(table).toContain("Action::make('deactivate')");
    expect(table).toContain(
      "->authorize(fn (User $record): bool => Gate::allows('deactivateAction', $record))",
    );
    await expect(table).toMatchFileSnapshot("./__golden__/embed/UsersTable.php");
  });

  it("asks for the record's own value before a typed confirmation", () => {
    const table = content("app/Filament/Resources/Users/Schemas/UsersTable.php");
    expect(table).toContain(
      "TextInput::make('confirmation')->label('Type the email to confirm')->required()->in(fn (User $record): array => [(string) $record->email])",
    );
  });

  it("takes an action's inputs as form fields, a host enumeration's by its allowed cases", () => {
    const table = content("app/Filament/Resources/Users/Schemas/UsersTable.php");
    expect(table).toContain(
      "Select::make('role')->options(fn (): array => PanelEnum::options(Role::class, 'selfAssignableValues'))->required()",
    );
  });

  it("offers a bulk action on the selected rows, each record checked", () => {
    const table = content("app/Filament/Resources/Tests/Schemas/TestsTable.php");
    expect(table).toContain("BulkAction::make('unpublish')");
    expect(table).toContain("->authorizeIndividualRecords('unpublishAction')");
  });

  it("refuses an action on the server: its policy method holds the grant it needs and its condition", async () => {
    const policy = content("app/Policies/UserPolicy.php");
    expect(policy).toContain("public function deactivateAction(User $user, User $record): bool");
    expect(policy).toContain("'record.id' => $record->getKey(),");
    expect(policy).toContain("public function deleteAccountAction(User $user, User $record): bool");
    await expect(policy).toMatchFileSnapshot("./__golden__/embed/UserPolicy.php");
  });

  it("runs the hand-written handler through PanelActions, which checks the policy again", async () => {
    await expect(content("app/Filament/CamisPanel/PanelActions.php")).toMatchFileSnapshot(
      "./__golden__/embed/PanelActions.php",
    );
    expect(content("app/Filament/CamisPanel/Contracts/AdminAction.php")).toContain(
      "interface AdminAction",
    );
    expect(content("app/Filament/CamisPanel/ActionRefused.php")).toContain("class ActionRefused");
  });

  it("seeds each handler once", async () => {
    const stub = result.files.find(
      (f) => f.path === "app/Filament/CamisPanel/Actions/DeactivateUser.php",
    );
    expect(stub?.mode).toBe("seed");
    await expect(stub!.content).toMatchFileSnapshot("./__golden__/embed/DeactivateUser.php");
  });

  it("reports no gap", () => {
    expect(result.gaps.gaps).toEqual([]);
  });
});

describe("admin actions without roles", () => {
  it("run unguarded where the project grants nothing", () => {
    const bundle = withActions();
    bundle.roles = [];
    const r = filamentAdapter.generate(bundle, { projectName: "classroom" });
    const table = r.files.find((f) => f.path.endsWith("TestsTable.php"))!.content;
    expect(table).toContain("Action::make('unpublish')");
    expect(table).not.toContain("Gate::");
  });
});
