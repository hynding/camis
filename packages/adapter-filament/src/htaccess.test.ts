import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filamentAdapter } from "./generate";
import { catalog } from "./__fixtures__/catalog";
import { strapiApiBundle } from "./strapi-api/__fixtures__/strapi-api";
import { storageBundle } from "./strapi-api/storage/__fixtures__/storage";
import { emitPublicHtaccess, PUBLIC_HTACCESS_PATH } from "./htaccess";
import { emitStrapiMimeTypes } from "./strapi-api/upload/upload-security";

const htaccessOf = (result: ReturnType<typeof filamentAdapter.generate>): string | undefined =>
  result.files.find((f) => f.path === PUBLIC_HTACCESS_PATH)?.content;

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
    const htaccess = emitPublicHtaccess();
    expect(htaccess).toContain("RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]");
    expect(htaccess).toContain("RewriteRule ^ index.php [L]");
  });

  // The first rule reads the path asked for; the second the file Apache resolved it to, so a path
  // after a script's name (which a handler takes as path info, and runs the script) is refused too.
  it("runs no script but index.php, by the path asked for and by the file it resolves to", () => {
    const htaccess = emitPublicHtaccess();
    expect(htaccess).toContain("RewriteRule ^(?!index\\.php$).*\\.(?:");
    expect(htaccess).toContain("RewriteCond %{REQUEST_FILENAME} \\.(?:");
    expect(htaccess).toContain("RewriteRule !^index\\.php$ - [R=404,L]");
    for (const extension of ["php\\d*", "phtml", "phar", "shtml?", "cgi", "html?", "xhtml"])
      expect(htaccess).toContain(extension);
  });

  it("answers a dot-file in any folder but .well-known 404", () => {
    expect(emitPublicHtaccess()).toContain(
      "RewriteRule (?:^|/)\\.(?!well-known(?:/|$)) - [R=404,L]",
    );
  });

  // The upload API takes a file whatever the media fields accept (the Media Library, rich text),
  // so every upload it stores is served: as its fixed type where one is known, inline only as an
  // image, a video or a sound, and anything else downloaded as bytes.
  it("serves every upload the API stores, each as a fixed type, only media inline", () => {
    const htaccess = emitPublicHtaccess();
    expect(htaccess).toContain("RewriteRule ^(?:uploads|storage)/ - [T=image/png]");
    expect(htaccess).toContain("RewriteRule ^(?:uploads|storage)/ - [T=video/mp4]");
    expect(htaccess).toContain(
      "RewriteRule ^(?:uploads|storage)/ - [T=application/pdf,E=CAMIS_DOWNLOAD:1]",
    );
    expect(htaccess).toContain(
      "RewriteRule ^(?:uploads|storage)/ - [T=application/msword,E=CAMIS_DOWNLOAD:1]",
    );
    expect(htaccess).toContain(
      "RewriteRule ^(?:uploads|storage)/ - [T=application/octet-stream,E=CAMIS_DOWNLOAD:1]",
    );
    expect(htaccess).toContain(
      'Header always set Content-Disposition "attachment" env=CAMIS_DOWNLOAD',
    );
    for (const type of ["image/svg", "text/html", "/xml", "+xml", "javascript"])
      expect(htaccess).not.toContain(type);
  });

  // public/.htaccess refuses a name a host runs; the upload API must refuse exactly those, or it
  // would store a file no one can fetch, or one the server would run.
  it("refuses exactly the names the upload API refuses as a host's to run", () => {
    const run = /RewriteRule \^\(\?!index\\\.php\$\)\.\*\\\.\(\?:([^)]+)\)/.exec(
      emitPublicHtaccess(),
    );
    expect(run).not.toBeNull();
    const served = new RegExp(`^(?!index\\.php$).*\\.(?:${run![1]!})(?:\\.[^/]*)?$`, "i");
    const names = [
      "x.php",
      "x.PHP5",
      "x.phtml",
      "x.phar",
      "x.pht",
      "x.phps",
      "x.pgif",
      "x.inc",
      "x.cgi",
      "x.pl",
      "x.py",
      "x.sh",
      "x.asp",
      "x.aspx",
      "x.jsp",
      "x.shtml",
      "x.shtm",
      "x.html",
      "x.htm",
      "x.xhtml",
      "x.php.png",
      "x.png",
      "x.svg",
      "x.doc",
      "x.json",
      "x.heic",
      "x.txt",
      "x.mp4",
      "x.phpx",
      "x.xml",
      "x.js",
      "x.phtm",
      "x.var",
      "x.map",
      "x.asis",
      "x.var.png",
    ];
    const dir = mkdtempSync(join(tmpdir(), "camis-run-names-"));
    try {
      writeFileSync(join(dir, "StrapiMimeTypes.php"), emitStrapiMimeTypes());
      const refused = JSON.parse(
        execFileSync("php", [
          "-r",
          `require $argv[1]; echo json_encode(array_map(fn ($n) => App\\Support\\StrapiMimeTypes::nameRefusal($n) !== null, json_decode($argv[2])));`,
          join(dir, "StrapiMimeTypes.php"),
          JSON.stringify(names),
        ]).toString(),
      ) as boolean[];
      expect(names.filter((_, i) => refused[i])).toEqual(
        names.filter((name) => served.test(`uploads/${name}`)),
      );
      // A type map, an image map and a file sent as it is are handlers a host enables too.
      for (const name of ["x.var", "x.map", "x.asis", "x.var.png"])
        expect(served.test(`uploads/${name}`), name).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // PHP's answers carry the headers config/camis-http.php sets (an emptied one included); Apache's
  // own answers and the files it serves get the defaults.
  it("gives Apache's own answers the security headers, leaving the front controller's to the app", () => {
    const htaccess = emitPublicHtaccess();
    expect(htaccess).toContain(
      `Header always set X-Content-Type-Options "nosniff" "expr=!(%{REQUEST_FILENAME} == '%{CONTEXT_DOCUMENT_ROOT}/index.php' || %{REQUEST_FILENAME} =~ m#^(.*)/index\\.php$# && -f '$1/../artisan')"`,
    );
    expect(htaccess).toContain("Header always unset X-Powered-By");
  });

  // A handler an Apache host maps to an extension no list names yet still serves the file as it is.
  it("hands no file Apache serves but index.php to a handler", () => {
    expect(emitPublicHtaccess()).toContain(
      `<If "-f %{REQUEST_FILENAME} && !(%{REQUEST_FILENAME} == '%{CONTEXT_DOCUMENT_ROOT}/index.php' || %{REQUEST_FILENAME} =~ m#^(.*)/index\\.php$# && -f '$1/../artisan')">
    SetHandler default-handler
</If>`,
    );
  });

  // mod_dir would answer a folder with its own index.php or index.html, which no rule on the
  // path asked for sees.
  it("answers a folder under uploads/ or storage/ 404", () => {
    expect(emitPublicHtaccess()).toContain(
      `    RewriteEngine On

    # A folder under the uploads is missing, as a folder: never answered with an index file in it.
    RewriteCond %{REQUEST_FILENAME} -d
    RewriteRule ^(?:uploads|storage)(?:/|$) - [R=404,L]
`,
    );
  });

  // The front controller is the site's folder's own index file; any other folder holding an
  // index.php is missing, so mod_dir never hands that file to a handler or serves its source.
  it("answers any folder but the site's own that holds an index.php 404", () => {
    expect(emitPublicHtaccess()).toContain(
      `    # Any other folder holding an index.php, but the site's own (the empty path), is missing too.
    RewriteCond %{REQUEST_FILENAME} -d
    RewriteCond %{REQUEST_FILENAME}/index.php -f
    RewriteRule ^. - [R=404,L]
`,
    );
  });

  it("is the same file whatever the content model accepts", () => {
    expect(htaccessOf(filamentAdapter.generate(catalog, { projectName: "blog" }))).toBe(
      emitPublicHtaccess(),
    );
  });

  it("golden", async () => {
    await expect(emitPublicHtaccess()).toMatchFileSnapshot("./__golden__/public.htaccess");
  });
});
