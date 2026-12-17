<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Http\UploadedFile;
use Symfony\Component\Mime\MimeTypes;

final class StrapiMimeTypes
{
    /** What content sniffing names that a file signature does not settle. */
    private const UNDETECTED = ['application/octet-stream', 'application/json', 'application/x-empty', 'inode/x-empty'];

    /**
     * Extensions a host hands to a handler (PHP, CGI, server-side includes, a page run as PHP).
     * Uploads are kept in public/uploads under their own name, where Strapi's Node server would
     * only serve such a file but PHP-FPM, Apache or "php artisan serve" would execute it, so they
     * are refused whatever the type lists say, in any part of the name: Apache's handlers run
     * x.php.png as PHP.
     */
    private const EXECUTABLE = '/^(php\d*|phtml|pht|phar|phps|pgif|shtml|inc|cgi|pl|py|sh|asp|aspx|jsp)$/';

    /** Files a host reads its settings from, besides every name beginning with a dot (.htaccess, .user.ini). */
    private const HOST_SETTINGS = ['web.config'];

    /**
     * Types a browser runs script in, served from the app's own origin: refused while
     * CAMIS_UPLOAD_ALLOWED_TYPES is unset (Strapi lets every type through then). A deployment
     * that lists types decides for itself.
     */
    public const BROWSER_RUN = [
        'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/xml', 'text/xml', 'application/xslt+xml',
        'text/javascript', 'application/javascript', 'application/x-javascript', 'application/ecmascript', 'text/ecmascript',
    ];

    /** A name the files table holds: Strapi's column is a varchar(255). */
    private const LONGEST_NAME = 255;

    /** Why the upload security refuses the upload, as Strapi words it, or null to let it through. */
    public static function rejection(UploadedFile $upload): ?string
    {
        $name = $upload->getClientOriginalName();
        $refused = self::nameRefusal($name)
            ?? self::contentRefusal(strtolower(pathinfo($name, PATHINFO_EXTENSION)), self::sniff($upload));
        if ($refused !== null) {
            return $refused;
        }
        $allowed = config('camis.upload.allowed_types');
        if ($allowed === null) {
            $browserRun = self::browserRun($upload);
            if ($browserRun !== null) {
                return self::notAllowed($browserRun);
            }
        }

        return self::listsRejection($upload, $allowed, config('camis.upload.denied_types') ?? []);
    }

    /**
     * Why no file may be stored under $path (a name, or folders and a name): too long for the files
     * table, a name beginning with a dot or a host's settings in any folder, or an extension a host
     * runs in any part of any name. Null when one may.
     */
    public static function nameRefusal(string $path): ?string
    {
        if (mb_strlen($path) > self::LONGEST_NAME) {
            return 'File name must be at most '.self::LONGEST_NAME.' characters';
        }
        foreach (explode('/', strtolower($path)) as $name) {
            if (str_starts_with($name, '.') || in_array($name, self::HOST_SETTINGS, true)) {
                return "File name '{$name}' is not allowed";
            }
            foreach (array_slice(explode('.', $name), 1) as $extension) {
                if (preg_match(self::EXECUTABLE, $extension) === 1) {
                    return "File extension '.{$extension}' is not allowed";
                }
            }
        }

        return null;
    }

    /**
     * Why a file named with $extension (lower case, no dot) may not hold content of $type, which a
     * server would send by its name: an image named as anything but its own type (or as nothing),
     * or a name of an image type the content is not. Null otherwise, and when the type is unknown:
     * any other file is left to the type lists.
     */
    public static function contentRefusal(string $extension, ?string $type): ?string
    {
        if ($type === null || $type === '') {
            return null;
        }
        $types = MimeTypes::getDefault();
        $named = $extension === '' ? [] : $types->getMimeTypes($extension);
        $isImage = static fn (string $candidate): bool => str_starts_with($candidate, 'image/');
        $imageMisnamed = $isImage($type) && ! in_array($extension, $types->getExtensions($type), true);
        $notTheImageNamed = array_filter($named, $isImage) !== [] && ! in_array($type, $named, true);
        if (! $imageMisnamed && ! $notTheImageNamed) {
            return null;
        }

        return $extension === '' ? 'A file without an extension is not allowed' : "File extension '.{$extension}' does not match the file's content";
    }

    /** The type a browser runs that the upload says, is named as, or holds; null for none. */
    private static function browserRun(UploadedFile $upload): ?string
    {
        $declared = (string) $upload->getClientMimeType();
        $extension = strtolower(pathinfo($upload->getClientOriginalName(), PATHINFO_EXTENSION));
        $fromExtension = $extension === '' ? null : (MimeTypes::getDefault()->getMimeTypes($extension)[0] ?? null);
        foreach ([$declared, $fromExtension, self::sniff($upload)] as $type) {
            if ($type !== null && self::matches($type, self::BROWSER_RUN)) {
                return strtolower($type);
            }
        }

        return null;
    }

