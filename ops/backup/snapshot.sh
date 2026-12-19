#!/bin/bash
# Writes a verified, encrypted snapshot of the database to the backup drive.
#
# Usage: ops/backup/snapshot.sh <drive mount point>
#
# Started by statcat-snapshot.service when the drive is plugged in. The drive is
# meant to be removed afterwards and kept away from the install machine, so a theft or a
# fire that takes the machine does not take this copy with it. Backblaze holds
# the continuous backups; this is the copy that needs no internet.
#
# What lands on the drive is a custom-format pg_dump, encrypted with the
# repository passphrase. It is self-contained — nothing else is needed to
# restore it, and it loads onto any PostgreSQL version, not only the one the
# install machine runs — and a stolen drive reveals nothing without the passphrase.
#
# A snapshot is recorded as good only after it has been restored. It is
# decrypted into a throwaway database container with no network, and the same
# counts and sums the weekly restore test uses must come back exactly. A
# snapshot that fails that is left as .partial, never under a name that looks
# like a backup.
#
# The drive never enters a container. The dump is streamed out of the database
# container and written here, on the host; the passphrase never leaves the
# database container, because encryption and decryption both happen inside it.
#
# Nothing on the drive is ever deleted. A snapshot of a small install is a few
# megabytes, so the drive holds decades of them; a large one fills a drive in
# time, so how full it is goes to the Backups page and the email.

set -euo pipefail

MOUNT="${1:?usage: snapshot.sh <drive mount point>}"
DIR="$MOUNT/statcat"
COMPOSE="docker compose"
DB_USER="${POSTGRES_USER:-statcat_owner}"
DB_NAME="${POSTGRES_DB:-statcat}"
HERE=$(cd "$(dirname "$0")" && pwd)
# Plugging the drive in twice on the same day takes one snapshot, not two.
SKIP_IF_NEWER_THAN_MINUTES=$((24 * 60))
# Only for exercising this script against a plain directory. In production the
# drive must be a real mount: an unplugged drive leaves its mount point as an
# empty folder on the install machine's own disk, and a snapshot written there would
# report success while sitting beside the database it is meant to outlive.
UNMOUNTED_OK="${STATCAT_SNAPSHOT_UNMOUNTED_OK:-0}"

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

if [ "$UNMOUNTED_OK" != 1 ] && ! mountpoint -q "$MOUNT"; then
  say "FAIL: $MOUNT is not a mounted drive, so nothing was written." >&2
  say "      Writing here would put the backup on the install machine's own disk." >&2
  exit 1
fi

mkdir -p "$DIR"
chmod 700 "$DIR"

RECENT=$(find "$DIR" -maxdepth 1 -name 'statcat-*.dump.enc' -mmin "-$SKIP_IF_NEWER_THAN_MINUTES" | sed -n 1p)
if [ -n "$RECENT" ]; then
  say "this drive already has a snapshot from the last 24 hours: $(basename "$RECENT")"
  say "nothing to do"
  exit 0
fi

# shellcheck source=figures.sh
. "$HERE/figures.sh"

