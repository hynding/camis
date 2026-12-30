<?php

declare(strict_types=1);

namespace App\Filament\Resources\Tests\Schemas;

use App\Filament\CamisPanel\Filters\RecentTests;
use App\Filament\CamisPanel\Filters\TestKind;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\Filter;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Filters\TrashedFilter;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class TestsTable
{
    public static function configure(Table $table): Table
    {
        return $table->columns([
            TextColumn::make('title')->searchable()->sortable(),
            TextColumn::make('author.name')->label('Author')->searchable(),
            TextColumn::make('questions_count')->label('Questions')->counts('questions'),
            TextColumn::make('visibility')->badge(),
            TextColumn::make('created_at')->label('Created')->since()->sortable(),
        ])->filters([
            SelectFilter::make('visibility')->options(['private' => 'private', 'public' => 'public']),
            TrashedFilter::make('trashed'),
            Filter::make('recent')->label('This week')->toggle()->query(fn (Builder $query): Builder => app(RecentTests::class)->apply($query, true)),
            SelectFilter::make('kind')->label('Kind')->options(['quiz' => 'Quiz', 'exam' => 'Exam'])->query(fn (Builder $query, array $data): Builder => app(TestKind::class)->apply($query, $data['value'] ?? null)),
        ])
            ->defaultSort('created_at', 'desc')
            ->paginationPageOptions([20, 50, 100])
            ->defaultPaginationPageOption(20);
    }
}
