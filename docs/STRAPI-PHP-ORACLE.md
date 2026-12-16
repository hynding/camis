# strapi-php, camis's oracle

camis's Strapi API style is checked against vectors recorded from
[strapi-php](https://github.com/hynding/strapi-php): each `*-vectors.expected.json` under
`packages/adapter-filament/src/strapi-api/__fixtures__/` is what strapi-php answered, and the Filament
boot job checks that camis answers the same. strapi-php keeps moving, so camis records which
strapi-php commit those vectors were last verified against and checks again every day.

## The record

`packages/strapi-php-oracle/strapi-php.json` names the repository, branch and commit, strapi-php's
version at that commit, the day it was verified, the toolchain the replay ran with (PHP, the oracle's
Composer packages, and the newest Laravel 12 and Filament 5 releases that day, which the boot job
installs unpinned) and the suites that passed.

## The daily watch

`.github/workflows/strapi-php-watch.yml` runs at 05:41 UTC (and by hand, with **force** to replay an
unmoved commit):

1. `watch.ts check` compares the record's commit with the branch head. No change, no work.
2. The replay (`scripts/replay.ts`) builds the oracle in the strapi-php checkout and runs every suite in
   `src/suites.ts`, each on a fresh database configured as it was recorded.
3. `watch.ts report` decides:
   - **every suite the record lists passes**: the record moves forward in a pull request that the
     workflow merges itself (the replay was its check), and open watch issues close;
   - **a listed suite differs**: one issue labelled `strapi-php-drift`, updated with a comment when
     strapi-php moves again;
   - **the oracle could not install, boot or run**: one issue labelled `strapi-php-oracle-broken`,
     which says no vector was compared.

A suite that is not in the record yet (a new vector file) and fails is listed as **needs recording**,
never as drift. A suite that passes joins the record at the next bump.

The workflow needs camis's *Settings → Actions → General → Allow GitHub Actions to create and approve
pull requests* turned on to open the bump pull request.

## Handling a `strapi-php-drift` issue

For each suite in the issue, read the diff and decide:

- **Strapi's behaviour changed** (strapi-php followed upstream): re-record the suite against the oracle
  and make camis answer the same, test first, until the Filament boot job is green. Merging that closes
  the issue on the next run.
- **strapi-php is wrong**: fix strapi-php. The next run replays against the fix.

Then add a CHANGELOG entry when generated apps change (and a `camis upgrade` step when a rebuild is not
enough).

## Handling a `strapi-php-oracle-broken` issue

Open the run linked in the issue: its log names the step (composer install, a boot, a helper). Compare
its toolchain with the record's. Fix the oracle (`packages/strapi-php-oracle/scripts`) or strapi-php;
the next run closes the issue.

## Running it locally

```sh
git clone https://github.com/hynding/strapi-php ../strapi-php
pnpm --filter @camis/strapi-php-oracle replay --strapi-php ../strapi-php            # every suite
pnpm --filter @camis/strapi-php-oracle replay --strapi-php ../strapi-php --suites populate,i18n
pnpm --filter @camis/strapi-php-oracle replay --strapi-php ../strapi-php --suites populate --record
```

It needs PHP 8.3 with Composer, Node 22, `openssl` and ports 1337, 2525, 9443 and 9555. Logs go to a
temporary directory named in the output (`--logs <dir>` to choose).

## Adding a suite

A new `*-vectors.json` fails `src/suites.test.ts` until it is in `SUITES` (or in `NOT_REPLAYED` with a
reason). Give it what it was recorded with: `locales`, `userGrants`, `publicGrants`, `tokenActions`,
`archive`, `sql`, `usersPermissions`, `helpers`. A hook step on strapi-php goes through
`scripts/oracle-hook.mjs`, the counterpart of adapter-filament's `strapi-auth-hook.sh`.
