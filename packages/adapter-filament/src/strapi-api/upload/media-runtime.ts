import { PHP_MARKER } from "../../hooks/names";
import { runtimePhp } from "../../runtime-php";

const header = (namespace: string): string =>
  `<?php\n${PHP_MARKER}\n\ndeclare(strict_types=1);\n\nnamespace ${namespace};\n`;

/** Strapi's own uid for a file, which its relation errors and `ref` name. */
export const FILE_UID = "plugin::upload.file";

export const FILES_MIGRATION_PATH = "database/migrations/0001_01_02_000000_create_files_table.php";

/**
 * Strapi 5's upload plugin on a Laravel filesystem disk: a file keeps Strapi's `files` row shape
 * (hash, ext, mime, size in kB, url, responsive formats), and images larger than a breakpoint get
 * Strapi's formats — thumbnail (245×156), large (1000), medium (750), small (500), each fit inside
 * its box — resized with GD, so nothing beyond PHP's bundled extension is needed on a shared host.
 * The Media Library settings (Strapi's upload settings, kept in the store) turn the three
 * responsive formats off, and re-encode an image smaller (size optimization) or upright by its EXIF
 * orientation (auto orientation), keeping the original when that comes out larger, as Strapi does.
 * The default disk is public/uploads, served by the web server at /uploads as Strapi's local
 * provider serves it; CAMIS_UPLOAD_DISK names any Laravel disk instead (S3, Cloudinary through
 * their filesystem drivers). The canonical check is `media-vectors.json`, recorded from strapi-php.
 */
