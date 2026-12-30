import type { GeneratedFile } from "@camis/adapter-kernel";
import type { AdminAction, ContentType } from "@camis/ir-schema";
import { emitField } from "./fields";
import { PHP_MARKER } from "./hooks/names";
import type { FilamentNames } from "./names";
import { snakeColumn } from "./names";
import { panelFieldEmit } from "./panel-fields";
import { phpSingleQuoted } from "./php-literal";

const ACTIONS_NAMESPACE = "App\\Filament\\CamisPanel\\Actions";
const PANEL_ACTIONS = "App\\Filament\\CamisPanel\\PanelActions";

/** The policy method (a Gate ability) refusing or allowing an action on an entry. */
export const actionAbility = (a: AdminAction): string => `${a.name}Action`;

const labelOf = (a: AdminAction): string =>
  a.label ?? a.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

export interface ActionCode {
  recordActions: string[];
  bulkActions: string[];
  imports: string[];
}

/** The form an action asks the user to fill before it runs: its inputs, then a typed confirmation. */
const actionSchema = (
  a: AdminAction,
  model: string,
  embed: boolean,
): { schema: string[]; imports: string[] } => {
  const imports: string[] = [];
  const schema = (a.input ?? []).map((f) => {
    const emit = panelFieldEmit(f, emitField(f, f.name), embed);
    imports.push(emit.formImport, ...(emit.panelFormImports ?? []));
    return emit.formComponent;
  });
  if (a.confirmWith !== undefined) {
    const column = snakeColumn(a.confirmWith);
    imports.push("Filament\\Forms\\Components\\TextInput");
    schema.push(
      // Trimmed, as a pasted value often carries a space; the message names the field, not "selected".
      `TextInput::make('confirmation')->label(${phpSingleQuoted(`Type the ${a.confirmWith} to confirm`)})->trim()->required()->in(fn (${model} $record): array => [(string) $record->${column}])->validationMessages(['in' => ${phpSingleQuoted(`That is not its ${a.confirmWith}.`)}])`,
    );
  }
  return { schema, imports };
};

/**
 * The type's actions as Filament actions on its list rows, and on the selected rows for a bulk one.
 * Each is offered only where its policy method allows it, and PanelActions asks that method again
 * before the handler runs, so a request for a hidden action is refused too.
 */
export const actionCode = (
  ct: ContentType,
  n: FilamentNames,
  secured: boolean,
  embed: boolean,
  /** How deep an action's own line sits; its chained calls sit four spaces deeper. */
  indent = "                ",
  /** A statement run once a delete action has succeeded: a detail view leaves its gone entry. */
  afterDelete?: string,
): ActionCode => {
  const actions = ct.actions ?? [];
  const imports = new Set<string>();
  const recordActions: string[] = [];
  const bulkActions: string[] = [];
  for (const a of actions) {
    const ability = actionAbility(a);
    const { schema, imports: schemaImports } = actionSchema(a, n.model, embed);
    schemaImports.forEach((i) => imports.add(i));
    imports.add(`${ACTIONS_NAMESPACE}\\${a.handler}`);
    imports.add(PANEL_ACTIONS);
    // An action's chain of calls, each on its own line `indent` deep.
    const chain = (indent: string, head: string, last: string[]): string =>
      [
        head,
        `->label(${phpSingleQuoted(labelOf(a))})`,
        ...(a.color === undefined ? [] : [`->color('${a.color}')`]),
        ...(a.confirm !== undefined || a.confirmWith !== undefined
          ? [
              "->requiresConfirmation()",
              ...(a.confirm === undefined
                ? []
                : [`->modalDescription(${phpSingleQuoted(a.confirm)})`]),
            ]
          : []),
        ...(schema.length === 0
          ? []
          : [`->schema([\n${schema.map((s) => `${indent}    ${s},`).join("\n")}\n${indent}])`]),
        ...last,
      ].join(`\n${indent}`);
    const gate = secured ? phpSingleQuoted(ability) : "null";
    const run = (record: string): string =>
      `PanelActions::run(${a.handler}::class, ${record}, $data, ${gate})`;
    recordActions.push(
      chain(`${indent}    `, `Action::make('${a.name}')`, [
        ...(secured
          ? [`->authorize(fn (${n.model} $record): bool => Gate::allows('${ability}', $record))`]
          : []),
        afterDelete !== undefined && a.requires === "delete"
          ? `->action(function (${n.model} $record, array $data): void {\n${indent}        if (${run("$record")}) {\n${indent}            ${afterDelete}\n${indent}        }\n${indent}    })`
          : `->action(fn (${n.model} $record, array $data) => ${run("$record")})`,
      ]),
    );
    imports.add("Filament\\Actions\\Action");
    if (a.bulk === true) {
      bulkActions.push(
        chain(`${indent}        `, `BulkAction::make('${a.name}')`, [
          ...(secured ? [`->authorizeIndividualRecords('${ability}')`] : []),
          `->action(fn (Collection $records, array $data) => $records->each(fn (${n.model} $record) => ${run("$record")}))`,
        ]),
      );
      imports.add("Filament\\Actions\\BulkAction");
      imports.add("Filament\\Actions\\BulkActionGroup");
      imports.add("Illuminate\\Database\\Eloquent\\Collection");
    }
  }
  if (actions.length > 0) imports.add(`App\\Models\\${n.model}`);
  if (secured && actions.length > 0) imports.add("Illuminate\\Support\\Facades\\Gate");
  return { recordActions, bulkActions, imports: [...imports] };
};

