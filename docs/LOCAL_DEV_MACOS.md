# Running the dashboard on a Mac

The development stack runs PostgreSQL in Docker and the application on the host,
so this works the same on an Apple Silicon MacBook as it does on the install machine.
Nothing in the stack is platform-specific: the database image is
`postgres:18-alpine` with pgBackRest from Alpine's own arm64 package, and no npm
dependency carries a native binary — passwords use Node's built-in `scrypt`, and
the PDF renderer is pure JavaScript.

This file covers what differs on a Mac. The command table and the project
conventions live in the [root README](../README.md).

## Prerequisites

```bash
# Node 24 or later — check with `node -v` before installing anything
brew install nvm && nvm install 24 && nvm use 24

# Docker Desktop provides Compose v2. It must be running before `docker compose`.
brew install --cask docker
```

## First run

```bash
git clone https://github.com/stacksandscripts/statcat.git
cd statcat

cp .env.example .env      # then edit it — see "Passwords" below
npm install
docker compose up -d      # PostgreSQL on 127.0.0.1:5432
npm run db:migrate        # create the schema: no shops, accounts or categories
npm run dev               # http://127.0.0.1:3300
```

Then issue a setup code and open the app. With no accounts yet it goes to
`/welcome`, where the code sets up your owner account, the business and its
shops:

```bash
npm run setup -- code
```

## Passwords: get these right the first time

`.env` carries two roles, and the two connection strings must agree with the two
passwords:

| `.env` key          | Must match                                   |
| ------------------- | -------------------------------------------- |
| `POSTGRES_PASSWORD` | the password inside `MIGRATION_DATABASE_URL` |
| `APP_DB_PASSWORD`   | the password inside `DATABASE_URL`           |

**Both are consumed only when the database is created for the first time.**
`POSTGRES_PASSWORD` is applied by `initdb`, and `APP_DB_PASSWORD` by
`ops/postgres/init/10-app-role.sh`, which Docker runs only against an empty data
directory. Editing either one later changes nothing, and you get an
authentication failure that looks like a wrong password because it is one — the
database still has the old value.

To start over (this destroys the local database and its backup repository, which
on a Mac hold nothing but development data):

```bash
docker compose down -v
docker compose up -d
npm run db:migrate
```

## Two things that look like errors and are not

**`pgbackrest: no credential files in /run/pgbackrest-secrets; offsite
repository unavailable`** — expected on a Mac. `ops/secrets/` is gitignored and
holds the Backblaze B2 keys, so a fresh clone does not have it. Docker creates
the empty directory for the mount, the entrypoint reports the absence and starts
anyway. Offsite backup is an install machine concern; local development does not need it.

**Port 5432 already allocated** — you have a Homebrew PostgreSQL running. Check
and stop it:

```bash
lsof -i :5432
brew services stop postgresql@18   # or whichever version is installed
```

## Tests

```bash
npx playwright install chromium   # once, before the first e2e run
npm test                          # unit; no database needed
npm run test:integration          # needs the compose database running
npm run test:e2e                  # builds and serves the standalone output
npm run verify                    # what CI runs: format, lint, types, unit, build
```

`npm run test:e2e` seeds its own accounts in the test database, with a password
generated for each run and never written down, so they can't be used to sign in
to the development server. Create your own account with `npm run user` instead.

The end-to-end suite records entries through the real UI and leaves synthetic
rows on far-future dates (2096 onwards). They are harmless locally — and on a
Mac they accumulate in a database that never becomes production — but clear them
before importing real history.

## Working across two machines

The repository is the shared state; neither machine is privileged. Branch,
commit and open a pull request against `development` from whichever machine you
are sitting at:

```bash
git checkout development && git pull
git checkout -b your-branch
# work, commit
git push -u origin your-branch
```

Pull before starting on the other machine. What the Mac cannot do is anything
tied to the deployment itself — the production compose stack, Tailscale Serve,
the systemd backup timers and the pgBackRest repositories all live on the
install machine, because they depend on its disks and its network identity.
