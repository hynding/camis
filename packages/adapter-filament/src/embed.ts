import type { EmbedOptions, GeneratedFile } from "@camis/adapter-kernel";
import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import { PUBLIC_ROLE, type Role } from "@camis/permissions";
import { PHP_MARKER } from "./hooks/names";
import { phpSingleQuoted } from "./php-literal";
import { runtimePhp } from "./runtime-php";

/**
 * A panel embedded in a host Laravel app is the admin alone: its resources, the policies behind
 * them and what those read. The host owns its models, tables, routes, config, sign-in and API, so
 * nothing else camis writes for an app of its own is written into it.
 */
const PANEL_FILE =
  /^app\/Filament\/(Resources|CamisPanel)\/|^app\/Policies\/|^app\/Support\/Ring1\.php$|^app\/Casts\/TrimmedText\.php$/;

const PANEL_AVATARS_PATH = "app/Filament/CamisPanel/PanelAvatars.php";
export const PANEL_ROLE_PATH = "app/Filament/CamisPanel/PanelRole.php";
export const PANEL_ACCESS_PATH = "app/Filament/CamisPanel/PanelAccess.php";

const studly = (name: string): string =>
  name.replace(/(^|[-_])([a-z0-9])/g, (_m, _s, c: string) => c.toUpperCase());

const providerClass = (embed: EmbedOptions): string => `${studly(embed.panel)}PanelProvider`;

export const panelProviderPath = (embed: EmbedOptions): string =>
  `app/Providers/Filament/${providerClass(embed)}.php`;

/** The fields whose runtime lives in files a host keeps for itself: models, child tables, casts. */
const HOST_RUNTIME_FIELDS = new Set([
  "component",
  "dynamicZone",
  "json",
  "blocks",
  "polymorphicRelation",
  "polymorphicInverse",
]);

const adminRoles = (roles: readonly Role[]): string[] =>
  roles.filter((r) => r.admin === true).map((r) => r.name);

/** What an embedded panel cannot say: each an error, or a downgrade for what only an app serves. */
export const embedGaps = (
  doc: IrDocument,
  roles: readonly Role[],
  layout: { apiStyle: string; storage: string },
): CapabilityGap[] => {
  const gaps: CapabilityGap[] = [];
  if (layout.apiStyle !== "laravel" || layout.storage !== "laravel") {
    gaps.push({
      feature: "embedApiStyle",
      location: {},
      severity: "error",
      message:
        'an embedded panel is written on the Laravel API style and storage layout only; drop apiStyle and storageLayout "strapi"',
    });
  }
  if (adminRoles(roles).length === 0) {
    gaps.push({
      feature: "embedAdminRole",
      location: {},
      severity: "error",
      message:
        "an embedded panel lets in only the host's users holding a role marked admin, and no role is: give one admin: true",
    });
  }
  if (roles.some((r) => r.name === PUBLIC_ROLE)) {
    gaps.push({
      feature: "embedPublicRole",
      location: {},
      severity: "downgrade",
      message: `an embedded panel serves no content API, so the ${PUBLIC_ROLE} role's grants are not written`,
    });
  }
  for (const ct of doc.contentTypes) {
    if (ct.builtin !== undefined) continue;
    for (const f of ct.fields) {
      if (HOST_RUNTIME_FIELDS.has(f.type) || ("editor" in f && f.editor !== undefined)) {
        gaps.push({
          feature: "embedField",
          location: { contentType: ct.name, field: f.name },
          severity: "error",
          message: `an embedded panel edits the host's own columns; a ${f.type} field${"editor" in f && f.editor !== undefined ? " with a custom editor" : ""} needs files the host owns (its model, tables or casts)`,
        });
      }
      if ("onDelete" in f && f.onDelete !== undefined) {
        gaps.push({
          feature: "embedOnDelete",
          location: { contentType: ct.name, field: f.name },
          severity: "error",
          message:
            "onDelete is enforced by the model camis writes, and an embedded panel writes none: enforce it in the host's model or foreign key and leave it out of the IR",
        });
      }
      if ("ai" in f && f.ai !== undefined) {
        gaps.push({
          feature: "embedAi",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: "an AI field runs in a model observer, which an embedded panel does not write",
        });
      }
    }
  }
  const unwritten: [string, unknown[] | undefined, string][] = [
    ["embedHooks", doc.hooks, "lifecycle hooks run in model observers"],
    ["embedSchedules", doc.schedules, "schedules run from the app's console kernel"],
    ["embedContentApi", doc.endpoints, "endpoints are served by a content API"],
    ["embedContentApi", doc.policies, "route policies guard a content API"],
    ["embedContentApi", doc.middlewares, "route middlewares wrap a content API"],
  ];
  for (const [feature, list, why] of unwritten) {
    if ((list ?? []).length === 0) continue;
    gaps.push({
      feature,
      location: {},
      severity: "downgrade",
      message: `${why}, which an embedded panel does not write: the host keeps its own`,
    });
  }
  return gaps;
};

