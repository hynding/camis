<?php

declare(strict_types=1);

namespace App\Filament\Resources\Tests;

use BackedEnum;
use App\Filament\Resources\Tests\Pages\ListTests;
use App\Filament\Resources\Tests\Schemas\TestForm;
use App\Filament\Resources\Tests\Schemas\TestsTable;
use App\Models\Test;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class TestResource extends Resource
{
    protected static ?string $model = Test::class;

    protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-rectangle-stack';

    public static function form(Schema $schema): Schema
    {
        return TestForm::configure($schema);
    }

    public static function table(Table $table): Table
    {
        return TestsTable::configure($table);
    }

    public static function getPages(): array
    {
        return [
            'index' => ListTests::route('/'),
        ];
    }

    public static function getEloquentQuery(): Builder
    {
        return parent::getEloquentQuery()->where('visibility', 'public');
    }
}
