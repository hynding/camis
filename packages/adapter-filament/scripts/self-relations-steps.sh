#!/usr/bin/env bash
# One project's relations of a type to itself as its author changes them (selfRelationsSteps in the
# self-relations fixture), each built over the one before on a database with rows: every relation
# keeps its links, whatever is declared beside it or in which order, and one renamed starts empty.
# CI's self-relations job runs it on each database, with `migrate` on an app of the Laravel API
# style and with `camis:schema-sync` on one of the Strapi API style (the Laravel one has no such
# command).
# usage: self-relations-steps.sh <absolute app dir> <migrate|schema-sync>
set -euo pipefail

app="$1"
way="$2"
adapter="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
style=()
bring=(migrate --force)
if [ "$way" = schema-sync ]; then
  style=(--style strapi)
  bring=(camis:schema-sync --force)
fi

for step in first inserted swapped removed renamed; do
  (cd "$adapter" && npx tsx scripts/overlay.ts "$app" "${style[@]}" --bundle "self-relations-$step")
  cd "$app"
  [ "$step" != first ] || php artisan migrate:fresh --force
  php artisan "${bring[@]}" | tee "$app/storage/logs/$step.log"
  SELF_RELATIONS_STEP="$step" SELF_RELATIONS_WAY="$way" \
    php artisan tinker --execute="require '$adapter/scripts/php/self-relations-steps.php';" \
    > "$app/storage/logs/$step.check.log"
  cat "$app/storage/logs/$step.check.log"
  grep -q "STEP OK" "$app/storage/logs/$step.check.log"
done
# What the sync takes with a relation that is gone, or has another name, it says.
if [ "$way" = schema-sync ]; then
  grep -q "dropped table source_source_echoes_lnk" "$app/storage/logs/removed.log"
  grep -q "dropped table source_source_kin_lnk" "$app/storage/logs/renamed.log"
fi
echo "SELF RELATIONS STEPS PASS ($way)"
