import {
  CREATE_ACTION_IMPORT,
  createNewEntryActions,
  navigationProperties,
  SETTINGS,
  type Navigation,
} from "../admin/admin-navigation";
import type { CapabilityGap, ContentType } from "@camis/ir-schema";
import type { GeneratedFile } from "@camis/adapter-kernel";
import { actionCode } from "../../admin-actions";
import { listCode, scopeCode } from "../../admin-lists";
import { detailFiles, detailMembers } from "../../admin-pages";
import { emitField } from "../../fields";
import { filamentNames } from "../../names";
import { panelFieldEmit } from "../../panel-fields";

/**
 * The admin side of users-permissions in Filament: the Users resource (Strapi's content-manager
 * view of the user type) and the Users & Permissions plugin's settings pages (providers, email
 * templates and advanced settings).
 */

const page = (cls: string, base: string, uses: string[], body: string): string => `<?php

declare(strict_types=1);

namespace App\\Filament\\Resources\\Users\\Pages;

${["App\\Filament\\Resources\\Users\\UserResource", `Filament\\Resources\\Pages\\${base}`, ...uses]
  .sort()
  .map((u) => `use ${u};`)
  .join("\n")}

class ${cls} extends ${base}
{
    protected static string $resource = UserResource::class;${body}
}
`;

// The users table's own columns, which the host's User model does not list as fillable.
const ACCOUNT_KEYS = "['username', 'email', 'password', 'confirmed', 'blocked']";

/**
 * The Users list as the builtin user's admin shaping says (Phases 128, 129, 143): its columns,
 * filters and order, its actions and its detail view. Its paths may name the app's own columns
 * (fields the users do not hold, which its own migration adds) and the app's model's relations.
 */
const shapedUsers = (
  user: ContentType,
  types: readonly ContentType[],
  secured: boolean,
  gaps: CapabilityGap[],
) => {
  const n = filamentNames(user);
  const list = listCode(
    user,
    (f) => (user.fields.includes(f) ? panelFieldEmit(f, emitField(f), false) : undefined),
    false,
    gaps,
  );
  const actions = actionCode(user, n, secured, false);
  const detail = detailMembers(user, n);
  const scope = scopeCode(user, gaps);
  const rows = [...(detail === undefined ? [] : ["ViewAction::make()"]), ...actions.recordActions];
  const table =
    list === undefined
      ? undefined
      : `        return $table->columns([
${list.columns.map((c) => `            ${c},`).join("\n")}
        ])${
          list.filters.length === 0
            ? ""
            : `->filters([
${list.filters.map((f) => `            ${f},`).join("\n")}
        ])`
        }${list.tail}${
          rows.length === 0
            ? ""
            : `
            ->recordActions([
                ${rows.join(",\n                ")},
            ])`
        }${
          actions.bulkActions.length === 0
            ? ""
            : `
            ->toolbarActions([
                BulkActionGroup::make([
                    ${actions.bulkActions.join(",\n                    ")},
                ]),
            ])`
        };`;
  return {
    imports: [
      ...(list?.imports ?? []),
      ...actions.imports,
      ...(detail?.imports ?? []),
      ...(detail === undefined ? [] : ["Filament\\Actions\\ViewAction"]),
      ...(scope === "" ? [] : ["Illuminate\\Database\\Eloquent\\Builder"]),
    ],
    table,
    route: detail?.route ?? "",
    members: `${detail?.members ?? ""}${
      scope === ""
        ? ""
        : `

    public static function getEloquentQuery(): Builder
    {
        return parent::getEloquentQuery()${scope};
    }`
    }`,
    files: detailFiles(user, types, secured, false),
  };
};

const FIXED_USERS_TABLE = `        return $table->columns([
            TextColumn::make('username')->searchable()->sortable(),
            TextColumn::make('email')->searchable()->sortable(),
            IconColumn::make('confirmed')->boolean(),
            IconColumn::make('blocked')->boolean(),
            TextColumn::make('created_at')->dateTime()->sortable(),
        ])->defaultSort('username');`;

