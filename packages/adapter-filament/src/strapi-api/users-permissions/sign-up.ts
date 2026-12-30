import type { GeneratedFile } from "@camis/adapter-kernel";
import type { SignUp } from "@camis/ir-schema";
import { PHP_MARKER, PHP_TYPE } from "../../hooks/names";
import { phpSingleQuoted } from "../../php-literal";
import { runtimePhp } from "../../runtime-php";

const STATIC_FILES = [
  "app/Support/CamisSignUp.php",
  "app/Support/CamisSignUpRequest.php",
  "app/Support/CamisSignUpRefused.php",
  "app/Support/CamisSignUpStop.php",
];

const fieldsDoc = (screen: SignUp): string =>
  (screen.fields ?? []).length === 0
    ? "     * It reads no field beside the sign-up's own.\n"
    : `     * Reads, each absent unless the visitor sent it: ${(screen.fields ?? [])
        .map((f) => `${f.name} (${PHP_TYPE[f.type]})`)
        .join(", ")}.\n`;

const rolesDoc = (screen: SignUp): string =>
  screen.roles === undefined
    ? "     * Return null: the new account takes the default role.\n"
    : `     * Return one of ${screen.roles.map((r) => `'${r}'`).join(", ")} for the new account's role, or null for the default role.\n`;

const contract = (screen: SignUp): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Hooks\\Contracts;

use App\\Support\\CamisSignUpRequest;

interface ${screen.hook}Hook
{
    /**
     * Sees each sign-up, by password (POST /api/auth/local/register) or a provider's first sign-in
     * (POST /api/auth/:provider/sign-up), before any account is made: throw CamisSignUpRefused with
     * the visitor's message to refuse it, which leaves nothing behind (with a field it points at
     * that field; forbidden, it is a 403).
${fieldsDoc(screen)}${rolesDoc(screen)}     */
    public function screen(CamisSignUpRequest $signUp): ?string;
}
`;

const stub = (screen: SignUp): string => `<?php

declare(strict_types=1);

namespace App\\Hooks;

use App\\Hooks\\Contracts\\${screen.hook}Hook;
use App\\Support\\CamisSignUpRequest;

// Ring 2 sign-up screen — hand-written. camis seeds this once and never overwrites it.
final class ${screen.hook} implements ${screen.hook}Hook
{
    public function screen(CamisSignUpRequest $signUp): ?string
    {
        // TODO: refuse with \\App\\Support\\CamisSignUpRefused, or choose the account's role.
        return null;
    }
}
`;

/**
 * The screen's support classes, which the sign-up routes call whether or not the project screens
 * sign-ups, and its contract and seeded hook where it does.
 */
export const signUpFiles = (screen: SignUp | undefined): GeneratedFile[] => [
  ...STATIC_FILES.map((path) => ({
    path,
    content: runtimePhp(new URL(`./php/${path}`, import.meta.url)),
  })),
  ...(screen === undefined
    ? []
    : [
        { path: `app/Hooks/Contracts/${screen.hook}Hook.php`, content: contract(screen) },
        { path: `app/Hooks/${screen.hook}.php`, content: stub(screen), mode: "seed" as const },
      ]),
];

/** config/camis.php's sign_up key, read by CamisSignUp: absent, no sign-up is screened. */
export const signUpConfigKeys = (screen: SignUp | undefined): string =>
  screen === undefined
    ? ""
    : `

    // accounts.signUp: the hook that sees each sign-up before any account is made, the fields it
    // reads (by type; never stored) and the roles it may give.
    'sign_up' => [
        'hook' => \\App\\Hooks\\${screen.hook}::class,
        'fields' => [${(screen.fields ?? []).map((f) => `${phpSingleQuoted(f.name)} => ${phpSingleQuoted(f.type)}`).join(", ")}],
        'roles' => [${(screen.roles ?? []).map(phpSingleQuoted).join(", ")}],
    ],`;
