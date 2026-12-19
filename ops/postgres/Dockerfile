# PostgreSQL with pgBackRest.
#
# pgBackRest has to run where the data directory is, because archive_command is
# executed by PostgreSQL itself. That means it belongs in this image rather than
# on the host or in a sidecar.
#
# Pinned to the same major version as the rest of the deployment, and to Alpine
# because that is what the project already runs; pgBackRest is packaged there
# for arm64, so nothing is built from source on the install machine.
#
# Pinned by digest, and pgBackRest to its minor version, so two builds of one
# commit get the same PostgreSQL minor, ICU (and so collation versions) and
# pgBackRest. Install machines never build this: CI builds it per release tag
# and installs pull the signed image, which freezes the patch levels too.
# tests/unit/release-images.test.ts fails on a floating tag. Change the version
# and the digest together.
FROM postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71

# openssl encrypts each backup-drive snapshot with the repository passphrase,
# inside this container, so no copy of the database leaves it in plaintext and
# the passphrase never leaves it at all.
RUN apk add --no-cache 'pgbackrest~2.58' openssl

# pgBackRest's spool and logs, and its repository in development (a volume
# there). In production the repository is Backblaze and nothing is written to
# /var/lib/pgbackrest.
RUN mkdir -p /var/lib/pgbackrest /var/spool/pgbackrest /var/log/pgbackrest \
 && chown -R postgres:postgres /var/lib/pgbackrest /var/spool/pgbackrest /var/log/pgbackrest

# Stages the credentials file into a postgres-owned copy at startup. See the
# script for why a bind mount alone does not work.
COPY entrypoint.sh /usr/local/bin/statcat-entrypoint.sh
RUN chmod +x /usr/local/bin/statcat-entrypoint.sh
ENTRYPOINT ["statcat-entrypoint.sh"]
CMD ["postgres"]