const RESOURCE_IMPORTS = [
  "App\\Filament\\Resources\\Users\\Pages\\CreateUser",
  "App\\Filament\\Resources\\Users\\Pages\\EditUser",
  "App\\Filament\\Resources\\Users\\Pages\\ListUsers",
  "App\\Filament\\StrapiNavigation",
  "App\\Models\\User",
  "App\\Support\\CamisAccountAddresses",
  "BackedEnum",
  "Filament\\Forms\\Components\\Select",
  "Filament\\Forms\\Components\\TextInput",
  "Filament\\Forms\\Components\\Toggle",
  "Filament\\Resources\\Resource",
  "Filament\\Schemas\\Schema",
  "Filament\\Tables\\Columns\\IconColumn",
  "Filament\\Tables\\Columns\\TextColumn",
  "Filament\\Tables\\Table",
  "Illuminate\\Support\\Facades\\Hash",
  "UnitEnum",
];

export const emitUserResourceFiles = (
  secured: boolean,
  navigation: Navigation,
  /** The builtin user with its admin shaping, and the document's types its detail lists. */
  user?: { type: ContentType; types: readonly ContentType[]; gaps: CapabilityGap[] },
): GeneratedFile[] => {
  const shaped =
    user === undefined ? undefined : shapedUsers(user.type, user.types, secured, user.gaps);
  const table = shaped?.table;
  const imports = [
    ...new Set([
      ...RESOURCE_IMPORTS,
      ...(secured
        ? ["Illuminate\\Auth\\Access\\Response", "Illuminate\\Database\\Eloquent\\Model"]
        : []),
      ...(shaped?.imports ?? []),
    ]),
  ]
    .filter((i) => table === undefined || i !== "Filament\\Tables\\Columns\\IconColumn")
    .sort((a, b) => a.localeCompare(b));
  return [
    {
      path: "app/Filament/Resources/Users/UserResource.php",
      content: `<?php

declare(strict_types=1);

namespace App\\Filament\\Resources\\Users;

${imports.map((i) => `use ${i};`).join("\n")}

class UserResource extends Resource
{
    protected static ?string $model = User::class;

    protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-users';
${navigationProperties(navigation)}
    public static function form(Schema $schema): Schema
    {
        return $schema->components([
            TextInput::make('username')->required()->unique(ignoreRecord: true),
            TextInput::make('email')->email()->required()->unique(ignoreRecord: true)
                ->rule(fn (?User $record): \\Closure => function (string $attribute, mixed $value, \\Closure $fail) use ($record): void {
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
            Toggle::make('blocked'),${
              secured
                ? `
            Select::make('roles')->relationship('roles', 'name')->multiple()->preload(),`
                : ""
            }
        ]);
    }

    public static function table(Table $table): Table
    {
${table ?? FIXED_USERS_TABLE}
    }

${
  secured
    ? `    // The builtin user's grants, whether or not a policy for it was generated.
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

`
    : ""
}    public static function getPages(): array
    {
        return [
            'index' => ListUsers::route('/'),
            'create' => CreateUser::route('/create'),
            'edit' => EditUser::route('/{record}/edit'),${shaped?.route ?? ""}
        ];
    }${shaped?.members ?? ""}
}
`,
    },
    {
      path: "app/Filament/Resources/Users/Pages/ListUsers.php",
      content: page("ListUsers", "ListRecords", [CREATE_ACTION_IMPORT], createNewEntryActions),
    },
    {
      path: "app/Filament/Resources/Users/Pages/CreateUser.php",
      content: page(
        "CreateUser",
        "CreateRecord",
        ["App\\Support\\StrapiUsers", "Illuminate\\Database\\Eloquent\\Model"],
        `

    /** An account made here is a local one, as one registered through the API is. */
    protected function handleRecordCreation(array $data): Model
    {
        return StrapiUsers::add($data);
    }`,
      ),
    },
    {
      path: "app/Filament/Resources/Users/Pages/EditUser.php",
      content: page(
        "EditUser",
        "EditRecord",
        ["Illuminate\\Database\\Eloquent\\Model"],
        `

    protected function handleRecordUpdate(Model $record, array $data): Model
    {
        if (isset($data['email'])) {
            $data['email'] = mb_strtolower((string) $data['email']);
        }
        \\App\\Support\\StrapiAccountCredentials::save($record, array_intersect_key($data, array_flip(${ACCOUNT_KEYS})));

        return $record;
    }`,
      ),
    },
    ...(shaped?.files ?? []),
  ];
};

