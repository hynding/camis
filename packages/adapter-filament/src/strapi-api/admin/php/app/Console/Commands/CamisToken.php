<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Models\StrapiApiToken;
use App\Support\StrapiApiTokens;
use Illuminate\Console\Command;
use InvalidArgumentException;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * Makes an API token as the admin's API Tokens page makes it (StrapiApiTokens: the same row, salted
 * hash and encrypted copy), or rotates one, so a deployment can script it. The key is the only thing
 * written on stdout, once, for a script to capture; every message goes to stderr.
 */
final class CamisToken extends Command
{
    protected $signature = 'camis:token
        {name : The token\'s name, unique among API tokens}
        {--type= : read-only (the default for a new token), full-access or custom}
        {--permissions= : For a custom token: a JSON file holding an array of action names, such as ["api::book.book.find"]}
        {--lifespan= : 7, 30 or 90 days, or unlimited (the default for a new token)}
        {--description= : What the token is for}
        {--regenerate : Give the token of that name a new key (its old one stops working at once) and the settings given}';

    protected $description = 'Create an API token, or rotate one with --regenerate, printing its key on stdout';

    private const LIFESPANS = ['7' => 7, '30' => 30, '90' => 90];

    /** The migration's string columns for the name and description. */
    private const MAX_LENGTH = 255;

    public function handle(): int
    {
        try {
            $name = trim((string) $this->argument('name'));
            if ($name === '') {
                throw new InvalidArgumentException('The token needs a name');
            }
            self::fits('The name', $name);
            $existing = StrapiApiToken::query()->where('name', $name)->first();
            if ($existing !== null && ! $this->option('regenerate')) {
                throw new InvalidArgumentException("An API token named \"{$name}\" exists; pass --regenerate to give it a new key");
            }
            $type = $this->type($existing);
            $permissions = $this->permissions($type, $existing);
            $lifespan = $this->lifespan($existing);
            $description = $this->option('description') ?? $existing?->description ?? '';
            self::fits('--description', $description);
            $key = $existing === null
                ? StrapiApiTokens::create(['name' => $name, 'description' => $description, 'type' => $type, 'lifespan' => $lifespan, 'permissions' => $permissions])['accessKey']
                : $this->rotate($existing, $type, $permissions, $lifespan, $description);
        } catch (InvalidArgumentException $problem) {
            $this->output->getErrorStyle()->error($problem->getMessage());

            return self::FAILURE;
        }

        $token = StrapiApiToken::query()->where('name', $name)->sole();
        $expiry = $token->expires_at === null ? 'never expires' : 'expires '.$token->expires_at->toIso8601String();
        $this->output->getErrorStyle()->writeln(($existing === null ? 'Created' : 'Regenerated')." the {$type} API token \"{$name}\", which {$expiry}. Its key is printed once: store it now.");
        // Printed even with --quiet: it is the command's output.
        $this->output->writeln($key, OutputInterface::VERBOSITY_QUIET | OutputInterface::OUTPUT_RAW);

        return self::SUCCESS;
    }

    private static function fits(string $what, string $value): void
    {
        if (mb_strlen($value) > self::MAX_LENGTH) {
            throw new InvalidArgumentException("{$what} must be at most ".self::MAX_LENGTH.' characters');
        }
    }

    private function type(?StrapiApiToken $existing): string
    {
        $type = $this->option('type') ?? $existing?->type ?? 'read-only';
        if (! in_array($type, StrapiApiTokens::TYPES, true)) {
            throw new InvalidArgumentException("--type must be read-only, full-access or custom, not \"{$type}\"");
        }

        return $type;
    }

    /** @return list<string> the actions of a custom token, each one a custom token can be given */
    private function permissions(string $type, ?StrapiApiToken $existing): array
    {
        $file = $this->option('permissions');
        if ($type !== 'custom') {
            if ($file !== null) {
                throw new InvalidArgumentException('--permissions is for a custom token: pass --type=custom');
            }

            return [];
        }
        if ($file === null) {
            if ($existing !== null && $existing->type === 'custom') {
                return $existing->permissions ?? [];
            }
            throw new InvalidArgumentException('A custom token needs --permissions, a JSON file holding an array of action names');
        }
        $json = is_file($file) ? file_get_contents($file) : false;
        if ($json === false) {
            throw new InvalidArgumentException("Cannot read the permissions file {$file}");
        }
        $actions = json_decode($json, true);
        if (! is_array($actions) || ! array_is_list($actions) || $actions === [] || array_filter($actions, 'is_string') !== $actions) {
            throw new InvalidArgumentException("{$file} must hold a non-empty array of action names");
        }
        $unknown = array_values(array_diff($actions, array_keys(StrapiApiTokens::actions())));
        if ($unknown !== []) {
            throw new InvalidArgumentException('Unknown actions: '.implode(', ', $unknown).'. A custom token can be given: '.implode(', ', array_keys(StrapiApiTokens::actions())));
        }

        return array_values(array_unique($actions));
    }

    /** The lifespan in milliseconds, as Strapi keeps it; null never expires. */
    private function lifespan(?StrapiApiToken $existing): ?int
    {
        $lifespan = $this->option('lifespan');
        if ($lifespan === null) {
            return $existing?->lifespan;
        }
        if ($lifespan === 'unlimited') {
            return null;
        }
        if (! isset(self::LIFESPANS[$lifespan])) {
            throw new InvalidArgumentException("--lifespan must be 7, 30, 90 or unlimited, not \"{$lifespan}\"");
        }

        return self::LIFESPANS[$lifespan] * 86400000;
    }

    /**
     * A new key with the settings given, the others kept; its lifespan, if any, starts again now,
     * so a rotated token lasts as long as a new one.
     *
     * @param list<string> $permissions
     */
    private function rotate(StrapiApiToken $token, string $type, array $permissions, ?int $lifespan, string $description): string
    {
        $token->forceFill([
            'type' => $type,
            'permissions' => $type === 'custom' ? $permissions : null,
            'description' => $description,
            'lifespan' => $lifespan,
            'expires_at' => $lifespan === null ? null : now()->addMilliseconds($lifespan),
        ])->save();

        return StrapiApiTokens::regenerate($token);
    }
}
