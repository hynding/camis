<?php

declare(strict_types=1);

namespace App\Filament\Resources\Articles\Schemas;

use App\Filament\CamisPanel\Actions\UnpublishArticle;
use App\Filament\CamisPanel\Filters\RecentArticles;
use App\Filament\CamisPanel\PanelActions;
use App\Filament\Resources\Articles\ArticleResource;
use App\Models\Article;
use App\Support\StrapiContentManager;
use Filament\Actions\Action;
use Filament\Actions\BulkAction;
use Filament\Actions\BulkActionGroup;
use Filament\Actions\DeleteAction;
use Filament\Actions\DeleteBulkAction;
use Filament\Actions\ViewAction;
use Filament\Notifications\Notification;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\Filter;
use Filament\Tables\Filters\QueryBuilder\Constraints\DateConstraint;
use Filament\Tables\Filters\QueryBuilder\Constraints\NumberConstraint;
use Filament\Tables\Filters\QueryBuilder\Constraints\RelationshipConstraint;
use Filament\Tables\Filters\QueryBuilder\Constraints\RelationshipConstraint\Operators\IsRelatedToOperator;
use Filament\Tables\Filters\QueryBuilder\Constraints\SelectConstraint;
use Filament\Tables\Filters\QueryBuilder\Constraints\TextConstraint;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Gate;

class ArticlesTable
{
    public static function configure(Table $table): Table
    {
        return StrapiContentManager::table($table, ArticleResource::CONTENT_MANAGER, columns: [
            'id' => TextColumn::make('id')->sortable(),
            'title' => TextColumn::make('title')->searchable()->sortable(),
            'visibility' => TextColumn::make('visibility')->searchable()->sortable(),
            'comments' => TextColumn::make('comments_count')->counts('comments'),
            'createdAt' => TextColumn::make('created_at')->dateTime()->sortable(),
            'updatedAt' => TextColumn::make('updated_at')->dateTime()->sortable(),
            'createdBy' => TextColumn::make('createdBy.firstname')->sortable(),
            'updatedBy' => TextColumn::make('updatedBy.firstname')->sortable(),
        ], constraints: [
            'id' => NumberConstraint::make('id'),
            'title' => TextConstraint::make('title'),
            'visibility' => SelectConstraint::make('visibility')->options(['private' => 'private', 'public' => 'public'])->multiple()->nullable(),
            'comments' => RelationshipConstraint::make('comments')->multiple()->selectable(IsRelatedToOperator::make()->titleAttribute('id')->searchable()->multiple()),
            'createdAt' => DateConstraint::make('created_at'),
            'updatedAt' => DateConstraint::make('updated_at'),
            'createdBy' => RelationshipConstraint::make('createdBy')->selectable(IsRelatedToOperator::make()->titleAttribute('firstname')->searchable()->multiple()),
            'updatedBy' => RelationshipConstraint::make('updatedBy')->selectable(IsRelatedToOperator::make()->titleAttribute('firstname')->searchable()->multiple()),
        ], filters: [
            Filter::make('recent')->label('This week')->toggle()->query(fn (Builder $query): Builder => app(RecentArticles::class)->apply($query, true)),
        ])
            ->recordActions([
                Action::make('duplicate')
                    ->label('Duplicate')
                    ->icon('heroicon-o-document-duplicate')
                    ->visible(fn (): bool => ArticleResource::canCreate())
                    ->requiresConfirmation()
                    ->modalHeading('This entry can\'t be duplicated directly')
                    ->modalDescription('A new entry will be created with the same content, but you will have to change the following fields to save it: ' . implode(', ', ArticleResource::PROHIBITED_CLONING_FIELDS))
                    ->modalSubmitActionLabel('Create')
                    ->action(fn (Article $record, $livewire) => $livewire->redirect(ArticleResource::getUrl('create', ['duplicate' => $record->getKey()]))),
                ViewAction::make(),
                Action::make('unpublish')
                    ->label('Unpublish')
                    ->color('warning')
                    ->authorize(fn (Article $record): bool => Gate::allows('unpublishAction', $record))
                    ->action(fn (Article $record, array $data) => PanelActions::run(UnpublishArticle::class, $record, $data, 'unpublishAction')),
                DeleteAction::make(),
            ])
            ->toolbarActions(StrapiContentManager::bulkActions(ArticleResource::CONTENT_MANAGER, [
                BulkActionGroup::make([
                    DeleteBulkAction::make()->authorizeIndividualRecords(),
                    BulkAction::make('unpublish')
                        ->label('Unpublish')
                        ->color('warning')
                        ->authorizeIndividualRecords('unpublishAction')
                        ->action(fn (Collection $records, array $data) => $records->each(fn (Article $record) => PanelActions::run(UnpublishArticle::class, $record, $data, 'unpublishAction'))),
                ]),
            ]));
    }
}
