#!/bin/sh
# Records how much space the database and this machine's disk use, and emails
# the owner when the disk is nearly full.
#
# Usage: ops/backup/storage.sh
#
# Run daily by statcat-storage.timer. A full disk stops PostgreSQL, and with it
# every backup and the WAL archive, and nothing fails beforehand to say it is
# coming. The Backups page shows what this records; the email reaches the owner
# when nobody is looking at the page.
#
# The disk measured is the one Docker keeps its data on, because that is where
# the database's volume, the release images and the restore test's scratch
# copy all live. "Nearly full" is storage_low in the database (migration 0040),
# the same rule the page uses: under 15% free, or under 5 GiB beyond the room
# the weekly restore test needs for a whole copy of the database.
#
# It sends an email every day the disk stays nearly full, as the drive reminder
# does every day the drive stays away: one email is easy to miss.

set -eu

COMPOSE="docker compose"
DB_USER="${POSTGRES_USER:-statcat_owner}"
DB_NAME="${POSTGRES_DB:-statcat}"
HERE=$(cd "$(dirname "$0")" && pwd)

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
# Only the first line, for the same reason as backup.sh: psql prints a
# command tag after any RETURNING row.
sql() { $COMPOSE exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAq -v ON_ERROR_STOP=1 -c "$1" | sed -n 1p | tr -d '[:space:]'; }

# Overridable only so the drill can measure a directory of its own.
ROOT="${STATCAT_STORAGE_PATH:-$(docker info --format '{{.DockerRootDir}}')}"
[ -d "$ROOT" ] || { say "FAIL: $ROOT is not a directory" >&2; exit 1; }

# Whole bytes, never a rounded "38G": the page and the rule both work in bytes.
# shellcheck disable=SC2046 # three numbers, split on purpose
set -- $(df -P -B1 --output=size,used,avail "$ROOT" | tail -n 1)
TOTAL="$1"
USED="$2"
FREE="$3"
case "$TOTAL$USED$FREE" in
  '' | *[!0-9]*)
    say "FAIL: could not read the size of the disk holding $ROOT" >&2
    exit 1
    ;;
esac

DATABASE=$(sql "SELECT pg_database_size(current_database())")
sql "INSERT INTO storage_samples (place, used_bytes) VALUES ('database', $DATABASE)" >/dev/null
sql "INSERT INTO storage_samples (place, used_bytes, total_bytes, free_bytes)
     VALUES ('system_disk', $USED, $TOTAL, $FREE)" >/dev/null
say "database $DATABASE bytes; disk holding $ROOT: $FREE of $TOTAL bytes free"

LOW=$(sql "SELECT storage_low($TOTAL, $FREE, $DATABASE)")
if [ "$LOW" != t ]; then
  say "the disk has room"
  exit 0
fi

say "the disk is nearly full; emailing the owner"
human() { numfmt --to=iec --suffix=B "$1" 2>/dev/null || printf '%s bytes' "$1"; }
{
  printf 'The disk Statcat runs on is nearly full.\n\n'
  printf '  Free:      %s of %s\n' "$(human "$FREE")" "$(human "$TOTAL")"
  printf '  Database:  %s\n\n' "$(human "$DATABASE")"
  printf 'When it fills, the database stops, and so do the backups and the record\n'
  printf 'of every change. Nothing is lost yet.\n\n'
  printf 'What to do: ops/BACKUP.md, section "When the disk is nearly full".\n'
  printf 'This email comes daily until there is room.\n'
} | "$HERE/notify.sh" "Disk nearly full"
