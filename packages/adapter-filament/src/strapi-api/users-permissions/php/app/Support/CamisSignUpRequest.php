<?php

declare(strict_types=1);

namespace App\Support;

/** A sign-up as the screen sees it, before any account is made. */
final class CamisSignUpRequest
{
    /** @param array<string, mixed> $fields the declared fields the visitor sent, each of its type */
    public function __construct(
        public readonly string $provider,
        public readonly string $email,
        public readonly string $username,
        public readonly array $fields,
    ) {}

    public function field(string $name): mixed
    {
        return $this->fields[$name] ?? null;
    }
}
