import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";
import { mediaTypesBundle } from "./strapi-api/__fixtures__/media-types";

// #100: a media field's MIME types. On the Strapi API style the files it links are the media
// library's, so its link is checked wherever one is written (the API, GraphQL and the MCP tools
// through StrapiRelations, an upload linking itself, the admin's picker); on the Laravel API style
// the admin's upload is checked, while the API takes a path as text, which is reported.
const generate = (apiStyle: "strapi" | "laravel") =>
  filamentAdapter.generate(mediaTypesBundle, { projectName: "claims", apiStyle });
const content = (files: { path: string; content: string }[], path: string) =>
  files.find((f) => f.path === path)?.content ?? "";

describe("a media field's MIME types on the Filament target", () => {
  describe("Strapi API style", () => {
    const { files, gaps } = generate("strapi");

    it("gives each media link its types, the entry's and a component item's", () => {
      const serializer = content(files, "app/Http/Serializers/ClaimSerializer.php");
      expect(serializer).toMatch(
        /'scan' => \['relation' => 'scan', 'kind' => 'mediaOne', [^\n]*'mimeTypes' => \['application\/pdf', 'image\/\*'\]\],/,
      );
      expect(serializer).toMatch(
        /'photos' => \['relation' => 'photos', 'kind' => 'mediaMany', [^\n]*'mimeTypes' => \['image\/png'\]\],/,
      );
      expect(serializer).toMatch(
        /'copy' => \['relation' => 'copy', 'kind' => 'mediaOne', [^\n]*'mimeTypes' => \['application\/pdf'\]\],/,
      );
    });

    it("has the admin's picker take only those types", () => {
      const form = content(files, "app/Filament/Resources/Claims/Schemas/ClaimForm.php");
      expect(form).toContain(
        "MediaPicker::make('scan', multiple: false, mimeTypes: ['application/pdf', 'image/*'])",
      );
      expect(form).toContain(
        "MediaPicker::make('photos', multiple: true, mimeTypes: ['image/png'])",
      );
      expect(form).toContain(
        "MediaPicker::make('copy', multiple: false, mimeTypes: ['application/pdf'])",
      );
    });

    it("checks a link against them, and an upload linking itself", () => {
      expect(content(files, "app/Support/StrapiRelations.php")).toContain(
        "StrapiMimeTypes::listedIn(",
      );
      expect(content(files, "app/Http/Controllers/Api/UploadController.php")).toContain(
        "StrapiMimeTypes::listedIn(",
      );
    });

    it("reports nothing", () => {
      expect(gaps.gaps.filter((g) => g.feature === "mediaMimeTypes")).toEqual([]);
    });
  });

  describe("Laravel API style", () => {
    const { files, gaps } = generate("laravel");

    it("has the admin's upload take only those types", () => {
      const form = content(files, "app/Filament/Resources/Claims/Schemas/ClaimForm.php");
      expect(form).toContain(
        "FileUpload::make('scan')->acceptedFileTypes(['application/pdf', 'image/*'])",
      );
      expect(form).toContain(
        "FileUpload::make('photos')->multiple()->acceptedFileTypes(['image/png'])",
      );
      expect(form).toContain("FileUpload::make('copy')->acceptedFileTypes(['application/pdf'])");
    });

    it("reports the API, which takes a stored file's path as text", () => {
      expect(
        gaps.gaps
          .filter((g) => g.feature === "mediaMimeTypes")
          .map((g) => [g.severity, g.location, g.message]),
      ).toEqual([
        [
          "downgrade",
          { contentType: "Claim", field: "scan" },
          "\"scan\" takes only files of type application/pdf, image/*; the Laravel API style's API takes a stored file's path as text, which it does not check (the admin's upload does)",
        ],
        [
          "downgrade",
          { contentType: "Claim", field: "photos" },
          "\"photos\" takes only files of type image/png; the Laravel API style's API takes a stored file's path as text, which it does not check (the admin's upload does)",
        ],
        [
          "downgrade",
          { component: "Receipt", field: "copy" },
          "\"copy\" takes only files of type application/pdf; the Laravel API style's API takes a stored file's path as text, which it does not check (the admin's upload does)",
        ],
      ]);
    });
  });
});
