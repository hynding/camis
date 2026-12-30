import { basename } from "node:path";
import {
  EMAIL_CHANGE_PER_HOUR_ENV,
  EMAIL_CHANGE_URL_ENV,
  type EmailChangeSettings,
  type GeneratedFile,
} from "@camis/adapter-kernel";
import { EMAIL_CHANGE_ENDPOINTS } from "@camis/ir-schema";
import { PHP_MARKER } from "../../hooks/names";
import { phpSingleQuoted } from "../../php-literal";
import type { ForeignKeyColumn } from "../../relations";
import { runtimePhp } from "../../runtime-php";
import { emitStrapiWebhooks, type WebhooksInput } from "../core/webhooks";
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
const REPLACING_PATH =
  "database/migrations/9999_12_31_000002_replace_earlier_email_changes_table.php";
const PER_HOUR = 5;

/**
 * What takes the waiting changes out of a database, on each server. The migration's record goes
 * too, so that the table is made again, empty, should the project ask for the flow again; and as a
 * migration of the project's own it would drop that one as well.
 */
export const EMAIL_CHANGES_DROPPED = `DROP TABLE email_changes;
DELETE FROM migrations WHERE migration LIKE '%_email_changes_table';`;

/** What a build is told that has the flow no longer, given the paths of the build before it. */
export const emailChangeLeft = (
  before: readonly string[],
  now: readonly string[],
): string | undefined =>
  !before.includes(RUNTIME_PATH) || now.includes(RUNTIME_PATH)
    ? undefined
    : `this build no longer changes accounts' addresses, and leaves the table email_changes as it is, with addresses nobody proved. Before turning accounts.emailChange on again, empty or drop it: a link mailed before would work until it expires, even if its account's password was changed meanwhile. To drop it, once the build is deployed, run on each database:\n${EMAIL_CHANGES_DROPPED}`;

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

const TABLE_CREATED = "        Schema::create('email_changes', ";

/**
 * The migrations of the waiting changes' table: the generated one, which passes over a table that is
 * there already, and the one that replaces such a table (#167).
 */
export const emailChangeMigrations = ({ path, content }: GeneratedFile): GeneratedFile[] => [
  {
    path,
    content: patched(content, [
      [
        TABLE_CREATED,
        `        if (Schema::hasTable('email_changes')) {
            // Made before the project asked for the flow: ${basename(REPLACING_PATH)} replaces it.
            return;
        }
${TABLE_CREATED}`,
      ],
    ]),
  },
  {
    path: REPLACING_PATH,
    content: runtimePhp(new URL(`./php/${REPLACING_PATH}`, import.meta.url)),
  },
];

const PROVIDER_WATCHES =
  "            \\App\\Support\\StrapiAccountCredentials::watch();\n        }\n";

/** The accounts' provider, which gives Laravel's scheduler the sweep of the changes that expired. */
export const authServiceProvider = (php: string): string =>
  patched(php, [
    [
      PROVIDER_WATCHES,
      `${PROVIDER_WATCHES}        \\App\\Support\\CamisEmailChanges::schedule($this->app);\n`,
    ],
  ]);

const SESSIONS_END = `            }
            StrapiSessions::end($user);
`;
const WATCHED = "        User::deleted(static fn (User $user) => StrapiSessions::end($user));\n";

/** The key by which a waiting change goes with its account, with the option or without it again. */
export const goingWithAccount = (keys: readonly ForeignKeyColumn[]): ForeignKeyColumn[] =>
  keys.map((key) =>
    key.column === "owner_id" ? { ...key, onDelete: "->cascadeOnDelete()" } : key,
  );

const WEBHOOK_INFO = "        return ['model' => $modelName, 'uid' => $uid, 'entry' => $entry];\n";

/** The project's webhooks, sent no address that nobody has proved. */
export const webhooks = (input: WebhooksInput, emailChange: boolean): string =>
  emailChange
    ? patched(emitStrapiWebhooks(input), [
        [
          WEBHOOK_INFO,
          `        if ($class === \\App\\Models\\EmailChange::class) {
            // The address nobody has proved is its account's to see.
            unset($entry['newEmail']);
        }

${WEBHOOK_INFO}`,
        ],
      ])
    : emitStrapiWebhooks(input);

/** A waiting change goes with the credentials it was asked with, and is written by no other. */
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
          WATCHED,
          `${WATCHED}        \\App\\Models\\EmailChange::saving(static fn () => CamisEmailChanges::refuseWrite());\n`,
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
provider has no password, so it cannot ask. The old address is told where it can be: one whose
mailbox refuses the notice keeps no account to itself, so the change goes on and the log says so.

The server alone writes a waiting change: an API token, whatever it may do, is answered 403. A
confirmation or an ask the database undoes for another's work (a deadlock) is begun again, up to 8
times; where it stays so the answer is 503, and the link is good still.

Changes that expired are deleted by the next ask, and each day at 03:41 (the app's timezone), since
each holds an address nobody proved. The daily sweep is a task of Laravel's scheduler, beside the
project's own, which its failure neither stops nor delays: it is logged. The scheduler runs only
where something calls it every minute; on a host with cron, add this line, once for the project:

\`\`\`cron
* * * * * cd /path/to/app && php artisan schedule:run >> /dev/null 2>&1
\`\`\`

\`php artisan schedule:list\` shows the task. \`App\\Providers\\CamisAuthServiceProvider\` adds it, so
\`bootstrap/providers.php\` must list that provider.

The first \`php artisan migrate\` of a build with the flow drops a table \`email_changes\` that is there
already, such as one of your own flow, and makes it again, if the table is empty or has the very
columns of this flow. Links waiting in it go, since some that flow had ended could work again:
whoever had asked asks once more. A table with other columns and rows is refused before anything in
it is changed, and the error names the rows and the columns that differ (\`migrate --pretend\` does not
show this). Then copy what you want to keep to a table of another name, empty this one
(\`DELETE FROM email_changes;\`) and run the same command again. \`camis:schema-sync\` does the same.
Undoing the migration brings nothing back.

Without \`accounts.emailChange\` again, the table is left as it is and goes on losing the rows of
accounts deleted, but a change of password no longer ends a waiting change. Before turning it on again,
empty the table or drop it, or a link mailed before works until it expires. The addresses in it were
never proved, so drop it once the build without the flow is deployed, on each database:

\`\`\`sql
${EMAIL_CHANGES_DROPPED}
\`\`\`
`;
