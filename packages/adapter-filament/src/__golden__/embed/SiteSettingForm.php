<?php

declare(strict_types=1);

namespace App\Filament\Resources\SiteSettings\Schemas;

use App\Enums\Role;
use App\Filament\CamisPanel\Hints\MaterialsMaxFilesHint;
use App\Filament\CamisPanel\PanelEnum;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\TextInput;
use Filament\Schemas\Schema;

class SiteSettingForm
{
    public static function configure(Schema $schema): Schema
    {
        return $schema->components([
            TextInput::make('materials_max_files')->numeric()->helperText(fn (): ?string => app(MaterialsMaxFilesHint::class)->text()),
            Select::make('default_role')->options(fn (): array => PanelEnum::options(Role::class, 'selfAssignableValues')),
        ]);
    }
}