/** `->recordActions([...])->toolbarActions([...])` for a list, or nothing where it has no action. */
export const tableActions = (code: ActionCode): string =>
  `${
    code.recordActions.length === 0
      ? ""
      : `
            ->recordActions([
                ${code.recordActions.join(",\n                ")},
            ])`
  }${
    code.bulkActions.length === 0
      ? ""
      : `
            ->toolbarActions([
                BulkActionGroup::make([
                    ${code.bulkActions.join(",\n                    ")},
                ]),
            ])`
  }`;

const contract = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel\\Contracts;

use Illuminate\\Contracts\\Auth\\Authenticatable;
use Illuminate\\Database\\Eloquent\\Model;

/**
 * What an admin action does to an entry, once the user is allowed it. Return the notice to show
 * (null shows "Done."); throw ActionRefused to show why nothing was done.
 *
 * @param  array<string, mixed>  $input  the action's inputs, by their IR names
 */
interface AdminAction
{
    public function handle(Model $record, array $input, Authenticatable $user): ?string;
}
`;

const refused = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use RuntimeException;

/** Thrown by an action's handler that did nothing; its message is shown to the user. */
final class ActionRefused extends RuntimeException
{
}
`;

const runner = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use App\\Filament\\CamisPanel\\Contracts\\AdminAction;
use App\\Filament\\CamisPanel\\Contracts\\PageAction;
use Filament\\Facades\\Filament;
use Filament\\Notifications\\Notification;
use Illuminate\\Database\\Eloquent\\Model;
use Illuminate\\Support\\Facades\\Gate;

/**
 * Runs an admin action's handler on an entry, once the user's policy allows the action on it: the
 * same check that offers the button, asked again, so a request for a hidden action does nothing.
 */
final class PanelActions
{
    /**
     * @param  class-string<AdminAction>  $handler
     * @param  array<string, mixed>  $input
     */
    public static function run(string $handler, Model $record, array $input, ?string $ability): bool
    {
        $user = Filament::auth()->user();
        if ($user === null || ($ability !== null && Gate::forUser($user)->denies($ability, $record))) {
            Notification::make()->danger()->title('This action is unauthorized.')->send();

            return false;
        }
        unset($input['confirmation']);
        try {
            $notice = app($handler)->handle($record, $input, $user);
        } catch (ActionRefused $refused) {
            Notification::make()->danger()->title($refused->getMessage())->send();

            return false;
        }
        Notification::make()->success()->title($notice ?? 'Done.')->send();

        return true;
    }

    /**
     * Runs a page's action, once the user may open the page: Livewire calls an action on a page it
     * has already opened, so the page's own check is asked again here.
     *
     * @param  class-string<PageAction>  $handler
     * @param  array<string, mixed>  $input
     */
    public static function runOnPage(string $handler, array $input, bool $allowed): bool
    {
        $user = Filament::auth()->user();
        if ($user === null || ! $allowed) {
            Notification::make()->danger()->title('This action is unauthorized.')->send();

            return false;
        }
        try {
            $notice = app($handler)->handle($input, $user);
        } catch (ActionRefused $refused) {
            Notification::make()->danger()->title($refused->getMessage())->send();

            return false;
        }
        Notification::make()->success()->title($notice ?? 'Done.')->send();

        return true;
    }
}
`;

const stub = (a: AdminAction, ct: ContentType): string => `<?php

declare(strict_types=1);

namespace ${ACTIONS_NAMESPACE};

use App\\Filament\\CamisPanel\\Contracts\\AdminAction;
use Illuminate\\Contracts\\Auth\\Authenticatable;
use Illuminate\\Database\\Eloquent\\Model;

// Ring 2 action — hand-written. camis seeds this once and never overwrites it.
final class ${a.handler} implements AdminAction
{
    public function handle(Model $record, array $input, Authenticatable $user): ?string
    {
        // TODO: implement "${labelOf(a)}" on a ${ct.name}.
        return null;
    }
}
`;

/** The runner, its contract, and a seeded handler per action. */
export const actionFiles = (
  types: readonly ContentType[],
  pageActions: boolean,
): GeneratedFile[] => {
  const withActions = types.filter((ct) => (ct.actions ?? []).length > 0);
  if (withActions.length === 0 && !pageActions) return [];
  return [
    ...(withActions.length > 0
      ? [{ path: "app/Filament/CamisPanel/Contracts/AdminAction.php", content: contract }]
      : []),
    { path: "app/Filament/CamisPanel/ActionRefused.php", content: refused },
    { path: "app/Filament/CamisPanel/PanelActions.php", content: runner },
    ...withActions.flatMap((ct) =>
      (ct.actions ?? []).map((a) => ({
        path: `app/Filament/CamisPanel/Actions/${a.handler}.php`,
        content: stub(a, ct),
        mode: "seed" as const,
      })),
    ),
  ];
};
