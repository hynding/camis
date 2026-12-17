import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort } from "./test-support/free-port";
import { emitPublicHtaccess } from "./htaccess";

// Apache itself reading the generated public/.htaccess, where one is installed (GitHub's Ubuntu
// runners have it; CAMIS_APACHE2 and CAMIS_APACHE2_MODULES name another). No PHP handler is loaded:
// each index.php is a CGI script instead, whose answer shows that it ran (its file as it lies, that
// it was served instead).
const APACHE = process.env.CAMIS_APACHE2 ?? "/usr/sbin/apache2";
const MODULES = process.env.CAMIS_APACHE2_MODULES ?? "/usr/lib/apache2/modules";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);

// "ran 42 <name>" when run; its own text, served as a file, holds no "ran 42".
const script = (name: string): string =>
  `#!/bin/sh\nprintf 'Content-type: text/plain\\n\\n'\necho "ran $((6 * 7)) ${name}"\n`;
const FRONT = "ran 42 the front controller";

const optional = (name: string, file: string): string =>
  existsSync(join(MODULES, file)) ? `LoadModule ${name} ${MODULES}/${file}\n` : "";

const available =
  existsSync(APACHE) &&
  ["mod_rewrite.so", "mod_cgi.so", "mod_alias.so"].every((file) => existsSync(join(MODULES, file)));

