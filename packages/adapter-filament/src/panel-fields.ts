import type { GeneratedFile } from "@camis/adapter-kernel";
import { isTrimmed, type CapabilityGap, type ContentType, type Field } from "@camis/ir-schema";
import type { FieldEmit } from "./fields";
import { PHP_MARKER } from "./hooks/names";
import { snakeColumn } from "./names";
import { phpSingleQuoted } from "./php-literal";

/** A field's emit with the classes its admin code names beyond its own component's. */
export type PanelFieldEmit = FieldEmit & {
  panelFormImports?: readonly string[];
  panelTableImports?: readonly string[];
};

export const PANEL_ENUM_CLASS = "App\\Filament\\CamisPanel\\PanelEnum";
export const PANEL_VALUE_CLASS = "App\\Filament\\CamisPanel\\PanelValue";
const TRIMMED_TEXT_CLASS = "App\\Casts\\TrimmedText";
const HINTS_NAMESPACE = "App\\Filament\\CamisPanel\\Hints";
const HINT_CONTRACT = "App\\Filament\\CamisPanel\\Contracts\\Hint";

type Help = string | { hint: string };
type Source = { enum: string; allowedBy?: string };

const helpOf = (f: Field): Help | undefined =>
  "help" in f ? (f.help as Help | undefined) : undefined;
const sourceOf = (f: Field): Source | undefined =>
  f.type === "enumeration" && "source" in f ? (f.source as Source | undefined) : undefined;

/** The host's enumeration class a field reads its cases from. */
export const hostEnumClass = (source: Source): string => `App\\Enums\\${source.enum}`;

/** Whether a field's value is a host enumeration's case, which conditions compare as its value. */
export const readsHostEnum = (f: Field): boolean => sourceOf(f) !== undefined;

// The component's own options() call, which a host enumeration's replaces.
const OPTIONS_CALL = /->options\(\[[^\]]*\]\)/;

/**
 * The admin's form and list code for a field: its help under it, and, in a panel embedded in the
 * app defining its enumeration, that enumeration's cases and labels instead of the IR's values.
 */
export const panelFieldEmit = (f: Field, emit: FieldEmit, embed: boolean): PanelFieldEmit => {
  const help = helpOf(f);
  const source = embed ? sourceOf(f) : undefined;
  const formImports: string[] = [];
  const tableImports: string[] = [];
  let formComponent = emit.formComponent;
  let tableColumn = emit.tableColumn;
  if (source !== undefined) {
    const cls = source.enum;
    const allowed = source.allowedBy === undefined ? "" : `, ${phpSingleQuoted(source.allowedBy)}`;
    formComponent = formComponent.replace(
      OPTIONS_CALL,
      `->options(fn (): array => PanelEnum::options(${cls}::class${allowed}))`,
    );
    tableColumn = `${tableColumn}->formatStateUsing(fn ($state): string => PanelEnum::label(${cls}::class, $state))`;
    formImports.push(hostEnumClass(source), PANEL_ENUM_CLASS);
    tableImports.push(hostEnumClass(source), PANEL_ENUM_CLASS);
  }
  // camis's TrimmedText cast stores a blank text as null, but a host's model has no such cast.
  if (embed && isTrimmed(f)) {
    formComponent = `${formComponent}->dehydrateStateUsing(fn (mixed $state): mixed => TrimmedText::of($state))`;
    formImports.push(TRIMMED_TEXT_CLASS);
  }
  const on = "requiredWhen" in f ? f.requiredWhen?.on : undefined;
  if (on !== undefined)
    formComponent = `${formComponent}->requiredIfAccepted(${phpSingleQuoted(snakeColumn(on))})`;
  formComponent = `${formComponent}${boundsOf(f)}`;
  const label = "label" in f ? f.label : undefined;
  if (label !== undefined) formComponent = `${formComponent}->label(${phpSingleQuoted(label)})`;
  if (help !== undefined) {
    if (typeof help === "string") {
      formComponent = `${formComponent}->helperText(${phpSingleQuoted(help)})`;
    } else {
      formComponent = `${formComponent}->helperText(fn (): ?string => app(${help.hint}::class)->text())`;
      formImports.push(`${HINTS_NAMESPACE}\\${help.hint}`);
    }
  }
  if (formImports.length === 0 && tableImports.length === 0 && formComponent === emit.formComponent)
    return emit;
  return {
    ...emit,
    formComponent,
    tableColumn,
    ...(formImports.length > 0 ? { panelFormImports: formImports } : {}),
    ...(tableImports.length > 0 ? { panelTableImports: tableImports } : {}),
  };
};

