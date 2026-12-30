import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";
import { embedOptions } from "./__fixtures__/embed";
import { withActions } from "./__fixtures__/panel";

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
      "TextInput::make('confirmation')->label('Type the email to confirm')->trim()->required()->in(fn (User $record): array => [(string) $record->email])->validationMessages(['in' => 'That is not its email.'])",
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
