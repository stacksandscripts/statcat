#!/bin/bash
# The backup and restore drill: runs ops/BACKUP.md's restore commands for real.
#
#   STATCAT_DRILL=1 tests/drill/backup-restore.sh
#
# CI runs this in its "Backup and restore drill" job. Nothing else proved the
# restore commands in ops/BACKUP.md: the weekly restore test restores into a
# scratch directory inside the running container, so the commands an owner
# types on the worst day had never run. Two of them could not have worked: the
# container was started with `-u postgres`, which stops in the entrypoint
# before pgBackRest runs, and the new-machine restore pointed pgBackRest at a
# data directory that does not exist on a new volume.
#
# It runs on the development compose file under its own project name, so its
# containers and volumes are its own. pgBackRest's repository is the local
# volume that file declares, standing in for Backblaze. In order:
#
#   1. a new database, migrated, with the stanza created as section 2 says;
#   2. invented rows (tests/drill/seed.sql), a full backup, the weekly restore
#      test, a backup-drive snapshot (into a plain directory) and the daily
#      storage check;
#   3. section 8: an entry recorded by mistake, undone by a point-in-time
#      restore to just before it;
#   4. section 9: the database volume removed, as if the machine were gone,
#      and restored from the repository onto a new volume;
#   5. section 9, from the backup drive: a new volume loaded from the snapshot.
#
# After each restore the figures the restore test compares (ops/backup/figures.sh)
# must match what they were. It generates every password it uses on the spot,
# writes them only to files it removes afterwards, and prints none of them.
set -euo pipefail

if [ "${STATCAT_DRILL:-}" != 1 ]; then
  echo "backup-restore.sh: set STATCAT_DRILL=1 to run the drill. It writes .env and" >&2
  echo "ops/secrets/credentials.conf in this checkout and removes them afterwards." >&2
  exit 64
fi

cd "$(dirname "$0")/../.."

say() { printf '\n==> %s\n' "$*"; }
fail() {
  printf 'DRILL FAILED: %s\n' "$*" >&2
  exit 1
}

[ ! -e .env ] || fail ".env already exists here; run the drill in a clean checkout."
[ ! -e ops/secrets/credentials.conf ] || fail "ops/secrets/credentials.conf already exists here."

export COMPOSE_FILE=compose.yaml COMPOSE_PROJECT_NAME=statcat-drill
readonly DB_VOLUME=statcat-drill_db_data
DRIVE=$(mktemp -d)

# Called from the EXIT trap, which shellcheck cannot follow.
# shellcheck disable=SC2317,SC2329
cleanup() {
  if [ "${KEEP_STACK:-0}" != 1 ]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -f .env ops/secrets/credentials.conf
  rm -rf "$DRIVE"
}
trap cleanup EXIT

# shellcheck source=../../ops/backup/figures.sh
. ops/backup/figures.sh

# The drill's rows are dated in 2197. An install refuses a date more than a few
# days ahead (SC040), so the drill's own psql sessions lift that limit.
FAR_DATES='-c statcat.entry_days_ahead=99999'
psql_q() { docker compose exec -T -e PGOPTIONS="$FAR_DATES" db psql -U statcat_owner -d statcat -v ON_ERROR_STOP=1 -tAc "$1" | tr -d '[:space:]'; }
figures() { psql_q "SELECT $FIGURES"; }

expect_figures() {
  local want=$1 what=$2 got
  got=$(figures)
  echo "expected: $want"
  echo "restored: $got"
  [ "$got" = "$want" ] || fail "$what: the figures do not match."
  echo "PASS: $what"
}

# Recovery has to end before a restored database is the one to compare.
wait_promoted() {
  for _ in $(seq 1 60); do
    [ "$(psql_q 'SELECT pg_is_in_recovery()' 2>/dev/null || true)" = f ] && return 0
    sleep 2
  done
  fail "the restored database was still in recovery after two minutes."
}

# Closes the current WAL segment and waits until it is in the repository, so a
# restore of "everything" includes the last entry. The flushed message is one WAL
# record, so the position is never on a segment boundary, where
# pg_walfile_name() names the next, empty segment (as in restore-test.sh).
wait_archived() {
  local wal
  psql_q "SELECT pg_logical_emit_message(false, 'statcat-drill', 'position', true)" >/dev/null
  wal=$(psql_q 'SELECT pg_walfile_name(pg_current_wal_lsn())')
  psql_q 'SELECT pg_switch_wal()' >/dev/null
  for _ in $(seq 1 60); do
    [ "$(psql_q "SELECT coalesce(last_archived_wal, '') >= '$wal' FROM pg_stat_archiver")" = t ] && return 0
    sleep 2
  done
  fail "WAL segment $wal did not reach the repository within two minutes."
}

full_backup() {
  docker compose exec -T -u postgres db pgbackrest --stanza=statcat --type=full backup
}

# --- 1. A new database, with backups configured --------------------------------

say 'Writing .env and credentials.conf with passwords generated for this run'
owner=$(openssl rand -hex 24)
app=$(openssl rand -hex 24)
(
  umask 077
  : >.env
  chmod 600 .env
  cat >>.env <<ENV
POSTGRES_DB=statcat
POSTGRES_USER=statcat_owner
POSTGRES_PASSWORD=$owner
APP_DB_PASSWORD=$app
MIGRATION_DATABASE_URL=postgres://statcat_owner:$owner@127.0.0.1:5432/statcat
DATABASE_URL=postgres://statcat_app:$app@127.0.0.1:5432/statcat
ENV
  mkdir -p ops/secrets
  chmod 700 ops/secrets
  : >ops/secrets/credentials.conf
  chmod 600 ops/secrets/credentials.conf
  printf '[global]\nrepo1-cipher-pass=%s\n' "$(openssl rand -base64 48 | tr -d '\n')" \
    >>ops/secrets/credentials.conf
)
unset owner app

