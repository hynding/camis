<?php

declare(strict_types=1);

namespace App\Support;

/**
 * A sign-up the screen stopped, carrying the answer the visitor gets: past the provider routes'
 * catch-all, which answers every other failure as an ApplicationError with its message.
 */
final class CamisSignUpStop extends \RuntimeException
{
    public function __construct(public readonly StrapiError $error, public readonly bool $refused)
    {
        parent::__construct($error->getMessage());
    }
}
