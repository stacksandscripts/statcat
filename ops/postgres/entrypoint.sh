#!/bin/sh
# Wraps the official PostgreSQL entrypoint to stage pgBackRest credentials.
#
# The secrets file on the host is owned by whoever administers the machine and
# is not world-readable. pgBackRest, however, runs as the postgres user inside
# this container — PostgreSQL itself invokes archive_command — and a bind mount
# carries the host's ownership through, so postgres could not read it.
#
# Rather than requiring the host file to be chgrp'd to the container's numeric
# postgres gid, which needs root on the host and silently breaks whenever the
# file is recreated, the file is copied here into a location owned by postgres.
# This runs as root, before the official entrypoint drops privileges.
#
# Only credentials.conf is staged, by name. This used to copy every *.conf in the
# directory, and the runbook told operators to keep the mail alert credentials
# beside it — so msmtp.conf would have been fed to pgBackRest, which cannot parse
# it (breaking every pgBackRest command, archive_command included, until pg_wal
# filled the disk), and handed a Gmail app password to the database container.
# Mail credentials now live in ops/mail/, which this container never mounts.
#
# Consequence worth knowing: the copy happens at startup, so editing the
# credentials on the host requires a container restart to take effect.
set -e

SECRETS_DIR=/run/pgbackrest-secrets
CONF_D=/etc/pgbackrest/conf.d
CREDENTIALS="$SECRETS_DIR/credentials.conf"

if [ -d "$SECRETS_DIR" ]; then
  mkdir -p "$CONF_D"
  if [ -f "$CREDENTIALS" ]; then
    install -o postgres -g postgres -m 600 "$CREDENTIALS" "$CONF_D/credentials.conf"
    echo "pgbackrest: staged credentials.conf from $SECRETS_DIR"
  else
    # Not fatal: the database is more useful running than refusing to start,
    # and saying so is more useful than silence. Backups will fail loudly.
    echo "pgbackrest: no credentials.conf in $SECRETS_DIR; encrypted backups unavailable" >&2
  fi
  for other in "$SECRETS_DIR"/*; do
    [ -e "$other" ] || continue
    [ "$other" = "$CREDENTIALS" ] && continue
    echo "pgbackrest: ignoring $(basename "$other"); only credentials.conf is used" >&2
  done
fi

exec docker-entrypoint.sh "$@"
