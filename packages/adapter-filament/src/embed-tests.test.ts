import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";
import { embedOptions } from "./__fixtures__/embed";
import { withActions } from "./__fixtures__/panel";

describe("the embedded panel's test kit", () => {
  const result = filamentAdapter.generate(withActions(), embedOptions);
  const file = (p: string) => result.files.find((f) => f.path === p);

  it("seeds the helpers that make the host's users and records, once", async () => {
    const helpers = file("tests/CamisPanel.php");
    expect(helpers?.mode).toBe("seed");
    await expect(helpers!.content).toMatchFileSnapshot("./__golden__/embed/tests/CamisPanel.php");
  });

  it("proves the panel opens to admins and is refused to every other role, the guest and refused admins", async () => {
    const access = file("tests/Feature/CamisPanel/PanelAccessTest.php")!.content;
    expect(access).toContain("['teacher']");
    expect(access).toContain("->assertForbidden()");
    expect(access).toContain("camisPanelRefusedAdmins()");
    expect(access).toContain("UserResource::getUrl('index', panel: 'panel')");
    await expect(access).toMatchFileSnapshot("./__golden__/embed/tests/PanelAccessTest.php");
  });

  it("lets an admin's list follow a redirect within its own resource, as a single type's opens its entry", () => {
    const access = file("tests/Feature/CamisPanel/PanelAccessTest.php")!.content;
    expect(access).toContain(
      "expect($location)->toStartWith($url, \"{$url} sent an admin to {$location}\");",
    );
  });

  it("proves every action is refused to every role but the admins'", async () => {
    const actions = file("tests/Feature/CamisPanel/PanelActionsTest.php")!.content;
    expect(actions).toContain("'deactivateAction'");
    expect(actions).toContain("'unpublishAction'");
    await expect(actions).toMatchFileSnapshot("./__golden__/embed/tests/PanelActionsTest.php");
  });

  it("checks the host's tables still hold every column the IR names", async () => {
    const schema = file("tests/Feature/CamisPanel/PanelSchemaTest.php")!.content;
    expect(schema).toContain("'tests' => ['title', 'visibility', 'author_id']");
    await expect(schema).toMatchFileSnapshot("./__golden__/embed/tests/PanelSchemaTest.php");
  });

  it("is written into an embedded panel only", () => {
    const own = filamentAdapter.generate(withActions(), { projectName: "classroom" });
    expect(own.files.some((f) => f.path.startsWith("tests/Feature/CamisPanel/"))).toBe(false);
  });
});
