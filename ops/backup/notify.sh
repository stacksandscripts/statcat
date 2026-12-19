#!/bin/sh
# Sends one email. The body is read from standard input.
#
# Usage: ops/backup/notify.sh "<subject>" < body
#
# Shared by every message the backup jobs send: a failed unit (alert.sh), a
# finished backup-drive snapshot, and the reminder when the drive has not been
# connected for over a week.
#
# Sends through msmtp, a sendmail-compatible client with no daemon and no
# queue — appropriate for a machine that sends a handful of messages a month.
# The credentials live in ops/mail/msmtp.conf, ignored by Git. Deliberately not
# in ops/secrets/: the database container mounts that directory, and the mail
# password has no business inside it. See msmtp.conf.example.
#
# This must not fail loudly. It is often running because something already went
# wrong, and a failure here would only obscure that. It says what it could not
# do and exits zero.

set -u

SUBJECT="${1:?usage: notify.sh <subject> < body}"
CONFIG="${MSMTP_CONFIG:-/opt/statcat/ops/mail/msmtp.conf}"
# Who is told: this install's owner. Each install writes the address to
# ops/mail/alert-email, beside msmtp.conf and ignored by Git, so no address is
# ever committed. ALERT_EMAIL overrides it.
TO_FILE="${ALERT_EMAIL_FILE:-$(dirname "$CONFIG")/alert-email}"
TO="${ALERT_EMAIL:-}"
if [ -z "$TO" ] && [ -r "$TO_FILE" ]; then
  TO=$(head -n 1 "$TO_FILE" | tr -d '[:space:]')
fi
HOST=$(hostname 2>/dev/null || echo statcat)

if [ -z "$TO" ]; then
  echo "notify: no recipient (set ALERT_EMAIL or write $TO_FILE); cannot send \"$SUBJECT\"" >&2
  exit 0
fi

if [ ! -r "$CONFIG" ]; then
  echo "notify: $CONFIG is missing or unreadable; cannot send \"$SUBJECT\"" >&2
  exit 0
fi

if ! command -v msmtp >/dev/null 2>&1; then
  echo "notify: msmtp is not installed; cannot send \"$SUBJECT\"" >&2
  exit 0
fi

{
  printf 'To: %s\n' "$TO"
  printf 'Subject: [Statcat] %s (%s)\n' "$SUBJECT" "$HOST"
  printf 'Content-Type: text/plain; charset=utf-8\n'
  printf '\n'
  cat
} | msmtp --file="$CONFIG" --read-recipients \
  || echo "notify: msmtp could not send \"$SUBJECT\"" >&2

exit 0