export const emitStrapiUpload = (model = "File"): string =>
  header("App\\Support") +
  String.raw`
use ${`App\\Models\\${model}`};
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Throwable;

final class StrapiUpload
{
    /** Strapi's responsive breakpoints, in the order its formats list them. */
    private const BREAKPOINTS = ['large' => 1000, 'medium' => 750, 'small' => 500];

    private const THUMBNAIL = [245, 156];

    /** The images GD can resize; any other file keeps no formats. */
    private const RESIZABLE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

    /** The images Strapi optimizes (GIF is not one). */
    private const OPTIMIZABLE = ['image/jpeg', 'image/png', 'image/webp'];

    /** The longest slug a stored name begins with. */
    private const SLUG_LENGTH = 180;

    /** Where the store keeps the Media Library settings. */
    public const SETTINGS_KEY = 'upload.settings';

    /** A new Strapi project's upload settings. */
    public const DEFAULT_SETTINGS = ['sizeOptimization' => true, 'responsiveDimensions' => true, 'autoOrientation' => false, 'aiMetadata' => true];

    /** @return array{sizeOptimization: bool, responsiveDimensions: bool, autoOrientation: bool, aiMetadata: bool} */
    public static function settings(): array
    {
        return StrapiSettings::get(self::SETTINGS_KEY, self::DEFAULT_SETTINGS);
    }

    /**
     * Stores an uploaded file with its info (name, alternativeText, caption, and the folder it goes
     * in, by id) and formats.
     */
    public static function store(UploadedFile $upload, array $info): ${model}
    {
        $file = new ${model}();
        $file->name = $upload->getClientOriginalName();
        // Before put(): a format's name is the file's, as the info names it.
        self::describe($file, $info);
        $file->folder_id = filled($info['folder'] ?? null) ? (int) $info['folder'] : null;
        self::put($file, $upload);
        $file->published_at = now();
        $file->save();

        return $file;
    }

    /** A file the admin received in a temporary path, stored as an upload would be. */
    public static function storePath(string $path, string $originalName, array $info): ${model}
    {
        return self::store(new UploadedFile($path, $originalName, null, null, true), $info);
    }

    /** The MIME type a file is stored with: its content's, else the one the client gave. */
    public static function mime(UploadedFile $upload): string
    {
        return $upload->getMimeType() ?: ($upload->getClientMimeType() ?: 'application/octet-stream');
    }

    /**
     * Edits a file's info and, when given a new upload, replaces what it stores. As Strapi's
     * replace, the file keeps its hash and extension, so its url (and every link to it) stays; it
     * takes the new file's name unless the info names it.
     */
    public static function update(${model} $file, array $info, ?UploadedFile $upload): ${model}
    {
        if ($upload !== null) {
            $file->name = $upload->getClientOriginalName();
        }
        self::describe($file, $info);
        if ($upload !== null) {
            self::forget($file);
            self::put($file, $upload, ['hash' => (string) $file->hash, 'ext' => (string) $file->ext]);
        }
        $file->save();

        return $file;
    }

    /** Removes what a file stores: the original and each format. Its row is the caller's. */
    public static function forget(${model} $file): void
    {
        $disk = self::disk();
        $disk->delete(array_map(
            fn (array $stored): string => $stored['hash'].$stored['ext'],
            [['hash' => $file->hash, 'ext' => $file->ext], ...array_values($file->formats ?? [])],
        ));
    }

    /** Links a file to an entry's media field: one replaces a single file, a list appends. */
    public static function attach(Model $entry, array $relation, ${model} $file): void
    {
        $media = $entry->{$relation['relation']}();
        if ($relation['kind'] === 'mediaOne') {
            $media->sync([$file->getKey() => ['order' => 1]]);

            return;
        }
        $last = $media->newPivotQuery()->max('order');
        $media->attach($file->getKey(), ['order' => ((int) $last) + 1]);
    }

    /** A file as the upload API answers with it. */
    public static function wire(${model} $file): array
    {
        return [...${`\\App\\Http\\Serializers\\${model}`}Serializer::toWire($file), 'isUrlSigned' => false];
    }

    public static function disk(): Filesystem
    {
        $name = config('camis.upload.disk');
        if ($name !== null && $name !== '') {
            $fallback = config("camis.upload.disks.{$name}");

            return config("filesystems.disks.{$name}") === null && is_array($fallback) ? Storage::build($fallback) : Storage::disk($name);
        }

        return Storage::build(['driver' => 'local', 'root' => public_path('uploads'), 'url' => '/uploads', 'visibility' => 'public', 'throw' => true]);
    }

    /** @param array{hash: string, ext: string}|null $kept the stored name a replaced file keeps */
    private static function put(${model} $file, UploadedFile $upload, ?array $kept = null): void
    {
        if (! $upload->isValid()) {
            throw StrapiError::validation($upload->getErrorMessage());
        }
        $refused = StrapiMimeTypes::rejection($upload);
        if ($refused !== null) {
            throw StrapiError::validation($refused);
        }
        $limit = (int) config('camis.upload.size_limit', 209715200);
        if ($upload->getSize() > $limit) {
            $megabytes = round($limit / 1000000, 2);
            throw new StrapiError(413, 'PayloadTooLargeError', "{$upload->getClientOriginalName()} exceeds size limit of {$megabytes}MB.");
        }
        // As Strapi's formatFileInfo, the hash is the file's name (which fileInfo may have set)
        // without the upload's extension; the extension stored is one the content can be, since
        // the web server sends the file by it (StrapiMimeTypes::storedExtension).
        $original = $upload->getClientOriginalName();
        $given = pathinfo($original, PATHINFO_EXTENSION) === '' ? '' : '.'.strtolower(pathinfo($original, PATHINFO_EXTENSION));
        $name = (string) ($file->name ?? $original);
        $hash = self::hash($given !== '' && str_ends_with(strtolower($name), $given) ? substr($name, 0, -strlen($given)) : $name);
        $sniffed = StrapiMimeTypes::sniff($upload);
        $stored = StrapiMimeTypes::storedExtension(ltrim($given, '.'), $sniffed);
        if ($stored === null) {
            throw StrapiError::validation('File extension is not allowed');
        }
        $ext = $stored === '' ? '' : '.'.$stored;
        if ($kept !== null) {
            ['hash' => $hash, 'ext' => $ext] = $kept;
        }
        $mime = self::mime($upload);
        // A replaced file keeps its name, which the web server sends it by: it must still name the content.
        $misnamed = $kept === null ? null : (StrapiMimeTypes::contentRefusal(ltrim($ext, '.'), $sniffed)
            ?? (StrapiMimeTypes::storedExtension(ltrim($ext, '.'), $sniffed) === ltrim($ext, '.') ? null : "File extension '{$ext}' does not match the file's content"));
        if ($misnamed !== null) {
            throw StrapiError::validation($misnamed);
        }
        $disk = self::disk();
        $settings = self::settings();
        // Only an image is read whole: a large video or archive is streamed to the disk.
        $bytes = str_starts_with($mime, 'image/') && $upload->getRealPath() !== false ? file_get_contents($upload->getRealPath()) : false;
        $optimized = is_string($bytes) ? self::optimize($bytes, $mime, $settings) : null;
        if ($optimized === null) {
            $disk->putFileAs('', $upload, $hash.$ext);
        } else {
            $disk->put($hash.$ext, $optimized);
            $bytes = $optimized;
        }
        [$width, $height] = is_string($bytes) ? self::dimensions($bytes) : [null, null];
        $file->forceFill([
            'hash' => $hash,
            'ext' => $ext,
            'mime' => $mime,
            'size' => self::kilobytes($optimized === null ? (int) $upload->getSize() : strlen($optimized)),
            'url' => $disk->url($hash.$ext),
            'provider' => (string) (config('camis.upload.provider') ?? (config('camis.upload.disk') ?? 'local')),
            'width' => $width,
            'height' => $height,
            'formats' => $width === null || ! is_string($bytes) ? null : self::formats($bytes, $mime, $width, $height, $hash, $ext, (string) $file->name, $disk, $settings['responsiveDimensions']),
        ]);
    }

    /**
     * The image re-encoded as the settings ask (smaller, upright), or null to keep the upload as it
     * came: nothing asked, GD cannot read it, or the result is larger.
     *
     * @param array{sizeOptimization: bool, autoOrientation: bool} $settings
     */
    private static function optimize(string $bytes, string $mime, array $settings): ?string
    {
        if ((! $settings['sizeOptimization'] && ! $settings['autoOrientation']) || ! in_array($mime, self::OPTIMIZABLE, true) || ! function_exists('imagecreatefromstring')) {
            return null;
        }
        try {
            $image = @imagecreatefromstring($bytes);
            if ($image === false) {
                return null;
            }
            if ($settings['autoOrientation'] && $mime === 'image/jpeg') {
                $image = self::orient($image, $bytes);
            }
            $quality = $settings['sizeOptimization'] ? 80 : 100;
            ob_start();
            match ($mime) {
                'image/jpeg' => imagejpeg($image, null, $quality),
                'image/png' => imagesavealpha($image, true) && imagepng($image, null, 9),
                default => imagesavealpha($image, true) && imagewebp($image, null, $quality),
            };
            $optimized = (string) ob_get_clean();
        } catch (Throwable) {
            return null;
        }

        return $optimized === '' || strlen($optimized) > strlen($bytes) ? null : $optimized;
    }

    /** A JPEG turned upright by its EXIF orientation, where PHP has the exif extension. */
    private static function orient(\GdImage $image, string $bytes): \GdImage
    {
        $exif = function_exists('exif_read_data') ? @exif_read_data('data://image/jpeg;base64,'.base64_encode($bytes)) : false;
        $orientation = is_array($exif) ? (int) ($exif['Orientation'] ?? 1) : 1;
        // imagerotate turns counter-clockwise.
        $angle = match ($orientation) {
            3, 4 => 180,
            5, 6 => 270,
            7, 8 => 90,
            default => 0,
        };
        if ($angle !== 0) {
            $rotated = imagerotate($image, $angle, 0);
            $image = $rotated === false ? $image : $rotated;
        }
        if (in_array($orientation, [2, 4, 5, 7], true)) {
            imageflip($image, IMG_FLIP_HORIZONTAL);
        }

        return $image;
    }

    /** name, alternativeText and caption, each kept when the info leaves it out. */
    private static function describe(${model} $file, array $info): void
    {
        foreach (['name' => 'name', 'alternativeText' => 'alternative_text', 'caption' => 'caption'] as $key => $column) {
            if (isset($info[$key]) && is_string($info[$key])) {
                $file->setAttribute($column, $info[$key]);
            }
        }
    }

    /**
     * Strapi's file hash: the name slugged with underscores, then ten random hex digits. The slug
     * keeps at most SLUG_LENGTH characters, so a format's name (large_<hash><ext>) stays well
     * inside the 255 bytes a filesystem holds in a name, however long the name the file was sent with.
     */
    private static function hash(string $name): string
    {
        $slug = preg_replace('/([a-z\d])([A-Z])/', '$1_$2', Str::ascii($name)) ?? '';
        $slug = trim(substr(trim(preg_replace('/[^A-Za-z0-9]+/', '_', $slug) ?? '', '_'), 0, self::SLUG_LENGTH), '_');

        return ($slug === '' ? 'file' : $slug).'_'.bin2hex(random_bytes(5));
    }

    private static function kilobytes(int $bytes): float
    {
        return round($bytes / 1000, 2);
    }

    /** @return array{0: ?int, 1: ?int} */
    private static function dimensions(string $bytes): array
    {
        $size = @getimagesizefromstring($bytes);

        return $size === false ? [null, null] : [(int) $size[0], (int) $size[1]];
    }

    /** @return array<string, array>|null */
    private static function formats(string $bytes, string $mime, int $width, int $height, string $hash, string $ext, string $name, Filesystem $disk, bool $responsive): ?array
    {
        if (! in_array($mime, self::RESIZABLE, true) || ! function_exists('imagecreatefromstring')) {
            return null;
        }
        try {
            $source = imagecreatefromstring($bytes);
            if ($source === false) {
                return null;
            }
            $formats = [];
            [$thumbWidth, $thumbHeight] = self::THUMBNAIL;
            if ($width > $thumbWidth || $height > $thumbHeight) {
                $formats['thumbnail'] = self::format('thumbnail', $source, $thumbWidth, $thumbHeight, $mime, $hash, $ext, $name, $disk);
            }
            foreach ($responsive ? self::BREAKPOINTS : [] as $key => $breakpoint) {
                if ($width > $breakpoint || $height > $breakpoint) {
                    $formats[$key] = self::format($key, $source, $breakpoint, $breakpoint, $mime, $hash, $ext, $name, $disk);
                }
            }
        } catch (Throwable) {
            // An image GD cannot decode, or one too large for the memory limit, keeps no formats.
            return null;
        }

        return $formats === [] ? null : $formats;
    }

    private static function format(string $key, \GdImage $source, int $boxWidth, int $boxHeight, string $mime, string $hash, string $ext, string $name, Filesystem $disk): array
    {
        $sourceWidth = imagesx($source);
        $sourceHeight = imagesy($source);
        $scale = min($boxWidth / $sourceWidth, $boxHeight / $sourceHeight);
        $width = max(1, (int) round($sourceWidth * $scale));
        $height = max(1, (int) round($sourceHeight * $scale));
        $resized = imagecreatetruecolor($width, $height);
        if ($mime !== 'image/jpeg') {
            imagealphablending($resized, false);
            imagesavealpha($resized, true);
            imagefill($resized, 0, 0, (int) imagecolorallocatealpha($resized, 0, 0, 0, 127));
        }
        imagecopyresampled($resized, $source, 0, 0, 0, 0, $width, $height, $sourceWidth, $sourceHeight);
        ob_start();
        match ($mime) {
            'image/jpeg' => imagejpeg($resized, null, 80),
            'image/png' => imagepng($resized, null, 9),
            'image/webp' => imagewebp($resized, null, 80),
            default => imagegif($resized),
        };
        $bytes = (string) ob_get_clean();
        $disk->put("{$key}_{$hash}{$ext}", $bytes);

        return [
            'name' => "{$key}_{$name}",
            'hash' => "{$key}_{$hash}",
            'ext' => $ext,
            'mime' => $mime,
            'path' => null,
            'width' => $width,
            'height' => $height,
            'size' => self::kilobytes(strlen($bytes)),
            'sizeInBytes' => strlen($bytes),
            'url' => $disk->url("{$key}_{$hash}{$ext}"),
        ];
    }
}
`;

