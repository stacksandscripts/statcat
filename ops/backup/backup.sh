#!/bin/sh
# Takes a backup to Backblaze and records the outcome.
#
# Usage: ops/backup/backup.sh [type]
#   type  full (the default) | diff | incr
#
# Backblaze is pgBackRest's only repository. It receives every WAL segment as
# it closes — at least every fifteen minutes — and this weekly full backup, so
# it is the copy that restores to within fifteen minutes of a loss. The backup
# drive is not a pgBackRest repository at all: it is meant to be unplugged, and
# pgBackRest archives to every repository it knows, so a drive that is away
# most of the week would fail archiving most of the week. The drive gets its own
# self-contained snapshots from snapshot.sh instead.
#
# Every run writes a row to backup_runs whether it succeeds or fails, because
# the dashboard reads that table to show how old the newest backup is. An alert
# can only fire when something runs and fails; a run that never happened is
# invisible unless its absence is visible somewhere, and that is the point of
# recording the attempt rather than only the success.
#
# Nothing is ever deleted here. pgBackRest expires only as the final step of a
# successful backup, never on a timer, and retention is set to ten years of
# weekly fulls, so in practice nothing expires at all.

set -eu

TYPE="${1:-full}"
STANZA=statcat
COMPOSE="docker compose"
DB_USER="${POSTGRES_USER:-statcat_owner}"
DB_NAME="${POSTGRES_DB:-statcat}"
# The application's number for Backblaze in backup_runs; the backup drive is 1.
RECORDED_AS=2

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
# Only the first line: psql prints the command tag ("INSERT 0 1") as well as any
# RETURNING row, and without this the two get concatenated into a bad id.
# `sed -n 1p`, not `head -n 1`: head exits after one line, and when the tag
# arrives after that, `docker compose exec` fails writing it (exit 255). Under
# pipefail that killed the snapshot before it began; CI's drill hit it.
sql() { $COMPOSE exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" | sed -n 1p | tr -d '[:space:]'; }

RUN_ID=$(sql "INSERT INTO backup_runs (repo, kind, status) VALUES ($RECORDED_AS, '$TYPE', 'running') RETURNING id")
say "backup run $RUN_ID: Backblaze ${TYPE}"

finish() {
  status="$1"
  detail=$(printf '%s' "$2" | tr -d "'" | cut -c1-2000)
  sql "UPDATE backup_runs SET status='$status', finished_at=now(), detail='$detail' WHERE id=$RUN_ID" >/dev/null
}

# Without the Backblaze block in credentials.conf, pgBackRest's repository falls
# back to a directory inside the database container. A backup there would
# succeed, be recorded as a Backblaze backup, and vanish with the container.
if ! $COMPOSE exec -T -u postgres db \
      grep -q '^repo1-type=s3' /etc/pgbackrest/conf.d/credentials.conf 2>/dev/null; then
  say "FAILED: Backblaze is not configured in ops/secrets/credentials.conf"
  finish failed "Backblaze is not configured in credentials.conf; nothing was backed up"
  exit 1
fi

if ! OUTPUT=$($COMPOSE exec -T -u postgres db pgbackrest \
      --stanza="$STANZA" --type="$TYPE" backup 2>&1); then
  say "FAILED"
  printf '%s\n' "$OUTPUT" | tail -20
  finish failed "$(printf '%s' "$OUTPUT" | grep -E 'ERROR' | head -3 | tr '\n' ' ')"
  exit 1
fi

LABEL=$(printf '%s' "$OUTPUT" | grep -o 'new backup label = [^ ]*' | tail -1 | awk '{print $NF}')
say "succeeded: ${LABEL:-unknown}"
finish succeeded "label ${LABEL:-unknown}"

# How much space Backblaze holds, for the Backups page. Measured here, once a
# week, because it means listing the whole repository, and the backup is
# already talking to Backblaze. A backup that worked stays recorded as having
# worked even if measuring it does not: each step is allowed to fail alone.
#
# What this backup added to the repository (its "repository delta", after
# compression and deduplication) is its size on the Recent runs list.
pgbr_json() { $COMPOSE exec -T -u postgres db pgbackrest --stanza="$STANZA" --output=json "$@"; }
if [ -n "${LABEL:-}" ]; then
  ADDED=$(pgbr_json --set="$LABEL" info 2>/dev/null \
            | grep -o '"repository":{[^}]*}' | sed -n 1p \
            | grep -o '"delta":[0-9]*' | grep -o '[0-9]*$' || true)
  if [ -n "$ADDED" ]; then
    sql "UPDATE backup_runs SET size_bytes=$ADDED WHERE id=$RUN_ID" >/dev/null || true
  fi
fi
# Everything stored: every backup and every WAL segment. grep, not jq, because
# jq is not on every install machine; each file's entry carries one "size".
STORED=$(pgbr_json --recurse repo-ls 2>/dev/null \
           | grep -o '"size":[0-9]*' | awk -F: '{s += $2} END {if (NR) printf "%.0f", s}' || true)
if [ -n "$STORED" ]; then
  sql "INSERT INTO storage_samples (place, used_bytes) VALUES ('backblaze', $STORED)" >/dev/null || true
  say "Backblaze holds $STORED bytes"
else
  say "could not measure what Backblaze holds; the backup itself succeeded"
fi
