#!/bin/sh
# Emails a reminder when the backup drive has not been connected for over a
# week.
#
# Usage: ops/backup/drive-reminder.sh
#
# Run daily by statcat-drive-reminder.timer. The drive is meant to live away
# from the install machine, which means nothing fails when it is forgotten: the snapshot
# simply never starts. This turns that silence into an email.

set -eu

COMPOSE="docker compose"
DB_USER="${POSTGRES_USER:-statcat_owner}"
DB_NAME="${POSTGRES_DB:-statcat}"
HERE=$(cd "$(dirname "$0")" && pwd)

LAST=$($COMPOSE exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAq -v ON_ERROR_STOP=1 \
         <"$HERE/drive-overdue.sql" | tr -d '[:space:]')

if [ -z "$LAST" ]; then
  echo "the backup drive has a snapshot from the last eight days"
  exit 0
fi

if [ "$LAST" = never ]; then
  WHEN="has never had a verified snapshot"
else
  WHEN="has not had a verified snapshot since $LAST"
fi
echo "the backup drive $WHEN; sending a reminder"

{
  printf 'The backup drive %s.\n\n' "$WHEN"
  printf 'Plug it into the install machine. A snapshot is taken and checked automatically,\n'
  printf 'and another email says when the drive is safe to unplug again.\n\n'
  printf 'Backblaze is still backing up every fifteen minutes; this is the copy\n'
  printf 'that does not need the internet. See ops/BACKUP.md, "The backup drive".\n'
} | "$HERE/notify.sh" "Plug in the backup drive"