/** The model half of a type with media fields, or with component items that link files: its links go when it does. */
export const emitHasMedia = (): string =>
  runtimePhp(new URL("./php/app/Models/Concerns/HasMedia.php", import.meta.url));

/** One media field of an entry: the files the link table holds for it, in their order. */
export const mediaRelationMethod = (field: string, method: string, model = "File"): string =>
  `    public function ${method}(): \\Illuminate\\Database\\Eloquent\\Relations\\MorphToMany
    {
        return $this->morphToMany(\\App\\Models\\${model}::class, 'related', 'files_related_mph', 'related_id', 'file_id')
            ->withPivotValue('field', '${field}')
            ->withPivot('order');
    }`;

/** Strapi's files table, and its link table from files to the entries that use them. */
export const emitFilesMigration = (): string => `<?php

declare(strict_types=1);

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('files', function (Blueprint $table): void {
            $table->id();
            $table->string('document_id', 24)->unique();
            $table->string('name');
            $table->string('alternative_text')->nullable();
            $table->text('caption')->nullable();
            // jsonb on PostgreSQL, as Strapi keeps them: the admin's picker selects distinct files,
            // which PostgreSQL cannot do by a json column.
            $table->jsonb('focal_point')->nullable();
            $table->integer('width')->nullable();
            $table->integer('height')->nullable();
            $table->jsonb('formats')->nullable();
            $table->string('hash')->index();
            $table->string('ext')->nullable();
            $table->string('mime')->index();
            $table->decimal('size', 10, 2);
            $table->text('url');
            $table->text('preview_url')->nullable();
            $table->string('provider');
            $table->jsonb('provider_metadata')->nullable();
            $table->string('folder_path')->default('/')->index();
            // Strapi's createdBy and updatedBy: the admin accounts that uploaded and last changed it.
            $table->foreignId('created_by_id')->nullable()->constrained('admin_users')->nullOnDelete();
            $table->foreignId('updated_by_id')->nullable()->constrained('admin_users')->nullOnDelete();
            $table->timestamps(3);
            $table->timestamp('published_at', 3)->nullable();
        });
        Schema::create('files_related_mph', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('file_id')->constrained('files')->cascadeOnDelete();
            $table->unsignedBigInteger('related_id');
            $table->string('related_type');
            $table->string('field');
            $table->double('order')->default(0);
            $table->index(['related_type', 'related_id', 'field']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('files_related_mph');
        Schema::dropIfExists('files');
    }
};
`;

/** The file model: Strapi's columns, its formats as an array, and its stored files removed with it. */
export const emitFileModel = (model: string, members: string[]): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Models;

