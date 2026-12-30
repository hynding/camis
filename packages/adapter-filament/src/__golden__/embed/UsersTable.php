<?php

declare(strict_types=1);

namespace App\Filament\Resources\Users\Schemas;

use App\Enums\Role;
use App\Filament\CamisPanel\Actions\ChangeRole;
use App\Filament\CamisPanel\Actions\DeactivateUser;
use App\Filament\CamisPanel\Actions\DeleteAccount;
use App\Filament\CamisPanel\Actions\MoveSchool;
use App\Filament\CamisPanel\Actions\ResendVerification;
use App\Filament\CamisPanel\Choices\Schools;
use App\Filament\CamisPanel\PanelActions;
use App\Filament\CamisPanel\PanelEnum;
use App\Models\User;
use Filament\Actions\Action;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\TextInput;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Support\Facades\Gate;

class UsersTable
{
    public static function configure(Table $table): Table
    {
        return $table->columns([
            TextColumn::make('name'),
            TextColumn::make('email'),
            TextColumn::make('role')->formatStateUsing(fn ($state): string => PanelEnum::label(Role::class, $state)),
        ])
            ->recordActions([
                Action::make('deactivate')
                    ->label('Deactivate')
                    ->color('danger')
                    ->requiresConfirmation()
                    ->modalDescription('They can no longer sign in.')
                    ->authorize(fn (User $record): bool => Gate::allows('deactivateAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(DeactivateUser::class, $record, $data, 'deactivateAction')),
                Action::make('deleteAccount')
                    ->label('Delete account')
                    ->color('danger')
                    ->requiresConfirmation()
                    ->schema([
                        TextInput::make('confirmation')->label('Type the email to confirm')->trim()->required()->in(fn (User $record): array => [(string) $record->email])->validationMessages(['in' => 'That is not its email.']),
                    ])
                    ->authorize(fn (User $record): bool => Gate::allows('deleteAccountAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(DeleteAccount::class, $record, $data, 'deleteAccountAction')),
                Action::make('changeRole')
                    ->label('Change role')
                    ->schema([
                        Select::make('role')->options(fn (): array => PanelEnum::options(Role::class, 'selfAssignableValues'))->required(),
                    ])
                    ->authorize(fn (User $record): bool => Gate::allows('changeRoleAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(ChangeRole::class, $record, $data, 'changeRoleAction')),
                Action::make('resendVerification')
                    ->label('Resend verification')
                    ->authorize(fn (User $record): bool => Gate::allows('resendVerificationAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(ResendVerification::class, $record, $data, 'resendVerificationAction', limit: [6, 1])),
                Action::make('moveSchool')
                    ->label('Move school')
                    ->schema([
                        Select::make('school')->label('School')->options(fn (): array => app(Schools::class)->options())->searchable()->required(),
                    ])
                    ->authorize(fn (User $record): bool => Gate::allows('moveSchoolAction', $record))
                    ->action(fn (User $record, array $data) => PanelActions::run(MoveSchool::class, $record, $data, 'moveSchoolAction')),
            ]);
    }
}
