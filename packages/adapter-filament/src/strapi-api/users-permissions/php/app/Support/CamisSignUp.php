<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The project's sign-up screen (IR accounts.signUp): its hook sees each sign-up, by password or a
 * provider's first sign-in, before any account is made, with the fields config('camis.sign_up')
 * names. It refuses with CamisSignUpRefused or chooses one of the roles named there. The fields
 * are handed to the hook alone: no account, log or session keeps them.
 */
final class CamisSignUp
{
    /** The longest text a string field takes; a text field takes TEXT_LENGTH. */
    private const STRING_LENGTH = 255;

    private const TEXT_LENGTH = 10000;

    public static function screens(): bool
    {
        return is_string(config('camis.sign_up.hook'));
    }

    /** @return list<string> */
    public static function fieldNames(): array
    {
        return array_map('strval', array_keys(self::declared()));
    }

    /**
     * The declared fields a body holds, each checked against its type; one it lacks stays absent.
     *
     * @param array<array-key, mixed> $body
     * @return array<string, mixed>
     */
    public static function fields(array $body): array
    {
        $fields = [];
        foreach (self::declared() as $name => $type) {
            if (! array_key_exists($name, $body) || $body[$name] === null) {
                continue;
            }
            $fields[$name] = self::typed((string) $name, (string) $type, $body[$name]);
        }

        return $fields;
    }

    /**
     * Runs the screen: the role it gives, or null for the default role. A refusal is the visitor's
     * ValidationError, with the hook's message.
     *
     * @param array<string, mixed> $fields
     */
    public static function screen(string $provider, string $email, string $username, array $fields): ?string
    {
        if (! self::screens()) {
            return null;
        }
        $hook = app((string) config('camis.sign_up.hook'));
        try {
            $role = $hook->screen(new CamisSignUpRequest($provider, $email, $username, $fields));
        } catch (CamisSignUpRefused $refused) {
            throw new CamisSignUpStop(StrapiError::validation($refused->getMessage()), true);
        }
        if ($role !== null && ! in_array($role, (array) config('camis.sign_up.roles', []), true)) {
            // The project's code gave a role accounts.signUp does not list: a bug, never the visitor's.
            throw new \LogicException("The sign-up screen gave role \"{$role}\", which accounts.signUp.roles does not list");
        }

        return $role;
    }

    /** A provider's first sign-in waits for the fields: the visitor sends them to /auth/:provider/sign-up. */
    public static function required(string $provider): CamisSignUpStop
    {
        return new CamisSignUpStop(StrapiError::validation('Finish signing up', [
            'signUp' => ['provider' => $provider, 'fields' => self::fieldNames()],
        ]), false);
    }

    /** @return array<string, string> */
    private static function declared(): array
    {
        return array_filter((array) config('camis.sign_up.fields', []), 'is_string');
    }

    private static function typed(string $name, string $type, mixed $value): mixed
    {
        $ok = match ($type) {
            'string' => is_string($value) && mb_strlen($value) <= self::STRING_LENGTH,
            'text' => is_string($value) && mb_strlen($value) <= self::TEXT_LENGTH,
            'integer' => is_int($value),
            'float' => is_int($value) || is_float($value),
            'boolean' => is_bool($value),
            'dateTime' => is_string($value) && strtotime($value) !== false,
            default => false,
        };
        if (! $ok) {
            throw StrapiError::validation("{$name} must be of type {$type}", ['key' => $name]);
        }

        return $type === 'float' ? (float) $value : $value;
    }
}