use App\\Models\\Concerns\\EmitsStrapiEvents;
use App\\Models\\Concerns\\HasCreatorFields;
use App\\Models\\Concerns\\HasDocumentId;
use App\\Models\\Concerns\\HasMillisecondTimestamps;
use App\\Support\\StrapiFolders;
use App\\Support\\StrapiUpload;${members.length > 0 ? "\nuse Illuminate\\Database\\Eloquent\\Builder;" : ""}
use Illuminate\\Database\\Eloquent\\Model;
use Illuminate\\Database\\Eloquent\\Relations\\BelongsTo;

class ${model} extends Model
{
    use EmitsStrapiEvents;
    use HasCreatorFields;
    use HasDocumentId;
    use HasMillisecondTimestamps;

    protected $table = 'files';

    protected $fillable = [
        'name',
        'alternative_text',
        'caption',
        'folder_id',
    ];

    protected function casts(): array
    {
        return [
            'focal_point' => 'array',
            'formats' => 'array',
            'provider_metadata' => 'array',
            'width' => 'integer',
            'height' => 'integer',
            'size' => 'float',
            'folder_id' => 'integer',
            'published_at' => 'datetime',
        ];
    }

    protected static function booted(): void
    {
        // Strapi keeps a file's folder path beside its folder, and selects by it.
        static::saving(function (${model} $file): void {
            if ($file->isDirty('folder_id') || $file->folder_path === null) {
                $file->folder_path = StrapiFolders::pathOf($file->folder_id);
            }
        });
        static::deleting(fn (${model} $file) => StrapiUpload::forget($file));
    }

    public function folder(): BelongsTo
    {
        return $this->belongsTo(UploadFolder::class, 'folder_id');
    }
${members.map((m) => `\n${m}\n`).join("")}}
`;

const FILE_FIELDS: { key: string; column: string; type: string }[] = [
  { key: "id", column: "id", type: "integer" },
  { key: "documentId", column: "document_id", type: "string" },
  { key: "name", column: "name", type: "string" },
  { key: "alternativeText", column: "alternative_text", type: "string" },
  { key: "caption", column: "caption", type: "text" },
  { key: "focalPoint", column: "focal_point", type: "json" },
  { key: "width", column: "width", type: "integer" },
  { key: "height", column: "height", type: "integer" },
  { key: "formats", column: "formats", type: "json" },
  { key: "hash", column: "hash", type: "string" },
  { key: "ext", column: "ext", type: "string" },
  { key: "mime", column: "mime", type: "string" },
  { key: "size", column: "size", type: "decimal" },
  { key: "url", column: "url", type: "text" },
  { key: "previewUrl", column: "preview_url", type: "text" },
  { key: "provider", column: "provider", type: "string" },
  { key: "provider_metadata", column: "provider_metadata", type: "json" },
  { key: "createdAt", column: "created_at", type: "dateTime" },
  { key: "updatedAt", column: "updated_at", type: "dateTime" },
  { key: "publishedAt", column: "published_at", type: "dateTime" },
];

const ZULU_MS = "?->toIso8601ZuluString('millisecond')";
const fileWire = (column: string, type: string): string => {
  const col = `$m->${column}`;
  if (type === "dateTime") return `${col}${ZULU_MS}`;
  return col;
};

/**
 * A file on the wire, nulls included, as Strapi sends it; FIELDS lets the upload API and populate
 * filter, sort and select by its keys. A file links nothing, so it has no relations of its own.
 */
export const emitFileSerializer = (model: string): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Serializers;

use App\\Models\\${model};

final class ${model}Serializer
{
    /** Wire path → column, for StrapiQuery's filters, sort and fields. */
    public const FIELDS = [
${FILE_FIELDS.map((f) => `        '${f.key}' => ['column' => '${f.column}', 'type' => '${f.type}'],`).join("\n")}
    ];

    public const COMPONENTS = [];

    public const DRAFT_PUBLISH = false;

    public const LOCALIZED = false;

    public static function toWire(${model} $m): array
    {
        return [
${FILE_FIELDS.map((f) => `            '${f.key}' => ${fileWire(f.column, f.type)},`).join("\n")}
        ];
    }
}
`;

export interface UploadTarget {
  uid: string;
  model: string;
}

/**
 * Strapi's upload Content API. POST /upload stores the `files` it receives, each with the
 * `fileInfo` at its position, and links them to an entry's media field when `ref`, `refId` and
 * `field` name one; with `?id=` it edits that file instead. GET lists or shows files, DELETE
 * removes one with what it stores. Every route is behind the grants on the media library, and a
 * linked entry behind its own update grant.
 */