const panelProvider = (embed: EmbedOptions): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Providers\\Filament;

use App\\Filament\\CamisPanel\\PanelAvatars;
use Filament\\FontProviders\\LocalFontProvider;
use Filament\\Http\\Middleware\\Authenticate;
use Filament\\Http\\Middleware\\DisableBladeIconComponents;
use Filament\\Http\\Middleware\\DispatchServingFilamentEvent;
use Filament\\Pages\\Dashboard;
use Filament\\Panel;
use Filament\\PanelProvider;

/**
 * The panel camis embeds in this app. Its pages run on the app's own web middleware group (its
 * session, cookies and CSRF check), then, once signed in, on the app's own middleware.
 */
class ${providerClass(embed)} extends PanelProvider
{
    public function panel(Panel $panel): Panel
    {
        return $panel
            ->id(${phpSingleQuoted(embed.panel)})
            ->path(${phpSingleQuoted(embed.panel)})
            ->discoverResources(in: app_path('Filament/Resources'), for: 'App\\\\Filament\\\\Resources')
            ->discoverPages(in: app_path('Filament/Pages'), for: 'App\\\\Filament\\\\Pages')
            ->discoverWidgets(in: app_path('Filament/Widgets'), for: 'App\\\\Filament\\\\Widgets')
            ->pages([Dashboard::class])
            // Nothing is fetched from a third party: Inter if the device has it (else its sans-serif),
            // and initials drawn here rather than by an avatar service.
            ->font('Inter', provider: LocalFontProvider::class)
            ->defaultAvatarProvider(PanelAvatars::class)
            ->middleware([
                'web',
                DisableBladeIconComponents::class,
                DispatchServingFilamentEvent::class,
            ])
            // Persistent: Livewire's own requests from an open page (an action, a poll) pass the
            // app's checks too, so an account deactivated meanwhile can do nothing more.
            ->authMiddleware([
                Authenticate::class,${embed.middleware.map((alias) => `\n                ${phpSingleQuoted(alias)},`).join("")}
            ], isPersistent: true);
    }
}
`;

const panelRole = (embed: EmbedOptions): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use BackedEnum;
use Illuminate\\Contracts\\Auth\\Authenticatable;
use Illuminate\\Database\\Eloquent\\Model;

/** The role a user of this app holds, by its name, as the panel's roles name it. */
final class PanelRole
{
    public static function of(?Authenticatable $user): ?string
    {
        if (! $user instanceof Model) {
            return null;
        }
        $role = $user->getAttribute(${phpSingleQuoted(embed.roleAttribute)});
        if ($role instanceof BackedEnum) {
            return (string) $role->value;
        }

        return is_string($role) ? $role : null;
    }
}
`;

const panelAccess = (embed: EmbedOptions, roles: readonly Role[]): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel;

use Filament\\Panel;

/**
 * Who may open the panel: a user holding a role marked admin. The app's User uses this trait and
 * implements Filament's FilamentUser, without which Filament lets nobody in outside local.
 */
trait PanelAccess
{
    public function canAccessPanel(Panel $panel): bool
    {
        return $panel->getId() === ${phpSingleQuoted(embed.panel)}
            && in_array(PanelRole::of($this), [${adminRoles(roles).map(phpSingleQuoted).join(", ")}], true);
    }
}
`;

/** The panel's files out of everything the app generator wrote, and what the host does by hand. */
export const embedFiles = (
  files: readonly GeneratedFile[],
  embed: EmbedOptions,
  roles: readonly Role[],
  /** The IR's own admin pages and widgets, beside which an app's built-in pages are left out. */
  pages: readonly GeneratedFile[] = [],
): { files: GeneratedFile[]; notices: string[] } => {
  const provider = `App\\Providers\\Filament\\${providerClass(embed)}`;
  return {
    files: [
      ...files.filter((f) => PANEL_FILE.test(f.path)),
      ...pages,
      { path: panelProviderPath(embed), content: panelProvider(embed) },
      { path: PANEL_ROLE_PATH, content: panelRole(embed) },
      {
        path: PANEL_AVATARS_PATH,
        content: runtimePhp(new URL(`./php/${PANEL_AVATARS_PATH}`, import.meta.url)),
      },
      { path: PANEL_ACCESS_PATH, content: panelAccess(embed, roles) },
    ],
    notices: [
      `register ${provider} in bootstrap/providers.php`,
      "make App\\Models\\User implement Filament\\Models\\Contracts\\FilamentUser and use App\\Filament\\CamisPanel\\PanelAccess: without them Filament lets nobody into the panel outside the local environment",
      "require filament/filament ^5.0 and run php artisan filament:assets on every deploy, which publishes the panel's scripts and styles into public/",
      "the policies in app/Policies are Laravel's policies for their models everywhere in the app, not only in the panel: check nothing else authorizes those models through Gate",
      `the panel has no sign-in page of its own: a guest at /${embed.panel} is sent to the app's login route`,
    ],
  };
};
