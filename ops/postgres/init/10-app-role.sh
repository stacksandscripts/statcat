#!/bin/sh
# Runs once, at database creation, before any migration.
#
# Creates the least-privilege runtime role and sets its password from the
# environment. The password never appears in a migration file, because those
# are committed to Git. Privileges are granted by the baseline migration.
set -eu

if [ -z "${APP_DB_PASSWORD:-}" ]; then
  echo "APP_DB_PASSWORD is not set; refusing to create statcat_app without a password." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'statcat_app') THEN
    CREATE ROLE statcat_app LOGIN;
  END IF;
END;
\$\$;
ALTER ROLE statcat_app WITH PASSWORD '${APP_DB_PASSWORD}';
SQL
