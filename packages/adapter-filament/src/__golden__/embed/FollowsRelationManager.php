<?php

declare(strict_types=1);

namespace App\Filament\Resources\Users\RelationManagers;

use App\Filament\CamisPanel\Actions\RemoveFollow;
use App\Filament\CamisPanel\PanelActions;
use App\Models\Follow;
use Filament\Actions\Action;
use Filament\Resources\RelationManagers\RelationManager;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Support\Facades\Gate;

class FollowsRelationManager extends RelationManager
{
    protected static string $relationship = 'follows';

    protected static ?string $title = 'Follows';

    public function table(Table $table): Table
    {
        return $table->columns([
            TextColumn::make('followed.name')->label('Follows'),
            TextColumn::make('created_at')->since(),
        ])
            ->recordActions([
                Action::make('remove')
                    ->label('Remove')
                    ->requiresConfirmation()
                    ->modalDescription('Remove this follow?')
                    ->authorize(fn (Follow $record): bool => Gate::allows('removeAction', $record))
                    ->action(fn (Follow $record, array $data) => PanelActions::run(RemoveFollow::class, $record, $data, 'removeAction')),
            ]);
    }
}
