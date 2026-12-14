<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Symfony\Component\HttpFoundation\Response;

/**
 * Reads a POST body that PHP left unread. PHP's own multipart parser keeps only the last of a
 * repeated field, so an upload sending several files under `files` (as Strapi's clients do, and
 * koa-body keeps them all) would arrive as one. public/.user.ini turns that parser off
 * (`enable_post_data_reading = Off`, which PHP-FPM and CGI read); this middleware, first on every
 * request, then parses form and multipart bodies itself, repeated fields as lists. Where PHP parsed
 * the body (the setting on, or a server that ignores .user.ini) it does nothing.
 */
final class CamisRequestBody
{
    public function handle(Request $request, Closure $next): Response
    {
        if ($request->getMethod() === 'POST' && ! filter_var(ini_get('enable_post_data_reading'), FILTER_VALIDATE_BOOLEAN)
            && $request->request->count() === 0 && $request->files->count() === 0) {
            $type = strtolower((string) $request->headers->get('Content-Type'));
            if (str_starts_with($type, 'application/x-www-form-urlencoded')) {
                parse_str($request->getContent(), $fields);
                $request->request->replace($fields);
            } elseif (str_starts_with($type, 'multipart/form-data')
                && preg_match('/boundary="?([^";]+)"?/i', (string) $request->headers->get('Content-Type'), $m) === 1) {
                [$fields, $files] = self::multipart($request->getContent(), $m[1]);
                $request->request->replace($fields);
                $request->files->replace($files);
            }
        }

        return $next($request);
    }

    /**
     * A multipart body's fields and files. A name sent more than once becomes a list, as does one
     * ending in `[]`; other bracketed names nest as PHP's own parser nests them.
     *
     * @return array{0: array<string, mixed>, 1: array<string, mixed>}
     */
    private static function multipart(string $body, string $boundary): array
    {
        $fields = [];
        $files = [];
        $seenFields = [];
        $seenFiles = [];
        foreach (array_slice(explode("--{$boundary}", $body), 1) as $part) {
            if (str_starts_with($part, '--')) {
                break;
            }
            $split = strpos($part, "\r\n\r\n");
            if ($split === false) {
                continue;
            }
            $headers = substr($part, 0, $split);
            $value = substr($part, $split + 4);
            if (str_ends_with($value, "\r\n")) {
                $value = substr($value, 0, -2);
            }
            if (preg_match('/content-disposition:[^\r\n]*\bname="([^"]*)"/i', $headers, $name) !== 1) {
                continue;
            }
            $filename = preg_match('/content-disposition:[^\r\n]*\bfilename="([^"]*)"/i', $headers, $f) === 1 ? $f[1] : null;
            if ($filename !== null) {
                if ($filename === '') {
                    continue;
                }
                $mime = preg_match('/content-type:\s*([^\r\n;]+)/i', $headers, $t) === 1 ? trim($t[1]) : 'application/octet-stream';
                $path = tempnam(sys_get_temp_dir(), 'camis-upload-');
                file_put_contents($path, $value);
                register_shutdown_function(static fn () => is_file($path) && @unlink($path));
                self::put($files, $name[1], new UploadedFile($path, $filename, $mime, UPLOAD_ERR_OK, true), $seenFiles);
            } else {
                self::put($fields, $name[1], $value, $seenFields);
            }
        }

        return [$fields, $files];
    }

    /**
     * Puts a value under a field name: `a[b][]` nests, and a plain name already given becomes a
     * list of every value given for it (koa-body's repeated fields).
     *
     * @param  array<string, true>  $seen  plain names given before, by reference
     */
    private static function put(array &$into, string $name, mixed $value, array &$seen): void
    {
        $bracket = strpos($name, '[');
        if ($bracket === false || $bracket === 0) {
            if (! array_key_exists($name, $into)) {
                $into[$name] = $value;
            } elseif (isset($seen[$name]) && is_array($into[$name]) && array_is_list($into[$name])) {
                $into[$name][] = $value;
            } else {
                $into[$name] = [$into[$name], $value];
                $seen[$name] = true;
            }

            return;
        }
        $keys = [substr($name, 0, $bracket)];
        preg_match_all('/\[([^\]]*)\]/', substr($name, $bracket), $parts);
        $keys = [...$keys, ...$parts[1]];
        $at = &$into;
        foreach ($keys as $i => $key) {
            $last = $i === count($keys) - 1;
            if ($key === '') {
                if ($last) {
                    $at[] = $value;

                    return;
                }
                $at[] = [];
                $key = array_key_last($at);
            } elseif ($last) {
                $at[$key] = $value;

                return;
            }
            if (! isset($at[$key]) || ! is_array($at[$key])) {
                $at[$key] = [];
            }
            $at = &$at[$key];
        }
    }
}
