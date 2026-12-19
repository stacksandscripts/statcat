#!/bin/sh
# Restores to a chosen point in time and checks the figures survive it.
#
# A backup nobody has restored is a hope, not a backup. This runs weekly and
# unattended.
#
# It restores to a specific write-ahead log position rather than to the moment
# the last backup finished, which matters for two reasons. It proves the WAL
# replay that the fifteen-minute recovery objective actually depends on, not
# merely that a base backup extracts. And it makes the comparison exact: the
# figures are read at the same LSN the restore targets, so an entry recorded
# while the test runs cannot make it fail.
#
# The live cluster is never touched. The scratch copy listens on no TCP port at
# all and is removed afterwards, pass or fail.
#
# Usage: ops/backup/restore-test.sh
#
# Restores from Backblaze, pgBackRest's only repository. At this shop's size a
# full restore downloads a few megabytes, so proving the offsite copy every
# week costs nothing — and it is the copy the fifteen-minute objective rests
# on. The backup drive's snapshots are proven separately, by snapshot.sh, each
# time one is written.

set -eu

REPO=1
STANZA=statcat
SCRATCH=/tmp/restore-check
PORT=5433
COMPOSE="docker compose"
DB_USER="${POSTGRES_USER:-statcat_owner}"
DB_NAME="${POSTGRES_DB:-statcat}"
ARCHIVE_WAIT_SECONDS=120

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
live_psql() { $COMPOSE exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" | tr -d '[:space:]'; }

# The figures compared, shared with snapshot.sh.
# shellcheck source=figures.sh
. "$(dirname "$0")/figures.sh"

# Called from the EXIT trap, which shellcheck cannot follow.
# shellcheck disable=SC2317,SC2329
cleanup() {
  $COMPOSE exec -T -u postgres db sh -c \
    "pg_ctl -D $SCRATCH -m immediate stop >/dev/null 2>&1 || true; rm -rf $SCRATCH" >/dev/null 2>&1 || true
}
trap cleanup EXIT

say "restore test starting against Backblaze"

# One WAL record first, flushed, so the position read below is never exactly on
# a segment boundary. Right after a backup, or on an install with nothing
# recorded since the last segment switch, it is; PostgreSQL 18's
# pg_walfile_name() then names the next, empty segment, which is never
# archived, and the wait below ran out every time. Found by CI's backup and
# restore drill (tests/drill/backup-restore.sh).
live_psql "SELECT pg_logical_emit_message(false, 'statcat-restore-test', 'position', true)" >/dev/null

# A single statement, so the figures come from one snapshot and the position is
# read alongside them. An explicit transaction would print BEGIN and COMMIT into
# the captured output; it also buys nothing here, since one statement already
# sees one consistent snapshot.
SNAPSHOT=$(live_psql "SELECT pg_current_wal_lsn()::text || '~' || ($FIGURES)")
TARGET_LSN="${SNAPSHOT%%~*}"
LIVE="${SNAPSHOT##*~}"
say "target LSN $TARGET_LSN"
say "live:     $LIVE"

# Close the current segment so everything up to the target reaches the archive.
live_psql "SELECT pg_switch_wal();" >/dev/null
say "waiting for the archive to catch up"
waited=0
while [ "$waited" -lt "$ARCHIVE_WAIT_SECONDS" ]; do
  archived=$(live_psql "SELECT coalesce(last_archived_wal,'') FROM pg_stat_archiver;")
  failed=$(live_psql "SELECT failed_count FROM pg_stat_archiver;")
  if [ -n "$archived" ]; then
    pending=$(live_psql "SELECT pg_walfile_name('$TARGET_LSN') > '$archived';")
    [ "$pending" = "f" ] && break
  fi
  sleep 2
  waited=$((waited + 2))
done
if [ "$waited" -ge "$ARCHIVE_WAIT_SECONDS" ]; then
  say "FAIL: the archive did not catch up within ${ARCHIVE_WAIT_SECONDS}s (failed pushes: ${failed:-unknown})"
  exit 1
fi
say "archive caught up after ${waited}s"

say "restoring to $TARGET_LSN in $SCRATCH"
$COMPOSE exec -T -u postgres db sh -c "rm -rf $SCRATCH && mkdir -p $SCRATCH"
$COMPOSE exec -T -u postgres db pgbackrest \
  --stanza="$STANZA" --repo="$REPO" --pg1-path="$SCRATCH" \
  --type=lsn --target="$TARGET_LSN" --target-action=promote \
  --archive-mode=off restore

say "starting the restored cluster on port $PORT"
# -h '' keeps it off TCP entirely: reachable only by unix socket in the
# container, never from the network.
$COMPOSE exec -T -u postgres db sh -c \
  "pg_ctl -D $SCRATCH -o '-p $PORT -h \"\" -k /tmp' -w -t 120 start" >/dev/null

# Recovery has to finish before the figures mean anything.
waited=0
while [ "$waited" -lt 120 ]; do
  state=$($COMPOSE exec -T -u postgres db psql -h /tmp -p "$PORT" -U "$DB_USER" -d "$DB_NAME" \
    -tAc "SELECT pg_is_in_recovery();" 2>/dev/null | tr -d '[:space:]' || true)
  [ "$state" = "f" ] && break
  sleep 2
  waited=$((waited + 2))
done

# -U is required: the OS user is postgres, but no such database role exists.
RESTORED=$($COMPOSE exec -T -u postgres db psql -h /tmp -p "$PORT" -U "$DB_USER" -d "$DB_NAME" \
  -tAc "SELECT $FIGURES" | tr -d '[:space:]')
say "restored: $RESTORED"

if [ "$LIVE" = "$RESTORED" ]; then
  say "PASS: the restored database reconciles exactly with the live one at $TARGET_LSN"
  exit 0
fi

say "FAIL: the restored database does not match"
say "  live:     $LIVE"
say "  restored: $RESTORED"
exit 1