    /**
     * What the file's bytes are, by libmagic, text included; null when they cannot be read. Read
     * from the bytes alone, never from a name or a type the client gave.
     */
    public static function sniff(UploadedFile $upload): ?string
    {
        $path = $upload->getRealPath();
        $type = $path === false ? false : (new \finfo(FILEINFO_MIME_TYPE))->file($path);

        return $type === false || $type === '' ? null : strtolower($type);
    }

    /**
     * Strapi's upload security: the allow and deny lists, in the upload plugin's order.
     *
     * @param  list<string>|null  $allowed
     * @param  list<string>  $denied
     */
    private static function listsRejection(UploadedFile $upload, ?array $allowed, array $denied): ?string
    {
        if ($allowed === null && $denied === []) {
            return null;
        }
        $declared = (string) $upload->getClientMimeType();
        $generic = $declared === '' || $declared === 'application/octet-stream';
        $extension = strtolower(pathinfo($upload->getClientOriginalName(), PATHINFO_EXTENSION));
        $fromExtension = $extension === '' ? null : (MimeTypes::getDefault()->getMimeTypes($extension)[0] ?? null);

        if (! $generic && self::matches($declared, $denied)) {
            return self::notAllowed($declared);
        }
        if ($fromExtension !== null && self::matches($fromExtension, $denied)) {
            return self::notAllowed($fromExtension);
        }
        $detected = self::detect($upload);
        $declaredMatchesExtension = ! $generic && $fromExtension !== null
            && (self::matches($declared, [$fromExtension]) || self::matches($fromExtension, [$declared]));
        if ($declaredMatchesExtension && $detected !== null && self::matches($detected, [$declared])) {
            return self::listed($declared, $allowed, $denied);
        }
        if ($detected !== null && self::matches($detected, $denied)) {
            return self::notAllowed($detected);
        }
        // Signatures name an Office file application/zip and an SVG application/xml: the extension decides.
        $extensionVouches = $fromExtension !== null && $allowed !== null && self::matches($fromExtension, $allowed)
            && (($detected === 'application/zip' && $fromExtension !== 'application/zip')
                || ($detected === 'application/xml' && $fromExtension === 'image/svg+xml'));
        if ($detected !== null && $allowed !== null && $allowed !== [] && ! self::matches($detected, $allowed) && ! $extensionVouches) {
            return 'MIME type is not allowed';
        }
        if ($detected !== null && ($fromExtension === null || $generic || self::matches($detected, [$fromExtension]))) {
            if ($detected === 'application/zip' && $fromExtension !== null && $fromExtension !== 'application/zip' && self::listed($fromExtension, $allowed, $denied) === null) {
                return null;
            }

            return self::listed($detected, $allowed, $denied);
        }
        if ($fromExtension !== null) {
            return self::listed($fromExtension, $allowed, $denied);
        }
        if ($declared !== '') {
            return self::listed($declared, $allowed, $denied);
        }

        return 'Cannot verify file type for security reasons';
    }

    /** The type the file's content shows, or null when its signature names none (any text). */
    private static function detect(UploadedFile $upload): ?string
    {
        $sniffed = $upload->getRealPath() === false ? null : $upload->getMimeType();
        if ($sniffed === null || $sniffed === '' || str_starts_with($sniffed, 'text/') || in_array($sniffed, self::UNDETECTED, true)) {
            return null;
        }

        return $sniffed;
    }

    /**
     * @param  list<string>|null  $allowed
     * @param  list<string>  $denied
     */
    private static function listed(string $type, ?array $allowed, array $denied): ?string
    {
        if (self::matches($type, $denied)) {
            return self::notAllowed($type);
        }
        if ($allowed === null) {
            return null;
        }
        if ($allowed === []) {
            return 'MIME type is not allowed';
        }

        return self::matches($type, $allowed) ? null : self::notAllowed($type);
    }

    /** @param  list<string>  $patterns  types, or patterns in which * stands for anything */
    private static function matches(string $type, array $patterns): bool
    {
        $type = strtolower($type);
        foreach ($patterns as $pattern) {
            $pattern = strtolower($pattern);
            if (str_contains($pattern, '*')
                ? preg_match('/^'.str_replace('\\*', '.*', preg_quote($pattern, '/')).'$/', $type) === 1
                : $pattern === $type) {
                return true;
            }
        }

        return false;
    }

    private static function notAllowed(string $type): string
    {
        return "File type '{$type}' is not allowed";
    }
}