const emailTemplate = (key: string, title: string): string => `
            Section::make('${title}')->statePath('email.${key}')->schema([
                TextInput::make('from.name')->label('Shipper name'),
                TextInput::make('from.email')->label('Shipper email')->email(),
                TextInput::make('response_email')->label('Response email')->email(),
                TextInput::make('object')->label('Subject')->required(),
                Textarea::make('message')->rows(8)->required(),
            ]),`;

// Strapi's provider list in its admin's order, with the settings its edit form shows for each.
const PROVIDERS: { name: string; label: string; subdomain?: true; jwks?: true }[] = [
  { name: "auth0", label: "Auth0", subdomain: true },
  { name: "cas", label: "CAS", subdomain: true },
  { name: "cognito", label: "Cognito", subdomain: true, jwks: true },
  { name: "discord", label: "Discord" },
  { name: "facebook", label: "Facebook" },
  { name: "github", label: "GitHub" },
  { name: "google", label: "Google" },
  { name: "instagram", label: "Instagram" },
  { name: "keycloak", label: "Keycloak", subdomain: true },
  { name: "linkedin", label: "LinkedIn" },
  { name: "microsoft", label: "Microsoft" },
  { name: "patreon", label: "Patreon" },
  { name: "reddit", label: "Reddit" },
  { name: "twitch", label: "Twitch" },
  { name: "twitter", label: "Twitter" },
  { name: "vk", label: "VK" },
];

const providerSection = (p: (typeof PROVIDERS)[number]): string => `
                Section::make('${p.label}')->statePath('${p.name}')->collapsed()->schema([
                    Toggle::make('enabled'),
                    TextInput::make('key')->label('Client ID'),
                    TextInput::make('secret')->label('Client Secret')->password()->revealable(),${
                      p.subdomain
                        ? `
                    TextInput::make('subdomain')->label('Host URI (Subdomain)'),`
                        : ""
                    }${
                      p.jwks
                        ? `
                    TextInput::make('jwksurl')->label('JWKS URL')->url(),`
                        : ""
                    }
                    TextInput::make('callback')->label('The redirect URL to your front-end app')->url(),
                    Placeholder::make('redirect')->label('The redirect URL to add in your ${p.label} application configurations')
                        ->content(StrapiOAuth::redirectUri('${p.name}')),
                ]),`;

interface SettingsPage {
  cls: string;
  navigation: Navigation;
  /** The users-permissions store key the page edits, also its form's state path. */
  store: "advanced" | "email" | "grant";
  load: string;
  uses: string[];
  schema: string;
}

/**
 * Strapi keeps these settings in its store and edits them in its admin, so they change without a
 * redeploy. Only someone who may update users may change how accounts are made.
 */
