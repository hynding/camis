<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Thrown by the sign-up screen to refuse a sign-up; its message is the visitor's. `field` names
 * the sign-up field the refusal is about (a ValidationError whose details point at it, as a
 * form shows beside that field); `forbidden` refuses with 403 ForbiddenError instead, for a
 * refusal no field could fix (sign-ups closed).
 */
final class CamisSignUpRefused extends \RuntimeException
{
    public function __construct(string $message, public readonly ?string $field = null, public readonly bool $forbidden = false)
    {
        parent::__construct($message);
    }

    public function error(): StrapiError
    {
        if ($this->forbidden) {
            return new StrapiError(403, 'ForbiddenError', $this->getMessage());
        }
        if ($this->field === null) {
            return StrapiError::validation($this->getMessage());
        }

        return StrapiError::validation($this->getMessage(), [
            'errors' => [['path' => [$this->field], 'message' => $this->getMessage(), 'name' => 'ValidationError']],
        ]);
    }
}
