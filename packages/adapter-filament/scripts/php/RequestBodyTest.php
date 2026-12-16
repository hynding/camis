<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Http\Middleware\CamisRequestBody;
use Illuminate\Http\UploadedFile;
use Tests\TestCase;

/**
 * Under public/.user.ini PHP leaves a POST body unread, and CamisRequestBody parses it: a field
 * sent more than once (Strapi's clients send several `files` in one upload) becomes a list, as
 * koa-body makes it, where PHP's own parser keeps only the last. `enable_post_data_reading` cannot
 * change at run time, so the parser is called as the middleware calls it. CI copies this into the
 * scaffolded app's tests/Feature.
 */
class RequestBodyTest extends TestCase
{
    /** @return array{0: array, 1: array} */
    private function parse(string $body, string $boundary): array
    {
        $method = new \ReflectionMethod(CamisRequestBody::class, 'multipart');

        return $method->invoke(null, $body, $boundary);
    }

    private function part(string $name, string $value, ?string $filename = null): string
    {
        $disposition = "form-data; name=\"{$name}\"".($filename === null ? '' : "; filename=\"{$filename}\"");

        return "--b\r\nContent-Disposition: {$disposition}\r\n".($filename === null ? '' : "Content-Type: image/png\r\n")."\r\n{$value}\r\n";
    }

    public function test_a_repeated_file_field_keeps_every_file_in_order(): void
    {
        [$fields, $files] = $this->parse($this->part('files', 'aaa', 'a.png').$this->part('files', 'bb', 'b.png').$this->part('files', 'c', 'c.png')."--b--\r\n", 'b');

        $this->assertSame([], $fields);
        $this->assertCount(3, $files['files']);
        $this->assertContainsOnlyInstancesOf(UploadedFile::class, $files['files']);
        $this->assertSame(['a.png', 'b.png', 'c.png'], array_map(fn (UploadedFile $f) => $f->getClientOriginalName(), $files['files']));
        $this->assertSame('bb', file_get_contents($files['files'][1]->getRealPath()));
        $this->assertTrue($files['files'][0]->isValid());
    }

    public function test_a_single_file_stays_a_file_and_fields_nest_as_php_nests_them(): void
    {
        [$fields, $files] = $this->parse(
            $this->part('files', 'aaa', 'a.png').$this->part('fileInfo', '{"name":"A"}').$this->part('ref[]', 'x').$this->part('ref[]', 'y').$this->part('meta[a][b]', 'z')."--b--\r\n",
            'b',
        );

        $this->assertInstanceOf(UploadedFile::class, $files['files']);
        $this->assertSame(['fileInfo' => '{"name":"A"}', 'ref' => ['x', 'y'], 'meta' => ['a' => ['b' => 'z']]], $fields);
    }

    public function test_a_body_php_already_read_is_left_alone(): void
    {
        $response = $this->post('/up', ['a' => 'b']);

        $this->assertNotSame(500, $response->status());
    }
}