const settingsPage = (secured: boolean, p: SettingsPage): string => `<?php

declare(strict_types=1);

namespace App\\Filament\\Pages;

${[
  "App\\Filament\\StrapiNavigation",
  "App\\Support\\StrapiSettings",
  "BackedEnum",
  "Filament\\Actions\\Action",
  "Filament\\Notifications\\Notification",
  "Filament\\Pages\\Page",
  "Filament\\Schemas\\Components\\Actions",
  "Filament\\Schemas\\Components\\EmbeddedSchema",
  "Filament\\Schemas\\Components\\Form",
  "Filament\\Schemas\\Components\\Section",
  "Filament\\Schemas\\Schema",
  "UnitEnum",
  ...p.uses,
]
  .sort()
  .map((u) => `use ${u};`)
  .join("\n")}

class ${p.cls} extends Page
{
    protected static string | BackedEnum | null $navigationIcon = 'heroicon-o-cog-6-tooth';
${navigationProperties(p.navigation)}
    protected static ?string $title = '${p.navigation.label}';

    public ?array $data = [];

    public static function canAccess(): bool
    {
        return ${secured ? "auth()->user()?->can('user.update') ?? false" : "true"};
    }

    public function mount(): void
    {
        $this->form->fill(['${p.store}' => ${p.load}]);
    }

    public function form(Schema $schema): Schema
    {
        return $schema->components([${p.schema}
        ])->statePath('data');
    }

    public function content(Schema $schema): Schema
    {
        return $schema->components([
            Form::make([EmbeddedSchema::make('form')])
                ->id('form')
                ->livewireSubmitHandler('save')
                ->footer([Actions::make([Action::make('save')->submit('save')])]),
        ]);
    }

    public function save(): void
    {
        $state = $this->form->getState();
        StrapiSettings::merge('users-permissions.${p.store}', $state['${p.store}']);
        Notification::make()->success()->title('Saved')->send();
    }
}
`;

const SETTINGS_PAGES: SettingsPage[] = [
  {
    cls: "UsersPermissionsProviders",
    navigation: SETTINGS.providers,
    store: "grant",
    load: "StrapiProviders::settings()",
    uses: [
      "App\\Support\\StrapiOAuth",
      "App\\Support\\StrapiProviders",
      "Filament\\Forms\\Components\\Placeholder",
      "Filament\\Forms\\Components\\TextInput",
      "Filament\\Forms\\Components\\Toggle",
    ],
    schema: `
            // A provider's secret is kept in the database, as Strapi keeps it in its store.
            Section::make('Providers')->statePath('grant')->schema([
                Section::make('Email')->statePath('email')->collapsed()->schema([
                    Toggle::make('enabled'),
                ]),${PROVIDERS.map(providerSection).join("")}
            ]),`,
  },
  {
    cls: "UsersPermissionsEmailTemplates",
    navigation: SETTINGS.emailTemplates,
    store: "email",
    load: "StrapiUsers::emails()",
    uses: [
      "App\\Support\\StrapiUsers",
      "Filament\\Forms\\Components\\Textarea",
      "Filament\\Forms\\Components\\TextInput",
    ],
    schema: `${emailTemplate("email_confirmation", "Email address confirmation")}${emailTemplate("reset_password", "Reset password")}`,
  },
  {
    cls: "UsersPermissionsAdvancedSettings",
    navigation: SETTINGS.advancedSettings,
    store: "advanced",
    load: "StrapiUsers::advanced()",
    uses: [
      "App\\Support\\StrapiUsers",
      "Filament\\Forms\\Components\\TextInput",
      "Filament\\Forms\\Components\\Toggle",
    ],
    schema: `
            Section::make('Advanced settings')->statePath('advanced')->schema([
                Toggle::make('allow_register')->label('Enable sign-ups'),
                Toggle::make('email_confirmation')->label('Enable email confirmation'),
                Toggle::make('unique_email')->label('One account per email address'),
                TextInput::make('email_confirmation_redirection')->label('Redirection url')->url(),
                TextInput::make('email_reset_password')->label('Reset password page')->url(),
            ]),`,
  },
];

/** The Users & Permissions plugin's settings as Strapi's pages, after Roles. */
export const emitUsersPermissionsSettingsPages = (
  secured: boolean,
): { path: string; content: string }[] =>
  SETTINGS_PAGES.map((p) => ({
    path: `app/Filament/Pages/${p.cls}.php`,
    content: settingsPage(secured, p),
  }));
