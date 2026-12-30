<?php

declare(strict_types=1);

namespace App\Filament\Resources\Entries\Schemas;

use Filament\Forms\Components\TextInput;
use Filament\Schemas\Schema;

class EntryForm
{
    public static function configure(Schema $schema): Schema
    {
        return $schema->components([
            TextInput::make('count')->numeric()->minValue(0)->required(),
            TextInput::make('rating')->numeric()->minValue(1)->maxValue(5),
            TextInput::make('views')->numeric()->maxValue(1000000000000),
            TextInput::make('score')->numeric()->minValue(-1.5)->maxValue(1.5),
            TextInput::make('price')->numeric()->minValue(0)->maxValue(999.99),
            TextInput::make('unbounded')->numeric(),
        ]);
    }
}