# Only the first line: psql prints the command tag ("INSERT 0 1") as well as any
# RETURNING row, and without this the two get concatenated into a bad id.
# `sed -n 1p`, not `head -n 1`: head exits after one line, and when the tag
# arrives after that, `docker compose exec` fails writing it (exit 255). Under
# pipefail that killed the snapshot before it began; CI's drill hit it.
sql() { $COMPOSE exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" | sed -n 1p | tr -d '[:space:]'; }

# At boot, the drive can be mounted before the database is up, so this waits
# for it — five minutes unless told otherwise.
DB_WAIT_SECONDS="${STATCAT_DB_WAIT_SECONDS:-300}"
waited=0
while [ "$waited" -lt "$DB_WAIT_SECONDS" ]; do
  $COMPOSE exec -T db pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1 && break
  sleep 5
  waited=$((waited + 5))
done
$COMPOSE exec -T db pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILE="statcat-$STAMP.dump.enc"
FINAL="$DIR/$FILE"
PARTIAL="$FINAL.partial"
CHECK="statcat-snapshot-check-$$"
RUN_ID=""
OK=0

# Runs however this script ends. The throwaway container goes, a snapshot that
# never proved itself is left marked as partial, and in production the drive is
# unmounted so that pulling it out cannot interrupt a write.
cleanup() {
  docker rm -f "$CHECK" >/dev/null 2>&1 || true
  if [ "$OK" != 1 ] && [ -n "$RUN_ID" ]; then
    sql "UPDATE backup_runs SET status='failed', finished_at=now(), detail='snapshot failed; see the journal' WHERE id=$RUN_ID AND status='running'" >/dev/null 2>&1 || true
  fi
  if [ "$UNMOUNTED_OK" != 1 ]; then
    sync
    umount "$MOUNT" 2>/dev/null || say "could not unmount $MOUNT; run 'sudo umount $MOUNT' before unplugging" >&2
  fi
}
trap cleanup EXIT

# Recorded as repository 1 in backup_runs, which the Backups page and the
# reminder read. That numbering is the application's; pgBackRest's only
# repository is Backblaze.
RUN_ID=$(sql "INSERT INTO backup_runs (repo, kind, status) VALUES (1, 'snapshot', 'running') RETURNING id")
say "snapshot run $RUN_ID: $FILE"

live_figures() { sql "SELECT $FIGURES"; }

# The dump is one consistent snapshot of the database, but the figures are
# read in separate statements either side of it. If an entry lands in between,
# the before and after disagree and the comparison would mean nothing, so the
# dump is simply taken again. A dump of this size takes seconds.
for attempt in 1 2 3; do
  BEFORE=$(live_figures)
  # Single quotes on purpose: the container's shell expands these, not this one.
  # shellcheck disable=SC2016
  $COMPOSE exec -T -u postgres db sh -c '
    set -eu -o pipefail
    PASS=$(sed -n "s/^repo1-cipher-pass=//p" /etc/pgbackrest/conf.d/credentials.conf 2>/dev/null | head -n 1)
    [ -n "$PASS" ] || { echo "no repo1-cipher-pass available; refusing to write an unencrypted snapshot" >&2; exit 1; }
    export STATCAT_DUMP_PASS="$PASS"
    pg_dump -U "$1" -d "$2" -Fc \
      | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:STATCAT_DUMP_PASS
  ' sh "$DB_USER" "$DB_NAME" >"$PARTIAL"
  chmod 600 "$PARTIAL"
  AFTER=$(live_figures)
  [ "$BEFORE" = "$AFTER" ] && break
  if [ "$attempt" = 3 ]; then
    say "FAIL: entries kept changing while the snapshot was taken; plug the drive in again later" >&2
    exit 1
  fi
  say "entries changed during the dump; taking it again"
done
say "live:     $BEFORE"

# The throwaway database: the same image as the live one, no network at all,
# and its storage removed with it.
IMAGE=$(docker inspect --format '{{.Config.Image}}' "$($COMPOSE ps -q db)")
docker run -d --rm --name "$CHECK" --network none \
  -e POSTGRES_USER="$DB_USER" -e POSTGRES_DB="$DB_NAME" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  "$IMAGE" >/dev/null

# Over loopback, not the socket: the image's first-start setup runs a
# temporary server on the socket only, and restoring into that would race its
# shutdown.
scratch() { docker exec -i "$CHECK" "$@" -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME"; }
for _ in $(seq 1 60); do
  scratch pg_isready -q && break
  sleep 2
done
scratch pg_isready -q
# The schema grants to the application role, so it has to exist for the
# restore to be the same database rather than an approximation of one.
scratch psql -v ON_ERROR_STOP=1 -qc 'CREATE ROLE statcat_app NOLOGIN' >/dev/null

say "restoring the snapshot into a throwaway database"
# Single quotes on purpose: the container's shell expands these, not this one.
# shellcheck disable=SC2016
$COMPOSE exec -T -u postgres db sh -c '
  set -eu
  PASS=$(sed -n "s/^repo1-cipher-pass=//p" /etc/pgbackrest/conf.d/credentials.conf 2>/dev/null | head -n 1)
  [ -n "$PASS" ] || { echo "no repo1-cipher-pass available" >&2; exit 1; }
  export STATCAT_DUMP_PASS="$PASS"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:STATCAT_DUMP_PASS
' <"$PARTIAL" | scratch pg_restore --exit-on-error --no-password

RESTORED=$(scratch psql -tAc "SELECT $FIGURES" | tr -d '[:space:]')
say "restored: $RESTORED"
if [ "$RESTORED" != "$BEFORE" ]; then
  say "FAIL: the restored snapshot does not match the live database" >&2
  exit 1
fi

mv "$PARTIAL" "$FINAL"
sync
SIZE=$(stat -c %s "$FINAL")
USED=$(df --output=pcent "$MOUNT" | tail -n 1 | tr -d ' %')
sql "UPDATE backup_runs SET status='succeeded', finished_at=now(), detail='$FILE, restored and verified', size_bytes=$SIZE WHERE id=$RUN_ID" >/dev/null
OK=1
say "PASS: $FILE ($SIZE bytes) restores and reconciles exactly"

# How full the drive is, for the Backups page, measured while it is still
# mounted. "Used" is Statcat's own snapshots, not whatever else is on the
# drive. A snapshot that worked stays recorded as having worked even if this
# does not.
DRIVE_LOW=f
SNAPSHOTS=$(find "$DIR" -maxdepth 1 -type f -name 'statcat-*.dump*' ! -name '*.partial' -printf '%s\n' \
              | awk '{s += $1} END {printf "%.0f", s}')
# shellcheck disable=SC2046 # two numbers, split on purpose
set -- $(df -P -B1 --output=size,avail "$MOUNT" | tail -n 1)
if [ -n "${1:-}" ] && [ -n "${2:-}" ]; then
  sql "INSERT INTO storage_samples (place, used_bytes, total_bytes, free_bytes)
       VALUES ('backup_drive', $SNAPSHOTS, $1, $2)" >/dev/null || true
  # Nearly full by the same rule as the page: storage_low, with room for one
  # more snapshot of this size.
  DRIVE_LOW=$(sql "SELECT storage_low($1, $2, $SIZE)" || echo f)
fi

# The email is sent after cleanup has unmounted the drive, so "safe to unplug"
# is true when it arrives.
trap - EXIT
cleanup
if [ "$UNMOUNTED_OK" != 1 ] && mountpoint -q "$MOUNT"; then
  UNPLUG="The drive could not be unmounted. Run 'sudo umount $MOUNT' before unplugging it."
else
  UNPLUG="The drive has been unmounted and is safe to unplug. Keep it away from the install machine."
fi
SUBJECT="Backup drive snapshot done"
FULL_NOTE=""
if [ "$DRIVE_LOW" = t ]; then
  SUBJECT="Backup drive snapshot done, drive nearly full"
  FULL_NOTE="The drive is nearly full. Before the next snapshot, replace it with a larger
drive and keep this one: nothing on it is ever deleted. See ops/BACKUP.md,
\"When the disk is nearly full\"."
fi
{
  printf 'A snapshot was written to the backup drive and checked by restoring it.\n\n'
  printf '  File:     %s\n' "$FILE"
  printf '  Size:     %s bytes\n' "$SIZE"
  printf '  Drive:    %s%% full\n\n' "$USED"
  [ -z "$FULL_NOTE" ] || printf '%s\n\n' "$FULL_NOTE"
  printf '%s\n' "$UNPLUG"
} | "$HERE/notify.sh" "$SUBJECT"
