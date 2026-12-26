<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\File;
use App\Support\StrapiApiTokens;
use App\Support\StrapiError;
use App\Support\StrapiUpload;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * What the upload API stores where the web server serves it (public/uploads by default), which a
 * server sends by its name's extension: nothing named as a host's settings or as something a host
 * runs (in any part of the name, as Apache's handlers read x.php.png), no type a browser runs
 * unless CAMIS_UPLOAD_ALLOWED_TYPES lists it, no image under another image's name or without one,
 * and no name the disk cannot hold. CI copies this into the scaffolded app's tests/Feature (the
 * strapi-api fixture).
 */
class UploadSafetyTest extends TestCase
{
    use RefreshDatabase;

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        Storage::fake('camis-test-uploads');
        config(['camis.upload.disk' => 'camis-test-uploads', 'camis.upload.allowed_types' => null, 'camis.upload.denied_types' => []]);
        $this->token = StrapiApiTokens::create(['name' => 'full', 'type' => 'full-access'])['accessKey'];
    }

    private static function png(): string
    {
        $image = imagecreatetruecolor(4, 4);
        ob_start();
        imagepng($image);

        return (string) ob_get_clean();
    }

    private static function jpeg(): string
    {
        $image = imagecreatetruecolor(4, 4);
        ob_start();
        imagejpeg($image);

        return (string) ob_get_clean();
    }

    private function upload(string $name, string $content): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->post('/api/upload', ['files' => UploadedFile::fake()->createWithContent($name, $content)], ['Authorization' => 'Bearer '.$this->token, 'Accept' => 'application/json']);
    }

    private function assertRefused(TestResponse $response, ?string $message = null): void
    {
        $response->assertStatus(400)->assertJsonPath('data', null)->assertJsonPath('error.name', 'ValidationError');
        if ($message !== null) {
            $response->assertJsonPath('error.message', $message);
        }
    }

    public function test_an_image_named_as_another_or_without_an_extension_is_refused(): void
    {
        $this->assertRefused($this->upload('photo.jpg', self::png()), "File extension '.jpg' does not match the file's content");
        $this->assertRefused($this->upload('photo', self::png()), 'A file without an extension is not allowed');
        $this->assertRefused($this->upload('page.png', '<html><body><script>alert(1)</script></body></html>'), "File extension '.png' does not match the file's content");
        $this->assertSame(0, File::query()->count());
        $this->assertSame([], Storage::disk('camis-test-uploads')->allFiles());
    }

    public function test_a_name_a_host_runs_or_reads_its_settings_from_is_refused_in_any_part(): void
    {
        $this->assertRefused($this->upload('lib.inc', '<?php echo 1;'), "File extension '.inc' is not allowed");
        $this->assertRefused($this->upload('shell.php.png', self::png()), "File extension '.php' is not allowed");
        $this->assertRefused($this->upload('run.cgi', '#!/bin/sh'), "File extension '.cgi' is not allowed");
        // A type map, an image map and a file sent as it is: handlers Debian's Apache maps by name.
        $this->assertRefused($this->upload('page.var', "URI: ../index.php\nContent-type: text/html\n"), "File extension '.var' is not allowed");
        $this->assertRefused($this->upload('nav.map', "default ../index.php\n"), "File extension '.map' is not allowed");
        $this->assertRefused($this->upload('raw.asis', "Status: 200 OK\n\nx"), "File extension '.asis' is not allowed");
        $this->assertRefused($this->upload('.htaccess', 'AddType application/x-httpd-php .png'), "File name '.htaccess' is not allowed");
        $this->assertRefused($this->upload('.user.ini', 'auto_prepend_file=x'), "File name '.user.ini' is not allowed");
        $this->assertRefused($this->upload('web.config', '<configuration/>'), "File name 'web.config' is not allowed");
        $this->assertSame([], Storage::disk('camis-test-uploads')->allFiles());
    }

    public function test_a_type_a_browser_runs_is_refused_while_no_types_are_listed(): void
    {
        $this->assertRefused($this->upload('page.html', '<!doctype html><html><body>x</body></html>'), "File extension '.html' is not allowed");
        $this->assertRefused($this->upload('page.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"></html>'));
        $this->assertRefused($this->upload('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
        $this->assertRefused($this->upload('feed.xml', '<?xml version="1.0"?><feed/>'));
        $this->assertRefused($this->upload('app.js', 'alert(1)'));
        $this->assertSame([], Storage::disk('camis-test-uploads')->allFiles());

        // A deployment that lists a type takes it: the list is its own choice. A page is still
        // refused by its name, which public/.htaccess will not serve either.
        config(['camis.upload.allowed_types' => ['image/*', 'text/html']]);
        $this->upload('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>')->assertCreated();
        $this->assertRefused($this->upload('page.htm', '<!doctype html><html><body>x</body></html>'), "File extension '.htm' is not allowed");
    }

    public function test_an_image_named_as_itself_and_a_text_file_are_stored(): void
    {
        $this->upload('photo.png', self::png())->assertCreated()->assertJsonPath('0.ext', '.png');
        $this->upload('Photo.JPG', self::jpeg())->assertCreated()->assertJsonPath('0.ext', '.jpg');
        $this->upload('notes.txt', "notes\n")->assertCreated()->assertJsonPath('0.ext', '.txt');
        $this->upload('report.pdf', "%PDF-1.4\n%%EOF\n")->assertCreated();
        $this->assertCount(4, Storage::disk('camis-test-uploads')->allFiles());
    }

    /** A name longer than the files table holds is refused; one it holds is stored under a name the disk can hold. */
    public function test_a_long_name_is_refused_or_stored_under_a_name_the_disk_holds(): void
    {
        $this->assertRefused($this->upload(str_repeat('a', 300).'.png', self::png()), 'File name must be at most 255 characters');

        $name = str_repeat('é', 120).str_repeat('b', 131).'.png';
        $this->assertSame(255, mb_strlen($name));
        $this->upload($name, self::png())->assertCreated()->assertJsonPath('0.name', $name);
        [$stored] = Storage::disk('camis-test-uploads')->allFiles();
        $this->assertLessThanOrEqual(200, strlen($stored));
        $this->assertStringEndsWith('.png', $stored);
    }

    /** A disk that throws on a write it cannot make, as the default public/uploads disk does. */
    private function throwingDisk(): string
    {
        $root = sys_get_temp_dir().'/camis-uploads-'.bin2hex(random_bytes(4));
        config([
            'filesystems.disks.camis-throwing' => ['driver' => 'local', 'root' => $root, 'throw' => true],
            'camis.upload.disk' => 'camis-throwing',
        ]);

        return $root;
    }

    /** The stored names under the disk's root, each checked to be one a file system holds. */
    private function storedNames(string $root): array
    {
        $names = array_values(array_diff(scandir($root) ?: [], ['.', '..']));
        foreach ($names as $name) {
            $this->assertLessThanOrEqual(255, strlen($name), $name);
            $this->assertMatchesRegularExpression('/^[A-Za-z0-9_]+(\.[a-z0-9]{1,16})?$/D', $name);
        }

        return $names;
    }

    /**
     * The stored extension is the type the bytes are, where they show one; else the client's only
     * when it is a short plain one: never one the disk cannot hold or a host could misread.
     */
    public function test_the_stored_extension_is_the_content_s_or_a_short_plain_one(): void
    {
        $root = $this->throwingDisk();
        $long = 'a.'.str_repeat('x', 250);
        $zip = "PK\x05\x06".str_repeat("\0", 18);
        $this->upload($long, "plain words\n")->assertCreated()->assertJsonPath('0.ext', '.txt')->assertJsonPath('0.name', $long);
        $this->upload('a.'.str_repeat('é', 200), $zip)->assertCreated()->assertJsonPath('0.ext', '.zip');
        $this->upload('backup.mp3', $zip)->assertCreated()->assertJsonPath('0.ext', '.zip');
        $this->upload('notes.docx', $zip)->assertCreated()->assertJsonPath('0.ext', '.docx');
        $this->upload('song.mp3', "not audio\n")->assertCreated()->assertJsonPath('0.ext', '.txt');
        // A PDF may be an image's type too, so a PDF name on other content is refused, as an image's is.
        $this->assertRefused($this->upload('report.pdf', $zip), "File extension '.pdf' does not match the file's content");
        // Bytes of no type libmagic knows: random ones are now and then an executable's or a picture's.
        $unknown = str_repeat("\x8f\x02\xd1\x7e", 16);
        $this->upload('model.stl', $unknown."\0\x01\x02")->assertCreated()->assertJsonPath('0.ext', '.stl');
        $this->assertRefused($this->upload('blob.'.str_repeat('y', 40), "\0\x01\x02".$unknown), 'File extension is not allowed');
        $this->assertRefused($this->upload('x.php ', '<?php echo 1;'), "File extension '.php' is not allowed");
        $this->assertRefused($this->upload('x.php.', '<?php echo 1;'), "File extension '.php' is not allowed");
        $names = $this->storedNames($root);
        $this->assertCount(6, $names);
        $this->assertSame(6, File::query()->count());
        // An image is never stored under another name: one named as anything else is refused.
        $this->assertRefused($this->upload('a.'.str_repeat('x', 40), self::png()));
        foreach (File::query()->get() as $file) {
            $this->assertContains($file->hash.$file->ext, $names);
        }
    }

    /** A replaced file keeps its name, so what replaces it must be the kind that name says. */
    public function test_a_file_is_replaced_only_by_content_its_name_names(): void
    {
        $file = StrapiUpload::store(UploadedFile::fake()->createWithContent('photo.png', self::png()), []);
        foreach (['photo.png' => self::jpeg(), 'photo.jpg' => self::jpeg(), 'notes.txt' => "notes\n"] as $name => $content) {
            try {
                StrapiUpload::update($file->refresh(), [], UploadedFile::fake()->createWithContent($name, $content));
                $this->fail("{$name} replaced a file kept as .png");
            } catch (StrapiError $error) {
                $this->assertSame(400, $error->status);
                $this->assertSame("File extension '.png' does not match the file's content", $error->getMessage());
            }
        }
        StrapiUpload::update($file->refresh(), [], UploadedFile::fake()->createWithContent('other.png', self::png()));
        $this->assertSame('.png', $file->refresh()->ext);
    }
}
