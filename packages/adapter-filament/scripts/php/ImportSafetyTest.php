<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\File;
use App\Support\StrapiImport;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Phar;
use PharData;
use Tests\TestCase;

/**
 * A data import (strapi:import, the admin's Data Transfer, a push transfer) writes an archive's
 * files where the web server serves them, as an upload does, so it is held to the upload's rules:
 * no dot-file from any folder of the archive (an .htaccess would replace the folder's rules), no
 * name a host runs, no type a browser runs while none is listed, no image under another name; and a
 * file row's hash and ext, which name what the app later reads and deletes on the disk, must be a
 * plain name. What is not stored is listed among what was not imported, not counted. CI copies this
 * into the scaffolded app's tests/Feature (the strapi-api fixture).
 */
class ImportSafetyTest extends TestCase
{
    use RefreshDatabase;

    private string $dir = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        Storage::fake('camis-test-uploads');
        config(['camis.upload.disk' => 'camis-test-uploads', 'camis.upload.allowed_types' => null, 'camis.upload.denied_types' => []]);
        $this->dir = sys_get_temp_dir().'/camis-import-safety-'.bin2hex(random_bytes(4));
        mkdir($this->dir);
    }

    protected function tearDown(): void
    {
        foreach (glob($this->dir.'/*') ?: [] as $path) {
            unlink($path);
        }
        rmdir($this->dir);
        parent::tearDown();
    }

    private static function fixture(): string
    {
        $directory = getenv('CAMIS_TRANSFER_FIXTURES') ?: base_path('../packages/adapter-filament/src/strapi-api/__fixtures__/transfer');

        return $directory.'/strapi-php-export.tar.gz';
    }

    private static function png(): string
    {
        ob_start();
        imagepng(imagecreatetruecolor(4, 4));

        return (string) ob_get_clean();
    }

    /**
     * strapi-php's export with $assets added under assets/uploads/ and $files as more file rows.
     *
     * @param array<string, string> $assets
     * @param list<array<string, mixed>> $files
     */
    private function archive(array $assets, array $files = []): string
    {
        copy(self::fixture(), $this->dir.'/export.tar.gz');
        $tar = (new PharData($this->dir.'/export.tar.gz'))->decompress();
        $archive = new PharData($tar->getPath());
        foreach ($assets as $path => $bytes) {
            $archive->addFromString('assets/uploads/'.$path, $bytes);
        }
        $entities = (string) file_get_contents('phar://'.$tar->getPath().'/entities/entities_00001.jsonl');
        foreach ($files as $i => $data) {
            $entities .= json_encode(['type' => 'plugin::upload.file', 'id' => 900 + $i, 'data' => $data])."\n";
        }
        $archive->addFromString('entities/entities_00001.jsonl', $entities);
        $archive->compress(Phar::GZ, '.safety.tar.gz');

        return $this->dir.'/export.safety.tar.gz';
    }

    /** @return array<string, mixed> */
    private static function row(string $name, string $hash, string $ext, ?array $formats = null): array
    {
        return [
            'documentId' => substr(hash('sha256', $name), 0, 24), 'name' => $name, 'hash' => $hash, 'ext' => $ext, 'mime' => 'image/png', 'size' => 0.1,
            'url' => "/uploads/{$hash}{$ext}", 'provider' => 'local', 'formats' => $formats, 'folderPath' => '/',
            'createdAt' => '2026-10-29T02:24:21.471Z', 'updatedAt' => '2026-10-29T02:24:21.471Z', 'publishedAt' => '2026-10-29T02:24:21.472Z',
        ];
    }

    public function test_an_archive_s_files_are_stored_only_as_an_upload_would_be_and_the_rest_listed(): void
    {
        $import = StrapiImport::open($this->archive([
            '.htaccess' => 'AddType application/x-httpd-php .png',
            'sub/.htaccess' => 'AddType application/x-httpd-php .png',
            '.user.ini' => 'auto_prepend_file=x',
            'page.html' => '<!doctype html><html><body>x</body></html>',
            'logo.svg' => '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            'shell.php.png' => self::png(),
            'lib.inc' => '<?php echo 1;',
            'photo.jpg' => self::png(),
            'fine_1234567890.png' => self::png(),
        ]), null);

        $counts = $import->run(StrapiImport::STAGES);

        $stored = Storage::disk('camis-test-uploads')->allFiles();
        sort($stored);
        // strapi-php's six files, and the one image named as itself.
        $this->assertSame([
            'fine_1234567890.png', 'large_wide_4d8d8bfbfd.png', 'medium_wide_4d8d8bfbfd.png', 'my_notes_133b52f573.txt',
            'small_wide_4d8d8bfbfd.png', 'thumbnail_wide_4d8d8bfbfd.png', 'wide_4d8d8bfbfd.png',
        ], $stored);
        $this->assertSame(7, $counts['assets']);
        $skipped = $import->skipped();
        $this->assertSame("File name '.htaccess' is not allowed", $skipped['asset .htaccess'] ?? null);
        $this->assertSame("File name '.htaccess' is not allowed", $skipped['asset sub/.htaccess'] ?? null);
        $this->assertSame("File name '.user.ini' is not allowed", $skipped['asset .user.ini'] ?? null);
        $this->assertSame("File extension '.html' is not allowed", $skipped['asset page.html'] ?? null);
        $this->assertSame("File type 'image/svg+xml' is not allowed", $skipped['asset logo.svg'] ?? null);
        $this->assertSame("File extension '.php' is not allowed", $skipped['asset shell.php.png'] ?? null);
        $this->assertSame("File extension '.inc' is not allowed", $skipped['asset lib.inc'] ?? null);
        $this->assertSame("File extension '.jpg' does not match the file's content", $skipped['asset photo.jpg'] ?? null);
    }

    public function test_a_file_row_whose_hash_or_ext_is_not_a_plain_name_is_not_imported(): void
    {
        $import = StrapiImport::open($this->archive([], [
            self::row('env.png', '../../.env', ''),
            self::row('shell.png', 'shell', '.php'),
            self::row('dotted.png', 'x', '.png/../../y'),
            self::row('formats.png', 'formats_1234567890', '.png', ['thumbnail' => ['hash' => '../thumbnail', 'ext' => '.png', 'url' => '/uploads/thumbnail.png']]),
            self::row('fine.png', 'fine_1234567890', '.png'),
        ]), null);

        $counts = $import->run(StrapiImport::STAGES);

        // strapi-php's two files, and the one row that names a plain file.
        $this->assertSame(3, $counts['plugin::upload.file']);
        $this->assertSame(['fine_1234567890', 'my_notes_133b52f573', 'wide_4d8d8bfbfd'], File::query()->orderBy('hash')->pluck('hash')->all());
        $skipped = $import->skipped();
        foreach ([900, 901, 902, 903] as $id) {
            $this->assertArrayHasKey("file {$id}", $skipped);
        }
        $this->assertSame("File hash '../../.env' is not a plain name", $skipped['file 900']);
        $this->assertSame("File extension '.php' is not allowed", $skipped['file 901']);
        $this->assertSame("File extension '.png/../../y' is not a plain extension", $skipped['file 902']);
        $this->assertSame("File hash '../thumbnail' is not a plain name", $skipped['file 903']);
    }

    /**
     * Strapi's export writes every file in assets/uploads itself, where the disk keeps them by name:
     * one in a folder would be stored by its name alone, over another of the same name.
     */
    public function test_an_archive_s_file_in_a_folder_is_not_stored_over_another_of_its_name(): void
    {
        $import = StrapiImport::open($this->archive([
            'a/same_1234567890.png' => self::png(),
            'b/same_1234567890.png' => self::png(),
        ]), null);

        $import->run(StrapiImport::STAGES);

        $this->assertNotContains('same_1234567890.png', Storage::disk('camis-test-uploads')->allFiles());
        $skipped = $import->skipped();
        foreach (['a', 'b'] as $folder) {
            $this->assertSame('An archive\'s file lies in assets/uploads itself, not in a folder', $skipped["asset {$folder}/same_1234567890.png"] ?? null);
        }
    }
}
