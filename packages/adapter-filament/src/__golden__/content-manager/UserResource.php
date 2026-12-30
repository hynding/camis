<?php

declare(strict_types=1);

namespace App\Filament\Resources\Users;

use App\Filament\CamisPanel\Actions\DeactivateUser;
use App\Filament\CamisPanel\Filters\DeactivatedUsers;
use App\Filament\CamisPanel\PanelActions;
use App\Filament\Resources\Users\Pages\CreateUser;
use App\Filament\Resources\Users\Pages\EditUser;
use App\Filament\Resources\Users\Pages\ListUsers;
use App\Filament\Resources\Users\Pages\ViewUser;
use App\Filament\Resources\Users\RelationManagers\ArticlesRelationManager;
use App\Filament\StrapiNavigation;
use App\Models\User;
use App\Support\CamisAccountAddresses;
use BackedEnum;
use Filament\Actions\Action;
use Filament\Actions\ViewAction;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\TextInput;
use Filament\Forms\Components\Toggle;
use Filament\Infolists\Components\TextEntry;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\Filter;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Table;
use Illuminate\Auth\Access\Response;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Hash;
use UnitEnum;

class UserResource extends Resource
{
    protected static ?string $model = User::class;

    protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-users';

    protected static string | UnitEnum | null $navigationGroup = StrapiNavigation::CollectionTypes;

    protected static ?string $navigationLabel = 'User';

    protected static ?int $navigationSort = 2;

    public static function form(Schema $schema): Schema
    {
        return $schema->components([
            TextInput::make('username')->required()->unique(ignoreRecord: true),
            TextInput::make('email')->email()->required()->unique(ignoreRecord: true)
                ->rule(fn (?User $record): \Closure => function (string $attribute, mixed $value, \Closure $fail) use ($record): void {
                    // The address an account already has stays, whatever it is.
                    if (! CamisAccountAddresses::accepts($value, $record?->email)) {
                        $fail(CamisAccountAddresses::MESSAGE);
                    }
                }),
            TextInput::make('password')->password()->revealable()
                ->required(fn (string $operation): bool => $operation === 'create')
                ->dehydrated(fn (?string $state): bool => filled($state))
                ->dehydrateStateUsing(fn (string $state): string => Hash::make($state)),
            Toggle::make('confirmed'),
            Toggle::make('blocked'),
            Select::make('roles')->relationship('roles', 'name')->multiple()->preload(),
        ]);
    }

    public static function table(Table $table): Table
    {
        return $table->columns([
            TextColumn::make('username')->searchable()->sortable(),
            TextColumn::make('email')->searchable(),
            TextColumn::make('role')->badge(),
            TextColumn::make('deactivated_at')->dateTime()->label('Deactivated')->since(),
        ])->filters([
            SelectFilter::make('role')->options(['teacher' => 'teacher', 'admin' => 'admin']),
            Filter::make('deactivated')->label('Deactivated')->toggle()->query(fn (Builder $query): Builder => app(DeactivatedUsers::class)->apply($query, true)),
        ])
            ->defaultSort('username', 'asc')
            ->recordActions([
                ViewAction::make(),
                Action::make('deactivate')
                    ->label('Deactivate')
                    ->color('danger')
                    ->requiresConfirmation()
                    ->modalDescription('They can no longer sign in.')
                    ->authorize(fn (User $record): bool => Gate::allows('deactivateAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(DeactivateUser::class, $record, $data, 'deactivateAction')),
            ]);
    }

    // The builtin user's grants, whether or not a policy for it was generated.
    public static function getViewAnyAuthorizationResponse(): Response
    {
        return (auth()->user()?->can('user.read') ?? false) ? Response::allow() : Response::deny();
    }

    public static function getCreateAuthorizationResponse(): Response
    {
        return (auth()->user()?->can('user.create') ?? false) ? Response::allow() : Response::deny();
    }

    public static function getEditAuthorizationResponse(Model $record): Response
    {
        return (auth()->user()?->can('user.update') ?? false) ? Response::allow() : Response::deny();
    }

    public static function getDeleteAuthorizationResponse(Model $record): Response
    {
        return (auth()->user()?->can('user.delete') ?? false) ? Response::allow() : Response::deny();
    }

    public static function getPages(): array
    {
        return [
            'index' => ListUsers::route('/'),
            'create' => CreateUser::route('/create'),
            'edit' => EditUser::route('/{record}/edit'),
            'view' => ViewUser::route('/{record}'),
        ];
    }

    public static function infolist(Schema $schema): Schema
    {
        return $schema->components([
            TextEntry::make('username'),
            TextEntry::make('role')->badge(),
        ]);
    }

    public static function getRelations(): array
    {
        return [
            ArticlesRelationManager::class,
        ];
    }
}