export const emitUploadController = (
  model: string,
  targets: UploadTarget[],
  secured: boolean,
): string => {
  const S = `${model}Serializer`;
  const auth = (statement: string): string => (secured ? `        ${statement}\n` : "");
  const files = secured ? `${model}::query()->forUser($request->user())` : `${model}::query()`;
  const visible = (v: string): string => (secured ? ` || ! Gate::allows('view', ${v})` : "");
  const listed = secured ? `->filter(fn (${model} $file) => Gate::allows('view', $file))` : "";
  const target = targets
    .map(
      (t) =>
        `        '${t.uid}' => [\\App\\Models\\${t.model}::class, \\App\\Http\\Serializers\\${t.model}Serializer::class],`,
    )
    .join("\n");
  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Http\\Controllers\\Api;

use App\\Http\\Controllers\\Controller;
use App\\Http\\Serializers\\${S};
use App\\Models\\${model};
use App\\Support\\StrapiError;
use App\\Support\\StrapiFolders;
use App\\Support\\StrapiMimeTypes;
use App\\Support\\StrapiPopulate;
use App\\Support\\StrapiQuery;
use App\\Support\\StrapiUpload;
use Illuminate\\Database\\Eloquent\\Builder;
use Illuminate\\Foundation\\Auth\\Access\\AuthorizesRequests;
use Illuminate\\Http\\JsonResponse;
use Illuminate\\Http\\Request;
use Illuminate\\Http\\UploadedFile;
use Illuminate\\Support\\Facades\\DB;${secured ? "\nuse Illuminate\\Support\\Facades\\Gate;" : ""}

class UploadController extends Controller
{
    use AuthorizesRequests;

    /** Each type with media fields, by Strapi uid: what an upload's \`ref\` may name. */
    private const TARGETS = [
${target}
    ];

    public function upload(Request $request): JsonResponse
    {
        if ($request->query('id') !== null) {
            return $this->updateInfo($request, (string) $request->query('id'));
        }
${auth(`$this->authorize('create', ${model}::class);`)}        $uploads = $this->uploads($request);
        if ($uploads === []) {
            throw StrapiError::validation('Files are empty');
        }
        [$uploads, $infos] = $this->permitted($uploads, $this->infos($request));
        $entry = $this->entry($request);
        $this->refuseTypes($uploads, $entry, (string) $request->input('field'));
        $stored = DB::transaction(function () use ($uploads, $infos, $entry): array {
            // As Strapi's Content API: every upload goes to the API Uploads folder.
            $folder = ['folder' => StrapiFolders::apiUploads()->getKey()];
            $stored = [];
            foreach ($uploads as $i => $upload) {
                $file = StrapiUpload::store($upload, [...($infos[$i] ?? []), ...$folder]);
                if ($entry !== null) {
                    StrapiUpload::attach($entry['row'], $entry['relation'], $file);
                }
                $stored[] = $file;
            }

            return $stored;
        });

        return response()->json(array_map(fn (${model} $file) => StrapiUpload::wire($file), $stored), 201);
    }

    public function find(Request $request): JsonResponse
    {
${auth(`$this->authorize('viewAny', ${model}::class);`)}        $params = $request->query();
        $query = $this->files($request);
        StrapiQuery::filter($query, $params, ${S}::FIELDS, $request->user(), null);
        StrapiQuery::order($query, $params['sort'] ?? null, ${S}::FIELDS, $request->user());

        $files = $query->get()${listed}->values();
        $related = $this->related($request, $files);

        return response()->json($files
            ->map(fn (${model} $file) => StrapiQuery::select(StrapiUpload::wire($file), $params, ${S}::FIELDS) + $related($file))
            ->all());
    }

    /** Strapi's findOne reads only populate, so fields and filters do not narrow it. */
    public function findOne(Request $request, string $id): JsonResponse
    {
        $file = $this->file($request, $id, 'file.notFound');

        return response()->json(StrapiUpload::wire($file) + $this->related($request, collect([$file]))($file));
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $file = $this->file($request, $id, 'file.notFound');
${auth(`$this->authorize('delete', $file);`)}        $wire = StrapiUpload::wire($file);
        DB::transaction(fn () => $file->delete());

        return response()->json($wire);
    }

    private function updateInfo(Request $request, string $id): JsonResponse
    {
        $file = $this->file($request, $id, 'Entity not found');
${auth(`$this->authorize('update', $file);`)}        $upload = $this->uploads($request)[0] ?? null;
        $file = DB::transaction(fn () => StrapiUpload::update($file, $this->infos($request)[0] ?? [], $upload));

        return response()->json(StrapiUpload::wire($file));
    }

    /**
     * What populate=related (or *) adds to each file: every entry linked to it, once per link and
     * in link order, each with its Strapi uid as __type; Strapi leaves out the entries of types the
     * caller may not read. One query per linked type, whatever the number of files.
     *
     * @param \\Illuminate\\Support\\Collection<int, ${model}> $files
     * @return \\Closure(${model}): array
     */
    private function related(Request $request, \\Illuminate\\Support\\Collection $files): \\Closure
    {
        $populate = $request->query('populate');
        $asked = $populate === '*' || $populate === 'related'
            || (is_string($populate) && in_array('related', array_map('trim', explode(',', $populate)), true))
            || (is_array($populate) && (in_array('related', $populate, true) || ! in_array($populate['related'] ?? false, [false, 'false'], true)));
        if (! $asked) {
            return fn (${model} $file): array => [];
        }
        $links = DB::table('files_related_mph')->whereIn('file_id', $files->map->getKey()->all())->orderBy('id')->get();
        $entries = [];
        foreach (self::TARGETS as $uid => [$modelClass, $serializer]) {
            $ids = $links->where('related_type', (new $modelClass())->getMorphClass())->pluck('related_id')->unique()->values()->all();
            if ($ids === [] || ! StrapiQuery::readable(['model' => $modelClass], $request->user())) {
                continue;
            }
            $query = $modelClass::query()->whereKey($ids);
            StrapiQuery::scope($query, $request->user());
            $rows = $query->get()->filter(fn ($row) => StrapiQuery::visible($row, $request->user()))->values();
            foreach (StrapiPopulate::many($rows, [], $serializer, $request->user()) as $i => $wire) {
                $entries[$rows[$i]->getMorphClass()][$rows[$i]->getKey()] = $wire + ['__type' => $uid];
            }
        }
        $byFile = [];
        foreach ($links as $link) {
            $entry = $entries[$link->related_type][$link->related_id] ?? null;
            if ($entry !== null) {
                $byFile[$link->file_id][] = $entry;
            }
        }

        return fn (${model} $file): array => ['related' => $byFile[$file->getKey()] ?? []];
    }

    private function files(Request $request): Builder
    {
        return ${files};
    }

    private function file(Request $request, string $id, string $missing): ${model}
    {
        $file = ctype_digit($id) ? $this->files($request)->find((int) $id) : null;
        if ($file === null${visible("$file")}) {
            throw new StrapiError(404, 'NotFoundError', $missing);
        }

        return $file;
    }

    /** @return list<UploadedFile> the request's \`files\` (or \`files[]\`), in order */
    private function uploads(Request $request): array
    {
        $files = $request->file('files');
        $files = $files instanceof UploadedFile ? [$files] : (is_array($files) ? $files : []);

        return array_values(array_filter($files, fn (mixed $f): bool => $f instanceof UploadedFile));
    }

    /**
     * The uploads the upload security lets through, with their fileInfo, as Strapi's Content API
     * drops the others; refused when none is left, with the first one's reason.
     *
     * @param  list<UploadedFile>  $uploads
     * @param  list<array>  $infos
     * @return array{list<UploadedFile>, list<array>}
     */
    private function permitted(array $uploads, array $infos): array
    {
        $kept = [[], []];
        $reasons = [];
        foreach ($uploads as $i => $upload) {
            $refused = StrapiMimeTypes::rejection($upload);
            if ($refused !== null) {
                $reasons[] = $refused;

                continue;
            }
            $kept[0][] = $upload;
            if (array_key_exists($i, $infos)) {
                $kept[1][] = $infos[$i];
            }
        }
        if ($kept[0] === []) {
            throw StrapiError::validation($reasons[0] ?? 'Validation failed');
        }

        return $kept;
    }

    /** @return list<array> each file's fileInfo, sent as JSON text or as form fields */
    private function infos(Request $request): array
    {
        $info = $request->input('fileInfo');
        if ($info === null) {
            return [];
        }
        $infos = is_array($info) && array_is_list($info) ? $info : [$info];

        return array_map(function (mixed $one): array {
            $decoded = is_string($one) ? json_decode($one, true) : $one;
            if (! is_array($decoded)) {
                throw StrapiError::validation('fileInfo must be an object');
            }

            return $decoded;
        }, $infos);
    }

    /** The entry and media field an upload's ref, refId and field name, or null without them. */
    private function entry(Request $request): ?array
    {
        $ref = $request->input('ref');
        if ($ref === null) {
            return null;
        }
        [$modelClass, $serializer] = self::TARGETS[$ref] ?? [null, null];
        $field = (string) $request->input('field');
        $relation = $serializer === null ? null : ($serializer::FIELDS[$field] ?? null);
        if ($relation === null || ! in_array($relation['kind'] ?? null, ['mediaOne', 'mediaMany'], true)) {
            throw StrapiError::validation("Invalid ref, refId or field: {$ref}.{$field}");
        }
        $query = $modelClass::query();
${secured ? "        $query->forUser($request->user());\n" : ""}        $row = $query->find($request->input('refId'));
        if ($row === null${visible("$row")}) {
            throw new StrapiError(404, 'NotFoundError', 'Entity not found');
        }
${auth("$this->authorize('update', $row);")}
        return ['row' => $row, 'relation' => $relation];
    }

    /**
     * An upload linking itself to a media field that lists MIME types is one of them, checked
     * before anything is stored, as a link written through the entry is (StrapiRelations).
     *
     * @param list<UploadedFile> $uploads
     */
    private function refuseTypes(array $uploads, ?array $entry, string $field): void
    {
        $types = $entry['relation']['mimeTypes'] ?? null;
        if ($types === null) {
            return;
        }
        foreach ($uploads as $upload) {
            $mime = StrapiUpload::mime($upload);
            if (! StrapiMimeTypes::listedIn($types, $mime)) {
                throw StrapiError::validation("File type '{$mime}' is not allowed in {$field}", ['key' => $field, 'path' => $field, 'source' => 'body']);
            }
        }
    }
}
`;
};

/**
 * The admin's media field: files picked from the media library (one, or a list in order), and a
 * new one uploaded into it in place. A field's allowedTypes (image, video, audio, file — any other
 * MIME type) narrow what it lists, takes and uploads, as Strapi's admin does; its Content API
 * takes any file.
 */
export const emitMediaPicker = (model: string): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\Support;

use App\\Models\\${model};
use App\\Support\\StrapiFolders;
use App\\Support\\StrapiMimeTypes;
use App\\Support\\StrapiUpload;
use Closure;
use Filament\\Actions\\Action;
use Filament\\Facades\\Filament;
use Filament\\Forms\\Components\\FileUpload;
use Filament\\Forms\\Components\\Select;
use Filament\\Forms\\Components\\TextInput;
use Filament\\Forms\\Components\\Toggle;
use Illuminate\\Database\\Eloquent\\Builder;
use Illuminate\\Http\\UploadedFile;
use Illuminate\\Support\\Facades\\Gate;
use Illuminate\\Support\\Facades\\Storage;

final class MediaPicker
{
    /** The MIME types Strapi names by their own kind; any other is a file. */
    private const KINDS = ['image', 'video', 'audio'];

    /**
     * @param list<string>|null $allowedTypes
     * @param list<string>|null $mimeTypes
     */
    public static function make(string $field, bool $multiple, ?array $allowedTypes = null, ?array $mimeTypes = null): Select
    {
        return self::picker(Select::make($field)
            ->relationship(name: $field, titleAttribute: 'name', modifyQueryUsing: fn (Builder $query): Builder => self::only($query, $allowedTypes, $mimeTypes)), $multiple, $allowedTypes, $mimeTypes);
    }

    /**
     * The same field holding the picked files' ids, for a row the form does not save itself: a
     * dynamic zone's item, which StrapiZones links once it is written.
     *
     * @param list<string>|null $allowedTypes
     * @param list<string>|null $mimeTypes
     */
    public static function ids(string $field, bool $multiple, ?array $allowedTypes = null, ?array $mimeTypes = null): Select
    {
        return self::picker(Select::make($field)
            ->options(fn (): array => self::only(${model}::query(), $allowedTypes, $mimeTypes)->orderBy('name')->pluck('name', 'id')->all()), $multiple, $allowedTypes, $mimeTypes);
    }

    /**
     * @param list<string>|null $allowedTypes
     * @param list<string>|null $mimeTypes
     */
    private static function picker(Select $select, bool $multiple, ?array $allowedTypes, ?array $mimeTypes): Select
    {
        return $select
            ->multiple()
            ->maxItems($multiple ? null : 1)
            ->preload()
            ->searchable()
            ->rules([
                fn (): Closure => function (string $attribute, mixed $value, Closure $fail) use ($allowedTypes, $mimeTypes): void {
                    $mimes = ${model}::query()->whereKey(array_filter((array) $value))->pluck('mime');
                    if ($mimes->contains(fn (mixed $mime): bool => ! self::allows($allowedTypes, (string) $mime) || ! StrapiMimeTypes::listedIn($mimeTypes, (string) $mime))) {
                        $fail('The file type is not allowed');
                    }
                },
            ])
            ->createOptionForm(self::uploadForm($allowedTypes, $mimeTypes))
            ->createOptionUsing(fn (array $data): int => (int) self::store($data)->getKey());
    }

    /**
     * @param list<string>|null $allowedTypes
     * @param list<string>|null $mimeTypes
     * @return list<\\Filament\\Schemas\\Components\\Component|\\Filament\\Forms\\Components\\Field>
     */
    public static function uploadForm(?array $allowedTypes = null, ?array $mimeTypes = null): array
    {
        $upload = FileUpload::make('upload')->disk('local')->directory('camis-uploads')->storeFileNamesIn('original_name')->required();
        // A browser can be told which kinds to offer, but not "anything but these", so a field that
        // takes files is checked when it is saved; its MIME types, when it lists them, are offered.
        if ($mimeTypes !== null) {
            $upload->acceptedFileTypes($mimeTypes);
        } elseif ($allowedTypes !== null && ! in_array('file', $allowedTypes, true)) {
            $upload->acceptedFileTypes(array_map(fn (string $kind): string => "{$kind}/*", $allowedTypes));
        }

        return [
            $upload,
            TextInput::make('alternative_text'),
            TextInput::make('caption'),
            self::folder(),
        ];
    }

    /** Where in the library a file goes: a folder, or its root. */
    public static function folder(): Select
    {
        return Select::make('folder_id')->label('Location')->placeholder('Media Library')->options(fn (): array => StrapiFolders::options());
    }

    /** Moves an admin upload from Filament's temporary disk into the media library. */
    public static function store(array $data): ${model}
    {
        $disk = Storage::disk('local');
        $path = (string) $data['upload'];
        try {
            return StrapiUpload::storePath($disk->path($path), (string) ($data['original_name'] ?? basename($path)), [
                'alternativeText' => $data['alternative_text'] ?? null,
                'caption' => $data['caption'] ?? null,
                'folder' => $data['folder_id'] ?? null,
            ]);
        } finally {
            $disk->delete($path);
        }
    }

    /** The file the edit dialog uploads in place of the one stored: Strapi's "Replace media". */
    public static function replacement(): FileUpload
    {
        return FileUpload::make('replacement')->label('Replace media')->disk('local')->directory('camis-uploads')
            ->storeFileNamesIn('replacement_name')->imageEditor();
    }

    /**
     * Saves the edit dialog: its info and, with a replacement, what the file stores. Strapi's admin
     * sends the dialog's name with the new file, so a replaced file keeps the name shown.
     */
    public static function update(${model} $file, array $data): ${model}
    {
        $file->folder_id = filled($data['folder_id'] ?? null) ? (int) $data['folder_id'] : null;
        $info = ['name' => $data['name'] ?? null, 'alternativeText' => $data['alternative_text'] ?? '', 'caption' => $data['caption'] ?? ''];

        return self::withUpload($data['replacement'] ?? null, (string) ($data['replacement_name'] ?? $file->name), fn (?UploadedFile $upload) => StrapiUpload::update($file, $info, $upload));
    }

    /**
     * Strapi's crop: the image is edited in the browser, then saved over the original ("Crop the
     * original asset") or as a new file beside it ("Duplicate & crop the asset").
     */
    public static function cropAction(): Action
    {
        return Action::make('crop')
            ->icon('heroicon-o-scissors')
            ->visible(fn (${model} $record): bool => in_array($record->mime, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true))
            ->fillForm(fn (${model} $record): array => ['cropped' => self::workingCopy($record), 'copy' => false])
            ->schema([
                FileUpload::make('cropped')->label('Image')->disk('local')->directory('camis-uploads')->image()->imageEditor()->required(),
                Toggle::make('copy')->label('Keep the original and save the crop as a new file'),
            ])
            ->action(function (${model} $record, array $data): void {
                $copy = (bool) ($data['copy'] ?? false);
                Gate::authorize($copy ? 'create' : 'update', $copy ? ${model}::class : $record);
                Storage::disk('local')->delete(self::workingPath($record));
                self::withUpload($data['cropped'] ?? null, (string) $record->name, fn (?UploadedFile $upload) => $copy && $upload !== null
                    ? StrapiUpload::store($upload, ['name' => $record->name, 'alternativeText' => $record->alternative_text, 'caption' => $record->caption, 'folder' => $record->folder_id])
                    : StrapiUpload::update($record, [], $upload));
            });
    }

    /** The stored original, copied where the crop dialog's upload field can read and edit it. */
    private static function workingCopy(${model} $file): string
    {
        $path = self::workingPath($file);
        $stream = StrapiUpload::disk()->readStream($file->hash.$file->ext);
        if (is_resource($stream)) {
            Storage::disk('local')->writeStream($path, $stream);
        }

        return $path;
    }

    private static function workingPath(${model} $file): string
    {
        return 'camis-uploads/crop-'.$file->hash.$file->ext;
    }

    /**
     * Runs a save with the dialog's upload, if any, as an uploaded file, then removes it from
     * Filament's temporary disk.
     *
     * @template T
     * @param  Closure(?UploadedFile): T  $save
     * @return T
     */
    private static function withUpload(mixed $path, string $name, Closure $save): mixed
    {
        if (! is_string($path) || $path === '') {
            return $save(null);
        }
        $disk = Storage::disk('local');
        try {
            return $save(new UploadedFile($disk->path($path), $name, null, null, true));
        } finally {
            $disk->delete($path);
        }
    }

    /** Strapi's kind of a MIME type: image, video, audio, or file. */
    public static function kind(string $mime): string
    {
        $type = strtolower(explode('/', $mime)[0]);

        return in_array($type, self::KINDS, true) ? $type : 'file';
    }

    /** @param list<string>|null $allowedTypes null for any */
    public static function allows(?array $allowedTypes, string $mime): bool
    {
        return $allowedTypes === null || in_array(self::kind($mime), $allowedTypes, true);
    }

    /**
     * The files a picker offers: of the kinds and types the field takes, those the admin account
     * reads, where an admin role reads files only under a condition (the model's forAdmin scope,
     * which the media library lists through), so no other file's name is shown or linked.
     *
     * @param list<string>|null $allowedTypes
     * @param list<string>|null $mimeTypes each exact, or a whole kind as type/*
     */
    private static function only(Builder $query, ?array $allowedTypes, ?array $mimeTypes = null): Builder
    {
        if (method_exists($query->getModel(), 'scopeForAdmin')) {
            $query->forAdmin(Filament::auth()->user());
        }
        if ($mimeTypes !== null) {
            $query->where(function (Builder $where) use ($mimeTypes): void {
                foreach ($mimeTypes as $type) {
                    str_ends_with($type, '/*') ? $where->orWhere('mime', 'like', substr($type, 0, -1).'%') : $where->orWhere('mime', $type);
                }
            });
        }
        if ($allowedTypes === null) {
            return $query;
        }

        return $query->where(function (Builder $where) use ($allowedTypes): void {
            foreach (self::KINDS as $kind) {
                if (in_array($kind, $allowedTypes, true)) {
                    $where->orWhere('mime', 'like', "{$kind}/%");
                }
            }
            if (in_array('file', $allowedTypes, true)) {
                $where->orWhere(function (Builder $other): void {
                    foreach (self::KINDS as $kind) {
                        $other->where('mime', 'not like', "{$kind}/%");
                    }
                });
            }
        });
    }
}
`;

/**
 * The media library in the admin: a list with previews that filters by folder and moves files
 * between folders, an upload page, and an info editor.
 */
export const emitFileResourceFiles = (
  model: string,
  dir: string,
  plural: string,
  /** It lists through the model's forAdmin scope (an admin role reads files under a condition). */
  adminScoped = false,
): { path: string; content: string }[] => {
  const ns = `App\\Filament\\Resources\\${dir}`;
  const resource = `${model}Resource`;
  const page = (cls: string, base: string, body = ""): string => `<?php

declare(strict_types=1);

namespace ${ns}\\Pages;

use ${ns}\\${resource};
use Filament\\Resources\\Pages\\${base};${body.includes("MediaPicker") ? "\nuse App\\Filament\\Support\\MediaPicker;\nuse Illuminate\\Database\\Eloquent\\Model;" : ""}

class ${cls} extends ${base}
{
    protected static string $resource = ${resource}::class;${body}
}
`;
  return [
    {
      path: `app/Filament/Resources/${dir}/${resource}.php`,
      content: `<?php

declare(strict_types=1);

namespace ${ns};

use App\\Filament\\Support\\MediaPicker;
use App\\Models\\${model};
use App\\Support\\StrapiFolders;
use BackedEnum;
use ${ns}\\Pages\\Create${model};
use ${ns}\\Pages\\Edit${model};
use ${ns}\\Pages\\List${plural};
use Filament\\Actions\\BulkAction;${adminScoped ? "\nuse Filament\\Facades\\Filament;" : ""}
use Filament\\Forms\\Components\\TextInput;
use Filament\\Resources\\Resource;
use Filament\\Schemas\\Schema;
use Filament\\Tables\\Columns\\ImageColumn;
use Filament\\Tables\\Columns\\TextColumn;
use Filament\\Tables\\Filters\\SelectFilter;
use Filament\\Tables\\Table;${adminScoped ? "\nuse Illuminate\\Database\\Eloquent\\Builder;" : ""}
use Illuminate\\Support\\Collection;

class ${resource} extends Resource
{
    protected static ?string $model = ${model}::class;

    protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-photo';

    protected static ?string $navigationLabel = 'Media Library';
${
  adminScoped
    ? `
    /** The files an admin account may list, as its roles' read conditions allow (Strapi's Author: its own). */
    public static function getEloquentQuery(): Builder
    {
        return parent::getEloquentQuery()->forAdmin(Filament::auth()->user());
    }
`
    : ""
}
    public static function form(Schema $schema): Schema
    {
        return $schema->components([
            ...array_map(
                fn ($component) => $component->visibleOn('create'),
                MediaPicker::uploadForm(),
            ),
            TextInput::make('name')->required()->visibleOn('edit'),
            TextInput::make('alternative_text')->visibleOn('edit'),
            TextInput::make('caption')->visibleOn('edit'),
            MediaPicker::folder()->visibleOn('edit'),
            MediaPicker::replacement()->visibleOn('edit'),
        ]);
    }

    public static function table(Table $table): Table
    {
        return $table->columns([
            ImageColumn::make('preview')->state(fn (${model} $record): ?string => str_starts_with((string) $record->mime, 'image/') ? ($record->formats['thumbnail']['url'] ?? $record->url) : null),
            TextColumn::make('name')->searchable()->sortable(),
            TextColumn::make('ext'),
            TextColumn::make('size')->suffix(' kB')->sortable(),
            TextColumn::make('folder')->state(fn (${model} $record): string => $record->folder_id === null ? 'Media Library' : (StrapiFolders::options()[$record->folder_id] ?? '')),
            TextColumn::make('created_at')->dateTime()->sortable(),
        ])->defaultSort('created_at', 'desc')
            ->filters([
                SelectFilter::make('folder')->attribute('folder_id')->options(fn (): array => StrapiFolders::options()),
            ])
            ->toolbarActions([
                BulkAction::make('move')
                    ->icon('heroicon-o-folder-arrow-down')
                    ->schema([MediaPicker::folder()])
                    ->authorizeIndividualRecords('update')
                    ->action(fn (Collection $records, array $data) => $records->each(
                        fn (${model} $file) => $file->update(['folder_id' => filled($data['folder_id'] ?? null) ? (int) $data['folder_id'] : null]),
                    ))
                    ->deselectRecordsAfterCompletion(),
            ]);
    }

    public static function getPages(): array
    {
        return [
            'index' => List${plural}::route('/'),
            'create' => Create${model}::route('/create'),
            'edit' => Edit${model}::route('/{record}/edit'),
        ];
    }
}
`,
    },
    {
      path: `app/Filament/Resources/${dir}/Pages/List${plural}.php`,
      content: page(`List${plural}`, "ListRecords"),
    },
    {
      path: `app/Filament/Resources/${dir}/Pages/Create${model}.php`,
      content: page(
        `Create${model}`,
        "CreateRecord",
        `

    /** An admin upload is stored as one through the API is. */
    protected function handleRecordCreation(array $data): Model
    {
        return MediaPicker::store($data);
    }`,
      ),
    },
    {
      path: `app/Filament/Resources/${dir}/Pages/Edit${model}.php`,
      content: page(
        `Edit${model}`,
        "EditRecord",
        `

    protected function getHeaderActions(): array
    {
        return [MediaPicker::cropAction()];
    }

    /** The dialog's info and, with a replacement, what the file stores (Strapi's replace). */
    protected function handleRecordUpdate(Model $record, array $data): Model
    {
        return MediaPicker::update($record, $data);
    }`,
      ),
    },
  ];
};
