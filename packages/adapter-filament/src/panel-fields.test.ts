import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "./generate";
import { embedBundle, embedOptions } from "./__fixtures__/embed";

const withSettings = (): IrBundle => {
  const bundle = structuredClone(embedBundle);
  const test = bundle.document.contentTypes[1]!;
  test.fields[1] = {
    type: "enumeration",
    name: "visibility",
    values: ["private", "public"],
    source: { enum: "Visibility" },
    help: "Public tests are listed in the library.",
  } as never;
  bundle.document.contentTypes.push({
    name: "SiteSetting",
    kind: "single",
    fields: [
      { type: "integer", name: "materialsMaxFiles", help: { hint: "MaterialsMaxFilesHint" } },
      {
        type: "enumeration",
        name: "defaultRole",
        values: ["teacher", "student", "admin"],
        source: { enum: "Role", allowedBy: "selfAssignableValues" },
      },
    ],
  } as never);
  bundle.roles[0]!.grants.push({ contentType: "SiteSetting", actions: ["read", "update"] });
  return bundle;
};

describe("host enumerations and help text in an embedded panel", () => {
  const result = filamentAdapter.generate(withSettings(), embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";

  it("offers a host enumeration's own cases, labelled by it, limited by its allowedBy method", async () => {
    const form = content("app/Filament/Resources/SiteSettings/Schemas/SiteSettingForm.php");
    expect(form).toContain("use App\\Enums\\Role;");
    expect(form).toContain(
      "Select::make('default_role')->options(fn (): array => PanelEnum::options(Role::class, 'selfAssignableValues'))",
    );
    await expect(form).toMatchFileSnapshot("./__golden__/embed/SiteSettingForm.php");
  });

  it("lists a host enumeration's value by its label", () => {
    const table = content("app/Filament/Resources/Tests/Schemas/TestsTable.php");
    expect(table).toContain(
      "TextColumn::make('visibility')->formatStateUsing(fn ($state): string => PanelEnum::label(Visibility::class, $state))",
    );
  });

  it("writes the support class reading a host enumeration", async () => {
    await expect(content("app/Filament/CamisPanel/PanelEnum.php")).toMatchFileSnapshot(
      "./__golden__/embed/PanelEnum.php",
    );
  });

  it("shows help text under the field, worded by a hint where it names one", () => {
    const test = content("app/Filament/Resources/Tests/Schemas/TestForm.php");
    expect(test).toContain("->helperText('Public tests are listed in the library.')");
    const site = content("app/Filament/Resources/SiteSettings/Schemas/SiteSettingForm.php");
    expect(site).toContain(
      "->helperText(fn (): ?string => app(MaterialsMaxFilesHint::class)->text())",
    );
  });

  it("seeds each hint once, as hand-written code behind a generated contract", async () => {
    const stub = result.files.find(
      (f) => f.path === "app/Filament/CamisPanel/Hints/MaterialsMaxFilesHint.php",
    );
    expect(stub?.mode).toBe("seed");
    await expect(stub!.content).toMatchFileSnapshot("./__golden__/embed/MaterialsMaxFilesHint.php");
    expect(content("app/Filament/CamisPanel/Contracts/Hint.php")).toContain("interface Hint");
  });

  it("compares a host enumeration's value in a condition as its plain value", () => {
    const policy = content("app/Policies/TestPolicy.php");
    expect(policy).toContain("'record.visibility' => PanelValue::of($record->visibility),");
    expect(content("app/Filament/CamisPanel/PanelValue.php")).toContain("BackedEnum");
  });

  it("reports no gap", () => {
    expect(result.gaps.gaps).toEqual([]);
  });
});

describe("host enumerations and help text in an app of camis's own", () => {
  const result = filamentAdapter.generate(withSettings(), { projectName: "classroom" });
  const form = result.files.find((f) => f.path.endsWith("SiteSettingForm.php"))!.content;

  it("shows help text there too", () => {
    expect(result.files.find((f) => f.path.endsWith("TestForm.php"))!.content).toContain(
      "->helperText('Public tests are listed in the library.')",
    );
    expect(form).toContain("app(MaterialsMaxFilesHint::class)");
  });

  it("offers the IR's values where no host enumeration exists, and says so", () => {
    expect(form).toContain("Select::make('default_role')->options(['teacher' => 'teacher'");
    const gaps = result.gaps.gaps.filter((g) => g.feature === "hostEnum");
    expect(gaps.map((g) => [g.location.contentType, g.location.field, g.severity])).toEqual([
      ["Test", "visibility", "downgrade"],
      ["SiteSetting", "defaultRole", "downgrade"],
    ]);
  });
});

describe("form rules the site's settings need", () => {
  const bundle = withSettings();
  const settings = bundle.document.contentTypes.find((ct) => ct.name === "SiteSetting")!;
  settings.fields.push(
    { type: "boolean", name: "bannerEnabled" } as never,
    { type: "text", name: "bannerText", requiredWhen: { on: "bannerEnabled" } } as never,
    { type: "integer", name: "maxFiles", min: 1, max: 10000, label: "Files per teacher" } as never,
    { type: "string", name: "tagline", trim: true } as never,
  );
  const result = filamentAdapter.generate(bundle, embedOptions);
  const content = (p: string) => result.files.find((f) => f.path === p)?.content ?? "";
  const form = content("app/Filament/Resources/SiteSettings/Schemas/SiteSettingForm.php");

  it("requires a field while the switch it names is on", () => {
    expect(form).toContain("Textarea::make('banner_text')->requiredIfAccepted('banner_enabled')");
  });

  it("holds a number to its bounds", () => {
    expect(form).toContain(
      "TextInput::make('max_files')->numeric()->integer()->minValue(1)->maxValue(10000)",
    );
  });

  it("names a field by its label, in the form and in its errors", () => {
    expect(form).toContain("->maxValue(10000)->label('Files per teacher')");
  });

  it("stores a trimmed text left blank as no value, as the host's model has no cast of camis's", () => {
    expect(form).toContain(
      "TextInput::make('tagline')->trim()->dehydrateStateUsing(fn (mixed $state): mixed => TrimmedText::of($state))",
    );
    expect(form).toContain("use App\\Casts\\TrimmedText;");
    expect(result.files.some((f) => f.path === "app/Casts/TrimmedText.php")).toBe(true);
  });

  it("opens a single type's one entry from its list, as a settings page", () => {
    const list = content("app/Filament/Resources/SiteSettings/Pages/ListSiteSettings.php");
    expect(list).toContain("$entry = SiteSettingResource::entry();");
    expect(content("app/Filament/Resources/SiteSettings/SiteSettingResource.php")).toContain(
      "public static function entry(): ?SiteSetting",
    );
  });
});
