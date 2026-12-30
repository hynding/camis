<?php

declare(strict_types=1);

namespace App\Filament\CamisPanel\Hints;

use App\Filament\CamisPanel\Contracts\Hint;

// Ring 2 hint — hand-written. camis seeds this once and never overwrites it.
final class MaterialsMaxFilesHint implements Hint
{
    public function text(): ?string
    {
        // TODO: word the help text "MaterialsMaxFilesHint" shows under its field.
        return null;
    }
}