describe.runIf(available)("public/.htaccess under Apache", () => {
  let root = "";
  let server: ChildProcess | undefined;
  let port = 0;
  const url = (path: string) => `http://127.0.0.1:${port}${path}`;

  beforeAll(async () => {
    port = await freePort("CAMIS_APACHE_PORT");
    root = mkdtempSync(join(tmpdir(), "camis-apache-"));
    const pub = join(root, "public");
    // The same app installed in a folder of a site (reached by an alias of the site's folder): its
    // front controller is the index.php in the folder beside Laravel's artisan.
    const site = join(root, "site", "app");
    const files: Record<string, string | Buffer> = {
      ".htaccess": emitPublicHtaccess(),
      "index.php": script("the front controller"),
      ".env.backup": "APP_KEY=secret",
      ".user.ini": "enable_post_data_reading = Off",
      "backup.sql": "dump",
      "robots.txt": "User-agent: *",
      "css/app.css": "body{}",
      "uploads/photo.png": PNG,
      "uploads/PHOTO.JPG": PNG,
      "uploads/report.pdf": "%PDF-1.4",
      "uploads/shell.php": "<?php echo 1;",
      "uploads/shell.php.png": PNG,
      "uploads/x.php": "<?php echo 1;",
      "uploads/page.html": "<script>alert(1)</script>",
      "uploads/drawing.svg": "<svg/>",
      "uploads/clip.mp4": "mp4",
      "uploads/letter.doc": "doc",
      "uploads/sheet.xls": "xls",
      "uploads/note.rtf": "{\\rtf1}",
      "uploads/data.json": "{}",
      "uploads/photo.heic": "heic",
      "uploads/model.stl": "stl",
      "uploads/blob": "bytes",
      // Type maps, image maps and send-as-is files, which Debian's Apache runs by their names.
      "uploads/front.var": "URI: ../index.php\nContent-type: text/html\n",
      "uploads/inline.var":
        "Content-type: text/html\nBody:----x--\n<script>alert(1)</script>\n----x--\n",
      "uploads/other.var": "URI: photo.png\nContent-type: text/html\n",
      "uploads/nav.map": "default ../index.php\n",
      "uploads/raw.asis": "Status: 200 OK\nContent-type: text/html\n\n<script>alert(1)</script>\n",
      // A handler no list names: the folder's own (an unknown future one) must not run it either.
      "uploads/plain.camisrun": "<script>alert(1)</script>",
      "uploads/sub/.htaccess": "# left by an archive",
      ".well-known/security.txt": "Contact: x",
      // Folders mod_dir would answer with the index file in them.
      "uploads/y/index.php": script("a script in an upload folder"),
      "storage/x/index.php": script("a script in a storage folder"),
      "uploads/z/index.html": "<script>alert(1)</script>",
      "vendor/w/index.php": script("a script in another folder"),
      "uploads/a/b/index.php": script("a script deeper in an upload folder"),
      // A folder the app ships with an index.php, one with artisan a folder up (no app's
      // front controller for all that), and a folder whose index file is a page.
      "sub/index.php": script("a script in a shipped folder"),
      "sub3/artisan": "#!/usr/bin/env php",
      "sub3/x/index.php": script("a script beside an artisan"),
      "docs/index.html": "<p>docs</p>",
    };
    const siteFiles: Record<string, string> = {
      artisan: "#!/usr/bin/env php",
      "public/.htaccess": emitPublicHtaccess(),
      "public/index.php": script("the front controller"),
      "public/css/app.css": "body{}",
      "public/uploads/y/index.php": script("a script in an upload folder"),
    };
    const write = (dir: string, all: Record<string, string | Buffer>) => {
      for (const [path, content] of Object.entries(all)) {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), content);
        if (path.endsWith("index.php")) chmodSync(join(dir, path), 0o755);
      }
    };
    write(pub, files);
    write(site, siteFiles);
    chmodSync(root, 0o755);
    const user = process.getuid?.() === 0 ? "User nobody\nGroup nogroup\n" : "";
    writeFileSync(
      join(root, "httpd.conf"),
      `ServerRoot "${root}"
ServerName localhost
Listen 127.0.0.1:${port}
${user}LoadModule mpm_prefork_module ${MODULES}/mod_mpm_prefork.so
LoadModule authz_core_module ${MODULES}/mod_authz_core.so
LoadModule mime_module ${MODULES}/mod_mime.so
LoadModule dir_module ${MODULES}/mod_dir.so
LoadModule alias_module ${MODULES}/mod_alias.so
LoadModule cgi_module ${MODULES}/mod_cgi.so
LoadModule rewrite_module ${MODULES}/mod_rewrite.so
LoadModule headers_module ${MODULES}/mod_headers.so
LoadModule negotiation_module ${MODULES}/mod_negotiation.so
${optional("imagemap_module", "mod_imagemap.so")}${optional("asis_module", "mod_asis.so")}TypesConfig /etc/mime.types
# Handlers Debian's Apache maps by name, and one standing for any handler a host adds.
AddHandler type-map var
${existsSync(join(MODULES, "mod_imagemap.so")) ? "AddHandler imap-file map\n" : ""}${existsSync(join(MODULES, "mod_asis.so")) ? "AddHandler send-as-is asis\n" : ""}AddHandler type-map camisrun
AddHandler cgi-script .php
DirectoryIndex index.php index.html
PidFile ${root}/httpd.pid
ErrorLog ${root}/error.log
DocumentRoot "${pub}"
Alias /site "${join(root, "site")}"
<Directory "${root}">
    AllowOverride FileInfo Options=Indexes,MultiViews
    Options +ExecCGI
    Require all granted
    # As a handler that takes a path after a script's name (PHP's) would.
    AcceptPathInfo On
</Directory>
`,
    );
    // Its own process group: Apache's prefork signals its whole group as it stops.
    server = spawn(APACHE, ["-f", join(root, "httpd.conf"), "-DFOREGROUND"], {
      stdio: "ignore",
      detached: true,
    });
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        await fetch(url("/robots.txt"));
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error(`Apache did not start: ${readFileSync(join(root, "error.log"), "utf8")}`);
  });
  afterAll(() => {
    if (server?.pid !== undefined) process.kill(-server.pid, "SIGTERM");
    rmSync(root, { recursive: true, force: true });
  });

  const status = async (path: string) => (await fetch(url(path))).status;

  it("runs no script but index.php, by its path or by the file it resolves to", async () => {
    for (const path of [
      "/uploads/shell.php",
      "/uploads/SHELL.PHP",
      "/uploads/shell.php.png",
      "/uploads/x.php/a.png",
      "/index.php/a.png",
    ])
      expect(await status(path), path).toBe(404);
  });

  it("serves no dot-file, but .well-known", async () => {
    for (const path of ["/.env.backup", "/.user.ini", "/.htaccess", "/uploads/sub/.htaccess"])
      expect(await status(path), path).toBe(404);
    expect(await status("/.well-known/security.txt")).toBe(200);
  });

  it("serves an image or a video inline as its fixed type, a document as a download, no page", async () => {
    const png = await fetch(url("/uploads/photo.png"));
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(url("/uploads/PHOTO.JPG"))).headers.get("content-type")).toBe("image/jpeg");
    const pdf = await fetch(url("/uploads/report.pdf"));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe("attachment");
    expect(png.headers.get("content-disposition")).toBeNull();
    expect(await status("/uploads/page.html")).toBe(404);
    const clip = await fetch(url("/uploads/clip.mp4"));
    expect(clip.headers.get("content-type")).toBe("video/mp4");
    expect(clip.headers.get("content-disposition")).toBeNull();
  });

  // Whatever the upload API stores is fetched, so a file it took is never missing: a document or
  // data as its type, downloaded; anything else (an SVG a deployment allowed, a model, a file
  // without an extension) as bytes, downloaded.
  it("serves every other upload as a download of a fixed type", async () => {
    for (const [path, type] of [
      ["/uploads/letter.doc", "application/msword"],
      ["/uploads/sheet.xls", "application/vnd.ms-excel"],
      ["/uploads/note.rtf", "application/rtf"],
      ["/uploads/data.json", "application/json"],
      ["/uploads/photo.heic", "image/heic"],
      ["/uploads/drawing.svg", "application/octet-stream"],
      ["/uploads/model.stl", "application/octet-stream"],
      ["/uploads/blob", "application/octet-stream"],
    ] as const) {
      const answer = await fetch(url(path));
      expect(answer.status, path).toBe(200);
      expect(answer.headers.get("content-type"), path).toBe(type);
      expect(answer.headers.get("content-disposition"), path).toBe("attachment");
      expect(answer.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("serves only the kinds of file the app ships, and sends the rest to Laravel", async () => {
    expect(await status("/backup.sql")).toBe(404);
    expect(await status("/robots.txt")).toBe(200);
    const css = await fetch(url("/css/app.css"));
    expect(css.status).toBe(200);
    expect(css.headers.get("x-frame-options")).toBe("DENY");
    expect(css.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    // A path no file answers reaches the front controller, whose answer is left to the app.
    const routed = await fetch(url("/api/articles"));
    expect(await routed.text()).toBe(`${FRONT}\n`);
    expect(routed.headers.get("x-frame-options")).toBeNull();
  });

  it("runs no type map, image map or send-as-is file, nor a handler no list names", async () => {
    for (const path of [
      "/uploads/front.var",
      "/uploads/inline.var",
      "/uploads/other.var",
      "/uploads/nav.map",
      "/uploads/raw.asis",
    ])
      expect(await status(path), path).toBe(404);
    const unknown = await fetch(url("/uploads/plain.camisrun"));
    expect(unknown.status).toBe(200);
    expect(unknown.headers.get("content-type")).toBe("application/octet-stream");
    expect(await unknown.text()).toBe("<script>alert(1)</script>");
  });

  it("runs index.php, the front controller, at the site's root or in a folder of it", async () => {
    for (const path of [
      "/",
      "/index.php",
      "/api/articles",
      "/site/app/public/",
      "/site/app/public/index.php",
      "/site/app/public/api/articles",
    ])
      expect(await (await fetch(url(path))).text(), path).toBe(`${FRONT}\n`);
    expect(await status("/site/app/public/css/app.css")).toBe(200);
  });

  it("answers a folder under uploads/ or storage/ 404, never with an index file in it", async () => {
    for (const path of [
      "/uploads/y/",
      "/uploads/y/?a",
      "/uploads/y",
      "/storage/x/",
      "/storage/x",
      "/uploads/z/",
      "/uploads/",
      "/uploads",
      "/storage",
      "/site/app/public/uploads/y/",
    ])
      expect(await status(path), path).toBe(404);
  });

  it("answers a folder holding an index.php 404, neither running it nor serving its source", async () => {
    for (const path of ["/vendor/w/", "/sub/", "/sub", "/sub3/x/", "/sub3/x", "/uploads/a/b/"]) {
      const answer = await fetch(url(path));
      expect(answer.status, path).toBe(404);
      const body = await answer.text();
      expect(body, path).not.toContain("ran 42");
      expect(body, path).not.toContain("#!/bin/sh");
      expect(answer.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("still serves a folder whose index file is a page", async () => {
    for (const path of ["/docs/", "/docs"]) {
      const answer = await fetch(url(path));
      expect(answer.status, path).toBe(200);
      expect(await answer.text(), path).toBe("<p>docs</p>");
    }
  });

  it("gives any index.php but the front controller the security headers of a file Apache serves", async () => {
    const refused = await fetch(url("/sub/index.php"));
    expect(refused.status).toBe(404);
    expect(refused.headers.get("x-content-type-options")).toBe("nosniff");
    expect(refused.headers.get("x-frame-options")).toBe("DENY");
    expect(refused.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("gives a refusal the security headers", async () => {
    const refused = await fetch(url("/uploads/shell.php"));
    expect(refused.headers.get("x-content-type-options")).toBe("nosniff");
    expect(refused.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