say 'Starting a new database and migrating it'
docker compose up -d --build --wait db
npm run --silent db:migrate

say 'ops/BACKUP.md section 2: create the stanza and check it'
docker compose exec -T -u postgres db pgbackrest --stanza=statcat stanza-create
docker compose exec -T -u postgres db pgbackrest --stanza=statcat check

# --- 2. Invented books, a backup, the restore test and a drive snapshot ---------

say 'Recording invented entries'
docker compose exec -T -e PGOPTIONS="$FAR_DATES" db psql -U statcat_owner -d statcat -v ON_ERROR_STOP=1 -q <tests/drill/seed.sql
SEEDED=$(figures)
echo "figures: $SEEDED"
[ "${SEEDED%%|*}" != "0:0" ] || fail 'the seed recorded no revenue.'

say 'A full backup'
full_backup

say 'The weekly restore test (ops/backup/restore-test.sh)'
ops/backup/restore-test.sh

say 'A backup-drive snapshot (ops/backup/snapshot.sh), into a plain directory'
STATCAT_SNAPSHOT_UNMOUNTED_OK=1 ops/backup/snapshot.sh "$DRIVE"
SNAPSHOT=$(find "$DRIVE/statcat" -name 'statcat-*.dump.enc' | sed -n 1p)
[ -n "$SNAPSHOT" ] || fail 'the snapshot wrote no file.'
SNAPSHOT_FIGURES=$(figures)
[ "$(psql_q "SELECT count(*) FROM storage_samples WHERE place = 'backup_drive' AND used_bytes > 0")" = 1 ] \
  || fail 'the snapshot did not record how full the drive is.'

say 'The daily storage check (ops/backup/storage.sh)'
ops/backup/storage.sh
[ "$(psql_q "SELECT count(DISTINCT place) FROM storage_samples
               WHERE place IN ('database', 'system_disk') AND used_bytes > 0")" = 2 ] \
  || fail 'the storage check did not record the database and the disk.'

# --- 3. Section 8: a mistake undone by a point-in-time restore -----------------

say 'ops/BACKUP.md section 8: an entry recorded by mistake'
BEFORE_MISTAKE=$(figures)
wait_archived
# psql_q strips whitespace, so the space between date and time travels as T.
TARGET=$(psql_q "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US') || '+00'")
TARGET=${TARGET/T/ }
sleep 2
psql_q "INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
          SELECT id, date '2197-02-01', 99999 FROM shops LIMIT 1" >/dev/null
[ "$(figures)" != "$BEFORE_MISTAKE" ] || fail 'the mistaken entry did not change the figures.'
wait_archived

say "Restoring to $TARGET, before the mistake"
docker compose stop db
docker compose run --rm db gosu postgres pgbackrest --stanza=statcat --delta \
  --type=time --target="$TARGET" --target-action=promote restore
docker compose up -d --wait db
wait_promoted
expect_figures "$BEFORE_MISTAKE" 'section 8, the point-in-time restore'
full_backup

# --- 4. Section 9: the machine is gone ------------------------------------------

say 'ops/BACKUP.md section 9: losing the database volume'
psql_q "INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
          SELECT id, date '2197-02-02', 4321 FROM shops LIMIT 1" >/dev/null
LATEST=$(figures)
wait_archived
docker compose down
docker volume rm "$DB_VOLUME" >/dev/null

say 'Restoring from the repository onto a new volume'
# Single quotes on purpose: $PGDATA is the container's, as in the runbook.
# shellcheck disable=SC2016
docker compose run --rm db gosu postgres sh -c \
  'mkdir -p -m 700 "$PGDATA" && pgbackrest --stanza=statcat --delta restore'
docker compose up -d --wait db
wait_promoted
expect_figures "$LATEST" 'section 9, the restore onto a new machine'
npm run --silent db:migrate

# --- 5. Section 9, from the backup drive ---------------------------------------

say 'ops/BACKUP.md section 9: from the backup drive, onto another new volume'
docker compose down
docker volume rm "$DB_VOLUME" >/dev/null
# A database loaded from a dump is a new cluster to pgBackRest: a new
# repository path, as the section says.
printf 'repo1-path=/var/lib/pgbackrest/from-drive\n' >>ops/secrets/credentials.conf
docker compose up -d --wait db
STATCAT_DUMP_PASS=$(sed -n 's/^repo1-cipher-pass=//p' ops/secrets/credentials.conf)
export STATCAT_DUMP_PASS
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:STATCAT_DUMP_PASS \
  -in "$SNAPSHOT" |
  docker compose exec -T db pg_restore -U statcat_owner -d statcat --exit-on-error
unset STATCAT_DUMP_PASS
docker compose exec -T -u postgres db pgbackrest --stanza=statcat stanza-create
docker compose exec -T -u postgres db pgbackrest --stanza=statcat check
expect_figures "$SNAPSHOT_FIGURES" 'section 9, the restore from the backup drive'
npm run --silent db:migrate

say 'The drill passed: every restore in ops/BACKUP.md reproduced its figures.'
