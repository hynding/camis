import {
  EMAIL_CHANGE_PER_HOUR_ENV,
  EMAIL_CHANGE_URL_ENV,
  type EmailChangeSettings,
  type GeneratedFile,
} from "@camis/adapter-kernel";
import { EMAIL_CHANGE_ENDPOINTS } from "@camis/ir-schema";
import { PHP_MARKER } from "../../hooks/names";
import { phpSingleQuoted } from "../../php-literal";
import { runtimePhp } from "../../runtime-php";
import { emitStrapiGraphqlPlugins } from "../graphql/graphql-plugins-runtime";
import { emitStrapiAccountCredentials } from "./users-permissions";

/**
 * An account's change of address by a mailed link (accounts.emailChange, #162). Its type, routes and
 * grants are IR that withEmailChange adds; here is what answers them, and what of the accounts'
 * runtime a project that asks for it has otherwise.
 */

const CONFIG_PATH = "config/camis-email-change.php";
const RUNTIME_PATH = "app/Support/CamisEmailChanges.php";
const MUTATIONS_PATH = "app/GraphQL/CamisEmailChangeMutations.php";
const PER_HOUR = 5;

/** The class that answers each of the flow's endpoints, in place of a handler seeded for a hand. */
export const EMAIL_CHANGE_HANDLERS: ReadonlyMap<string, string> = new Map(
  EMAIL_CHANGE_ENDPOINTS.map(({ name }) => [name, "\\App\\Support\\CamisEmailChanges"]),
);

const config = ({ minutes, mails }: EmailChangeSettings): string => `<?php
${PHP_MARKER}

declare(strict_types=1);

// The change of an account's address by a mailed link (CamisEmailChanges).
return [
    // The page of the site a link opens, to which ?code= and the code are added: https, or http on
    // this machine alone. Without it asking answers 503.
    'url' => env('${EMAIL_CHANGE_URL_ENV}'),
    // The asks and resends of one account an hour, a wrong password among them: a whole number;
    // any other value keeps the default.
    'per_hour' => (static fn (mixed $value): int => is_string($value) && ctype_digit($value) ? (int) $value : ${PER_HOUR})(env('${EMAIL_CHANGE_PER_HOUR_ENV}')),
    // How long a link is good, and the mails' texts, as the IR states them.
    'minutes' => ${minutes},
    'mails' => [
${Object.entries(mails)
  .map(
    ([kind, { subject, text }]) =>
      `        '${kind}' => ['subject' => ${phpSingleQuoted(subject)}, 'text' => ${phpSingleQuoted(text)}],`,
  )
  .join("\n")}
    ],
];
`;

/** What answers the flow's endpoints, and its mutations where GraphQL is served. */
export const emailChangeFiles = (
  settings: EmailChangeSettings,
  graphql: boolean,
): GeneratedFile[] => [
  { path: CONFIG_PATH, content: config(settings) },
  { path: RUNTIME_PATH, content: runtimePhp(new URL(`./php/${RUNTIME_PATH}`, import.meta.url)) },
  ...(graphql
    ? [
        {
          path: MUTATIONS_PATH,
          content: runtimePhp(new URL(`../graphql/php/${MUTATIONS_PATH}`, import.meta.url)),
        },
      ]
    : []),
];

/** The runtime with each line added at its anchor, which must occur exactly once. */
const patched = (php: string, patches: readonly [anchor: string, replacement: string][]): string =>
  patches.reduce((source, [anchor, replacement]) => {
    if (source.split(anchor).length !== 2)
      throw new Error(`the runtime must contain "${anchor.trim()}" exactly once`);
    return source.replace(anchor, () => replacement);
  }, php);

const SESSIONS_END = `            }
            StrapiSessions::end($user);
`;
const ACCOUNT_GOES =
  "        User::deleted(static fn (User $user) => StrapiSessions::end($user));\n";

/** A waiting change goes with the credentials it was asked with, and with the account. */
export const accountCredentials = (emailChange: boolean): string =>
  emailChange
    ? patched(emitStrapiAccountCredentials(), [
        [
          SESSIONS_END,
          `            }
            CamisEmailChanges::forget($user->getKey());
            StrapiSessions::end($user);
`,
        ],
        [
          ACCOUNT_GOES,
          `${ACCOUNT_GOES}        User::deleting(static fn (User $user) => CamisEmailChanges::forget($user->getKey()));\n`,
        ],
      ])
    : emitStrapiAccountCredentials();

const AUTH_ARM = "            'auth' => self::auth($verb, $args, $request),\n";

export const graphqlPlugins = (emailChange: boolean): string =>
  emailChange
    ? patched(emitStrapiGraphqlPlugins(), [
        [
          AUTH_ARM,
          `${AUTH_ARM}            'emailChange' => CamisEmailChangeMutations::answer($verb, $args, $request),\n`,
        ],
      ])
    : emitStrapiGraphqlPlugins();

/** DEPLOY.md's section on it. */
export const emailChangeDeploy = (minutes: number): string => `## Changes of address

An account changes its address by a link mailed to the new one: \`POST /api/account/email-change\`
with \`{ "email", "password" }\` asks for it, \`/resend\` mails another link, and the page the link
opens posts its \`code\` to \`/confirm\` as \`{ "token" }\`, by a button of the reader's rather than as it
loads. \`GET /api/email-changes\` and \`DELETE\` look a waiting change up and cancel it. The change ends
every session of the account.

- \`${EMAIL_CHANGE_URL_ENV}\`: the page of the site a link opens, to which \`?code=\` and the code are
  added. An https address (http on this machine alone), with no query, fragment or credentials.
  Without it asking answers 503.
- \`${EMAIL_CHANGE_PER_HOUR_ENV}\` (${PER_HOUR} unless set): the asks and resends of one account an hour, a wrong
  password among them. Counted in the cache, as the throttle is.
- \`CAMIS_ACCOUNT_MAIL_PER_HOUR\` (3 unless set) bounds the mails to one new address too, whoever asks.
  One over it is skipped and answered as sent, and a link that address has been sent stays good.

After changing either variable, \`php artisan config:cache\`. The mails go through Laravel's mailer
(\`MAIL_*\`), before the answer: one that fails answers 503 and keeps nothing. With \`MAIL_MAILER=log\`,
Laravel's default, the link is in the log and nowhere else, so set a mailer that sends. A link is good
for ${minutes} minutes, once, until the account asks again or its password or address changes. An address
another account has is answered as any other, and mailed a notice. An account made by a sign-in
provider has no password, so it cannot ask.
`;
