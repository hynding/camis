<?php

declare(strict_types=1);

namespace App\Filament\Resources\Articles\Pages;

use App\Filament\CamisPanel\Actions\UnpublishArticle;
use App\Filament\CamisPanel\PanelActions;
use App\Filament\Resources\Articles\ArticleResource;
use App\Filament\Widgets\ArticleNumbers;
use App\Models\Article;
use Filament\Actions\Action;
use Filament\Actions\BulkAction;
use Filament\Actions\BulkActionGroup;
use Filament\Resources\Pages\ViewRecord;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Gate;

class ViewArticle extends ViewRecord
{
    protected static string $resource = ArticleResource::class;

    protected function getHeaderWidgets(): array
    {
        return [
            ArticleNumbers::class,
        ];
    }

    protected function getHeaderActions(): array
    {
        return [
            Action::make('unpublish')
                ->label('Unpublish')
                ->color('warning')
                ->authorize(fn (Article $record): bool => Gate::allows('unpublishAction', $record))
                ->action(fn (Article $record, array $data) => PanelActions::run(UnpublishArticle::class, $record, $data, 'unpublishAction')),
        ];
    }
}
