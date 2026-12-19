#!/bin/sh
# Emails the outcome of a failed unit.
#
# Usage: ops/backup/alert.sh <unit-name>
#
# Called by statcat-alert@.service through OnFailure.
#
# Mail goes through notify.sh, which holds the msmtp details.
#
# This script must not fail loudly: it runs because something already went
# wrong, and a failure here would only obscure that. It exits zero.

set -u

UNIT="${1:-unknown unit}"
HERE=$(dirname "$0")

# The last lines of the unit's own journal say more than any message this script
# could compose, so they are the body.
LOG=$(journalctl --unit "$UNIT" --lines 40 --no-pager 2>/dev/null \
      || echo "(journal unavailable)")

# The most recent recorded attempts, which say whether the other repository
# also failed or only this one did.
RUNS=$(cd /opt/statcat && docker compose exec -T db \
        psql -U "${POSTGRES_USER:-statcat_owner}" -d "${POSTGRES_DB:-statcat}" \
        -c "SELECT id, repo, kind, status, started_at, finished_at, left(coalesce(detail,''), 120) AS detail
            FROM backup_runs ORDER BY id DESC LIMIT 8" 2>/dev/null \
      || echo "(could not read backup_runs)")

{
  printf '%s failed at %s.\n\n' "$UNIT" "$(date -u +'%Y-%m-%d %H:%M:%SZ')"
  printf 'What to do: ops/BACKUP.md, section "When a backup fails".\n'
  printf 'The short version: the other copy may still be good, and nothing is\n'
  printf 'ever deleted until a new backup has been stored.\n\n'
  printf -- '--- recent backup runs ---\n%s\n\n' "$RUNS"
  printf -- '--- journal ---\n%s\n' "$LOG"
} | "$HERE/notify.sh" "$UNIT failed"

exit 0
