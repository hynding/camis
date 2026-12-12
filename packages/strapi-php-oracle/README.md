# @camis/strapi-php-oracle

Keeps camis's recorded Strapi vectors honest against strapi-php: the record of the strapi-php commit
they were last verified against (`strapi-php.json`), the replay that runs every suite against a
strapi-php checkout (`scripts/replay.ts`), and the daily watch that moves the record forward or opens
an issue (`scripts/watch.ts`, `.github/workflows/strapi-php-watch.yml`).

See [`docs/STRAPI-PHP-ORACLE.md`](../../docs/STRAPI-PHP-ORACLE.md) for how it runs and what to do
with each kind of issue.

`src/` is the pure part (the record, outcome, reports, issue actions, suites, runner output) and is
unit-tested; `scripts/` drives PHP, Composer and the network and runs only in the workflow or by hand.