/**
 * A number's bounds, which Filament's numeric input checks (and its browser input offers), and a
 * whole number for an integer field stating them, so 2.5 is refused rather than cut to 2.
 */
const boundsOf = (f: Field): string => {
  if (f.type !== "integer" && f.type !== "bigInteger" && f.type !== "float") return "";
  if (f.min === undefined && f.max === undefined) return "";
  const whole = f.type === "float" ? "" : "->integer()";
  return `${whole}${f.min === undefined ? "" : `->minValue(${f.min})`}${f.max === undefined ? "" : `->maxValue(${f.max})`}`;
};

const hintNames = (types: readonly ContentType[]): string[] => [
  ...new Set(
    types.flatMap((ct) =>
      ct.fields.flatMap((f) => {
        const help = helpOf(f);
        return help !== undefined && typeof help !== "string" ? [help.hint] : [];
      }),
    ),
  ),
];

const hintContract = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel\\Contracts;

/** Words a field's help text when its form opens: a value only the running app knows. */
interface Hint
{
    public function text(): ?string;
}
`;

const hintStub = (name: string): string => `<?php

declare(strict_types=1);

namespace ${HINTS_NAMESPACE};

use ${HINT_CONTRACT};

// Ring 2 hint — hand-written. camis seeds this once and never overwrites it.
final class ${name} implements Hint
{
    public function text(): ?string
    {
        // TODO: word the help text "${name}" shows under its field.
        return null;
    }
}
`;

const panelEnum = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use BackedEnum;
use Illuminate\\Support\\Str;

/**
 * The options a field offers from an enumeration of this app: each case by its value, labelled by
 * its label() where it has one. A form's allowedBy method lists the values it may set (a list of
 * values or of cases); Filament refuses any other value on save, so a hidden one cannot be posted.
 */
final class PanelEnum
{
    /**
     * @param  class-string<BackedEnum>  $enum
     * @return array<string, string>
     */
    public static function options(string $enum, ?string $allowedBy = null): array
    {
        $allowed = $allowedBy === null
            ? null
            : array_map(fn (mixed $value): string => (string) ($value instanceof BackedEnum ? $value->value : $value), $enum::$allowedBy());
        $options = [];
        foreach ($enum::cases() as $case) {
            $value = (string) $case->value;
            if ($allowed !== null && ! in_array($value, $allowed, true)) {
                continue;
            }
            $options[$value] = self::caseLabel($case);
        }

        return $options;
    }

    /** @param  class-string<BackedEnum>  $enum */
    public static function label(string $enum, mixed $state): string
    {
        if ($state === null || $state === '') {
            return '';
        }
        $case = $state instanceof BackedEnum ? $state : $enum::tryFrom($state);

        return $case === null ? (string) $state : self::caseLabel($case);
    }

    private static function caseLabel(BackedEnum $case): string
    {
        return method_exists($case, 'label') ? (string) $case->label() : Str::headline((string) $case->value);
    }
}
`;

const panelValue = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use BackedEnum;
use UnitEnum;

/** A value of this app's models as a condition compares it: an enumeration's case by its value. */
final class PanelValue
{
    public static function of(mixed $value): mixed
    {
        if ($value instanceof BackedEnum) {
            return $value->value;
        }

        return $value instanceof UnitEnum ? $value->name : $value;
    }
}
`;

/** The support files the types' help and host enumerations need. */
export const panelFieldFiles = (types: readonly ContentType[], embed: boolean): GeneratedFile[] => {
  const hints = hintNames(types);
  return [
    ...(hints.length > 0
      ? [{ path: "app/Filament/CamisPanel/Contracts/Hint.php", content: hintContract }]
      : []),
    ...hints.map((name) => ({
      path: `app/Filament/CamisPanel/Hints/${name}.php`,
      content: hintStub(name),
      mode: "seed" as const,
    })),
    ...(embed && types.some((ct) => ct.fields.some(readsHostEnum))
      ? [
          { path: "app/Filament/CamisPanel/PanelEnum.php", content: panelEnum },
          { path: "app/Filament/CamisPanel/PanelValue.php", content: panelValue },
        ]
      : []),
  ];
};

/** A host enumeration means nothing in an app of camis's own: its form offers the IR's values. */
export const hostEnumGaps = (types: readonly ContentType[]): CapabilityGap[] =>
  types.flatMap((ct) =>
    ct.fields.flatMap((f): CapabilityGap[] =>
      readsHostEnum(f)
        ? [
            {
              feature: "hostEnum",
              location: { contentType: ct.name, field: f.name },
              severity: "downgrade",
              message:
                "an enumeration's source names an enumeration of the app a panel is embedded in; an app camis generates has none, so its form offers the IR's values",
            },
          ]
        : [],
    ),
  );
