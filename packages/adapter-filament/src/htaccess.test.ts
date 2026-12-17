import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { filamentAdapter } from "./generate";
import { catalog } from "./__fixtures__/catalog";
import { strapiApiBundle } from "./strapi-api/__fixtures__/strapi-api";
import { storageBundle } from "./strapi-api/storage/__fixtures__/storage";
import { emitPublicHtaccess, PUBLIC_HTACCESS_PATH, uploadKinds } from "./htaccess";

const htaccessOf = (result: ReturnType<typeof filamentAdapter.generate>): string | undefined =>
  result.files.find((f) => f.path === PUBLIC_HTACCESS_PATH)?.content;

type Kind = "image" | "video" | "audio" | "file";

/** The catalog with its media fields accepting the kinds given, or without any when `null`. */
const withMedia = (allowedTypes: Kind[] | undefined | null): IrDocument =>
  ({
    ...catalog.document,
    contentTypes: catalog.document.contentTypes.map((contentType) => ({
      ...contentType,
      fields: contentType.fields.flatMap((field): unknown[] =>
        field.type !== "media"
          ? [field]
          : allowedTypes === null
            ? []
            : [{ ...field, ...(allowedTypes === undefined ? {} : { allowedTypes }) }],
      ),
    })),
  }) as unknown as IrDocument;

// Laravel's skeleton .htaccess serves whatever lies under public/ and hands any script a host runs
// to its handler: an upload named x.php, or x.php/a.png. camis writes its own, on every project.
describe("public/.htaccess", () => {
  it("is generated on both API styles and both storage layouts, marked as generated", () => {
    for (const result of [
      filamentAdapter.generate(catalog, { projectName: "blog" }),
      filamentAdapter.generate(strapiApiBundle, { projectName: "oyl", apiStyle: "strapi" }),
      filamentAdapter.generate(storageBundle, {
        projectName: "oyl",
        apiStyle: "strapi",
        storageLayout: "strapi",
      }),
    ]) {
      const htaccess = htaccessOf(result);
      expect(htaccess).toBeDefined();
      expect(htaccess!.startsWith("# @camis:generated")).toBe(true);
    }
  });

  it("keeps Laravel's own rules: the Authorization header and the front controller", () => {
    const htaccess = emitPublicHtaccess(["image"]);
    expect(htaccess).toContain("RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]");
    expect(htaccess).toContain("RewriteRule ^ index.php [L]");
  });

  // The first rule reads the path asked for; the second the file Apache resolved it to, so a path
  // after a script's name (which a handler takes as path info, and runs the script) is refused too.
  it("runs no script but index.php, by the path asked for and by the file it resolves to", () => {
    const htaccess = emitPublicHtaccess(["image"]);
    expect(htaccess).toContain("RewriteRule ^(?!index\\.php$).*\\.(?:");
    expect(htaccess).toContain("RewriteCond %{REQUEST_FILENAME} \\.(?:");
    expect(htaccess).toContain("RewriteRule !^index\\.php$ - [R=404,L]");
    for (const extension of ["php\\d*", "phtml", "phar", "shtml?", "cgi", "html?", "xhtml"])
      expect(htaccess).toContain(extension);
  });

  it("answers a dot-file in any folder but .well-known 404", () => {
    expect(emitPublicHtaccess(["image"])).toContain(
      "RewriteRule (?:^|/)\\.(?!well-known(?:/|$)) - [R=404,L]",
    );
  });

  it("serves an upload only as a kind the content model accepts, each as its fixed type", () => {
    const images = emitPublicHtaccess(["image"]);
    expect(images).toContain("RewriteRule ^(?:uploads|storage)/ - [T=image/png]");
    expect(images).toContain("RewriteRule ^(?:uploads|storage)/ - [T=image/jpeg]");
    expect(images).not.toContain("application/pdf");
    expect(images).not.toContain("video/mp4");
    // Never a kind a browser runs, whatever the model accepts.
    const everything = emitPublicHtaccess(["image", "video", "audio", "file"]);
    for (const type of ["image/svg", "text/html", "/xml", "+xml", "javascript"])
      expect(everything).not.toContain(type);
    expect(everything).toContain("[T=application/pdf]");
    expect(everything).toContain("[T=video/mp4]");
    expect(everything).toContain("[T=audio/mpeg]");
  });

  // A document someone uploaded is never shown in the site's own origin.
  it("has a document downloaded rather than shown", () => {
    const htaccess = emitPublicHtaccess(["file"]);
    expect(htaccess).toContain(
      'Header always set Content-Disposition "attachment" env=CAMIS_DOWNLOAD',
    );
    expect(emitPublicHtaccess(["image"])).not.toContain("CAMIS_DOWNLOAD");
  });

  // PHP's answers carry the headers config/camis-http.php sets (an emptied one included); Apache's
  // own answers and the files it serves get the defaults.
  it("gives Apache's own answers the security headers, leaving index.php's to the app", () => {
    const htaccess = emitPublicHtaccess(["image"]);
    expect(htaccess).toContain(
      `Header always set X-Content-Type-Options "nosniff" "expr=%{REQUEST_FILENAME} !~ m#/index\\.php$#"`,
    );
    expect(htaccess).toContain("Header always unset X-Powered-By");
  });

  it("accepts the kinds the media fields accept, every kind for a field that names none", () => {
    expect(uploadKinds(withMedia(["image"]))).toEqual(["image"]);
    expect(uploadKinds(withMedia(["image", "file"]))).toEqual(["image", "file"]);
    expect(uploadKinds(withMedia(undefined))).toEqual(["image", "video", "audio", "file"]);
    // The upload API takes a file whatever the model holds: no media field accepts every kind.
    expect(uploadKinds(withMedia(null))).toEqual(["image", "video", "audio", "file"]);
    expect(
      htaccessOf(
        filamentAdapter.generate(
          { ...catalog, document: withMedia(["image"]) },
          { projectName: "blog" },
        ),
      ),
    ).toBe(emitPublicHtaccess(["image"]));
  });

  it("golden", async () => {
    await expect(emitPublicHtaccess(["image", "video", "audio", "file"])).toMatchFileSnapshot(
      "./__golden__/public.htaccess",
    );
  });
});
