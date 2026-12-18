<?php

declare(strict_types=1);

namespace App\Filament\Forms;

use App\Support\JsonText;
use Closure;
use Filament\Forms\Components\Textarea;
use Illuminate\Database\Eloquent\Model;

/** A json field as JSON text: any value Strapi's json attribute holds, not only a flat map. */
class JsonEditor extends Textarea
{
    protected function setUp(): void
    {
        parent::setUp();

        $this->rows(8);
        $this->extraInputAttributes(['class' => 'font-mono'], merge: true);
        // The stored text, not the model's array cast, which reads an empty object as a list.
        $this->formatStateUsing(function (JsonEditor $component, mixed $state, ?Model $record): ?string {
            $raw = $record?->getRawOriginal($component->getName());

            return JsonText::toText(is_string($raw) ? json_decode($raw) : $state);
        });
        $this->dehydrateStateUsing(fn (mixed $state): mixed => JsonText::fromText($state));
        $this->rule(fn (): Closure => function (string $attribute, mixed $value, Closure $fail): void {
            if (is_string($value) && trim($value) !== '' && ! json_validate($value)) {
                $fail('The :attribute field must be valid JSON.');
            }
        });
    }
}
