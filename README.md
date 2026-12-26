<p align="center">
  <img src="public/brand/statcat-logo.png" alt="Statcat" width="240">
</p>

# Statcat

Statcat keeps a small shop's books: what came in, what went out, what is on
the shelf and who owes what. It runs on a machine the business owns, with its
own PostgreSQL database, and holds as many shops as the business has.

It is open source under the [AGPL-3.0](LICENSE), and every feature is free.
There is no licence key, subscription or paid tier.

## What it does

- **Daily takings.** Counter revenue per shop, optionally split into named
  counter lines (with the sales tax in them, or held for others such as
  tips), sales of products by weight, by volume or by count, services and
  other charges, sales from an end-of-day count, and an optional till check.
- **Sales tax.** Rates the owner sets, on invoices, product sales and counter
  takings, with prices that include the tax or have it added on top.
- **Expenses and bills.** Expenses by category, supplier bills paid oldest
  first, repeating bills, staff pay, and money in that is not a sale (owner's
  capital, borrowing, refunds, other income such as rent received).
- **Products and stock.** Product types, sizes and variants, stock per shop,
  transfers between shops, stocktakes and delivery checks.
- **Credit, loans and invoices.** Credit sales and their payments, cash loans
  and repayments, and invoices for business customers.
- **Reports.** Daily to yearly figures on screen, as CSV and as PDF, with a
  profit and loss statement and files for an accountant.
- **Optional extras.** Bank balances through SimpleFIN, and AI access for
  Claude or Codex inside the business's own tailnet, both off until the owner
  sets them up.
- **Books that stay true.** Money is whole cents, nothing is deleted, every
  change is audited by the database, and a correction is a reviewed step with
  a reason.

A fresh install starts empty. There are no shops, accounts, counter lines or
expense categories until the owner creates them.

## How it runs

Each business gets its own install: one Linux machine or VM running Docker.
The app is reachable only over [Tailscale](https://tailscale.com), never on a
public port, and sign-in is local with two-step sign-in for the owner and
administrators. Day-to-day recording and reporting need no outside service or
internet connection. The install only reaches out to look for a newer release
and to download one.

Releases are signed images and a signed bundle, built once in CI. An install
verifies the signatures and never builds anything. Backups go to the
business's own off-site storage and a removable drive.

To install it, follow the [runbook](docs/RUNBOOK.md), which starts with
choosing the machine and ends with the first backup.

## Documentation

The documentation site covers installing Statcat step by step and using
every part of the app, with screenshots. It is built from `docs/site/` and the
runbook by `npm run docs:build` and published to GitHub Pages from `main`, at
<https://stacksandscripts.github.io/statcat/>.

- [Runbook](docs/RUNBOOK.md): installing, deploying a release, setting up a new
  machine and restoring.
- [Backup and recovery](ops/BACKUP.md): what is backed up, where, and how to
  restore.
- [Security posture](ops/SECURITY.md): the perimeter, audit coverage, and the
  risks that are deliberately accepted.
- [Operations assets](ops/README.md): the install, update and backup
  scripts that ship in every release bundle.
- [Project context](docs/PROJECT_CONTEXT.md): the decisions behind Statcat and
  the rules every change keeps.
- [Interface handoff](docs/CODEX_UI_HANDOFF.md): rules for interface-only work.
- [Contributing](CONTRIBUTING.md): how to propose a change.
- [Security policy](SECURITY.md): how to report a vulnerability.

The rest of this page is for people working on the code.

## Requirements

- Node.js 24 or later
- Docker with Compose v2
- Linux arm64 or amd64, or macOS on Apple Silicon. See
  [running on a Mac](docs/LOCAL_DEV_MACOS.md) for the platform-specific setup.

## Getting started

```bash
cp .env.example .env      # then set the passwords (never commit .env)
npm install
docker compose up -d      # PostgreSQL on 127.0.0.1:5432
npm run db:migrate        # create the schema: no shops, accounts or categories
npm run setup -- code     # prints a one-time setup code
npm run dev               # http://127.0.0.1:3300, which opens /welcome
```

With no accounts yet, every page goes to `/welcome`. Type the setup code there,
then name the business, make the owner's account, add the shops and the
starting categories; it is all saved at once and signs you in. The code lasts
24 hours, five wrong tries lock setup for 15 minutes, and running the command
again gives a new code. Setup closes for good once any account exists.

The development stack runs PostgreSQL in Docker and the application on the
host, so edits reload without rebuilding an image.

### Development beside production

An install's production copy listens on port 3000 from `/opt/statcat`. The
development tools keep clear of it (`lib/ports.ts`):

| What               | Port | Database                                                 |
| ------------------ | ---- | -------------------------------------------------------- |
| Production         | 3000 | `statcat`, inside Docker, no host port                   |
| `npm run dev`      | 3300 | `statcat` in the development container, `127.0.0.1:5432` |
| `npm run test:e2e` | 3400 | `statcat_test`, the same container                       |

- `npm run dev`, `npm run start` and `npm run test:e2e` refuse port 3000 and
  refuse to run from `/opt/statcat`.
- The end-to-end suite never reuses a server already on its port. It starts its own.
- Each compose file pins its own project name (`statcat` for production,
  `statcat-dev` for development), so `compose.yaml` can never take over
  production's containers or volumes, wherever it is run from. A development
  database created before the two names differed lives in the volume
  `statcat_db_data`; after this change `docker compose up -d` starts a new,
  empty one in `statcat-dev_db_data`. Migrate it, and remove the old containers
  with `docker compose -p statcat down` only on a machine with no install.
- The development server names its session cookie differently, so signing in
  to it never signs you out of production.

### Accounts, shops and categories

The first account, the owner, is made at `/welcome` (above). Others are added
on the Accounts page, or on the machine rather than in a third-party dashboard:

```bash
npm run user -- create you@example.com owner "Your Name"
```

The password is read from stdin, never from an argument, so it does not reach
shell history. Other commands: `list`, `set-role`, `set-shops`, `reset-link`,
`set-password`, `activate`, `deactivate`, `unlock`. An account made here works
in every shop unless given some with `--shop "<shop name>"` (once per shop);
the owner always works in every shop.

The owner manages shops and their counter lines on the Shops page, and the
business on the Settings page. From the install machine, shops, counter lines
and expense categories can also be added the same way. An install whose
accounts were made here before any shop sends the owner to the Shops page on
sign-in to add one:

```bash
npm run shop -- list
npm run shop -- add "Elm Street"
npm run shop -- add-line "Elm Street" "Front counter"   # optional
npm run shop -- retire "Elm Street"                     # or reactivate
npm run category -- list
npm run category -- add Rent
npm run category -- add Wages --pays-staff
```

Which categories pay staff can also be set in the app, by the owner: at
first-run setup ("Staff pay is filed under") and on an expense category's page
under Lists, until the category has an expense.

Sessions are rows in the local database. Deactivating a user or changing a
password ends their existing sessions immediately.

### Two database roles

The database has a deliberate privilege split, and the application never
connects as the owner:

- **`statcat_owner`** owns the schema and runs migrations
  (`MIGRATION_DATABASE_URL`).
- **`statcat_app`** is the runtime role (`DATABASE_URL`). It holds no `DELETE`
  privilege on any table and cannot write to the audit trail, so the
  no-hard-delete rule holds even if application code is wrong.

The runtime role's password is set by `ops/postgres/init/10-app-role.sh` when
the database is first created, never in a migration file.

## Shops

An install holds any number of shops, created by the owner.

- **Choosing a shop.** The sign-in form asks only for an email address and
  password, so nobody who has not signed in sees the shops' names. An account
  that works at more than one shop is then asked "Which shop are you at?"
  (`/login/shop`), with no default and only its own shops listed; one with a
  single shop goes straight in. The choice belongs to the session, not the
  account, so two phones can be in different shops. Every page, export and
  action works in it.
- **Changing shop is deliberate.** The shop's name in the navigation opens
  `/shop`, which asks for the password again and signs in afresh to the other
  shop; a wrong password counts towards the sign-in lockout.
- **Always in view.** The shop is named beside the business name in the menu,
  and the buttons that add an entry name it ("Record revenue at Elm Street"),
  as does the confirmation ("Saved to Elm Street.").
- **A page left open on another shop cannot save.** Every form carries the shop
  it was opened for, and a save into any other shop is refused with nothing
  written.
- **Kept apart in the database.** Every entry belongs to a shop, and changes by
  id are refused for another shop's rows
  (`tests/integration/shop-isolation.test.ts`). Each shop has its own credit
  buyers; brands, product names, product types and expense categories are shared.
- **Counter lines (optional).** A shop can split its counter revenue into named
  lines, and the day's counter figure is then their sum; reports, the PDF and
  the CSV show each line. A shop with no lines counts one figure.

## Features

Counter revenue, expenses, reports, search and corrections are always on. The
owner switches the rest on or off on the Settings page or at `/welcome`:
Delivery checks, Products & stock, Credit and Loans. A switched-off feature
has no menu link, its pages answer 404, and the database refuses its new
entries. Anything it already recorded stays in reports and search and can
still be corrected.

## Commands

| Command                    | Purpose                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run dev`              | Development server with hot reload.                                                      |
| `npm run build`            | Production build (`output: standalone`), and the AI access downloads.                    |
| `npm run build:bridge`     | Only the AI access downloads (bridge, plugin, skill), into the untracked .bridge folder. |
| `npm start`                | Serves the standalone build, as the container does.                                      |
| `npm run lint`             | ESLint.                                                                                  |
| `npm run lint:fix`         | ESLint, fixing what it can.                                                              |
| `npm run format`           | Rewrite files with Prettier.                                                             |
| `npm run format:check`     | Verify formatting without writing.                                                       |
| `npm run typecheck`        | `tsc --noEmit`.                                                                          |
| `npm test`                 | Unit tests (Vitest). No database required.                                               |
| `npm run test:watch`       | Unit tests, rerun on change.                                                             |
| `npm run test:coverage`    | Unit tests with a coverage report.                                                       |
| `npm run test:db`          | Create and migrate the test database, and write `.env.test`.                             |
| `npm run test:integration` | Schema and constraint tests against the test database.                                   |
| `npm run test:e2e`         | End-to-end tests (Playwright), against the test database.                                |
| `npm run verify`           | Format, lint, types, tests, and build: what CI runs.                                     |
| `npm run db:generate`      | Generate a migration from the Drizzle schema.                                            |
| `npm run db:migrate`       | Apply pending migrations.                                                                |
| `npm run db:studio`        | Browse the development database in Drizzle Studio.                                       |
| `npm run user`             | Create and manage local accounts.                                                        |
| `npm run shop`             | List, add and retire shops, and add counter lines.                                       |
| `npm run category`         | List and add expense categories.                                                         |
| `npm run setup`            | Print a one-time setup code for `/welcome`.                                              |
| `npm run claude-key`       | Make, list and revoke the keys Claude reads the books with.                              |
| `npm run migrations:pin`   | Pin a release's migrations by hash before tagging it.                                    |
| `npm run check:bundle`     | Verify nothing server-only reached the client bundle.                                    |
| `npm run docs:build`       | Build the documentation site for GitHub Pages.                                           |

Reports export as CSV or as a PDF built server-side with pdfkit. It is pure
JavaScript, which matters because the image is cross-built: a headless-browser
renderer would carry a platform-specific binary. The PDFs embed the app's own
fonts from `public/fonts/pdf/` (`lib/pdf/kit.ts`). The report leads with a
summary page and stays a few pages long whatever the range; every day goes in an
optional appendix.

**The database suites run against a database of their own, never the one in
`.env`.** They delete rows, turn off append-only guards and seed accounts, so
they read `.env.test` and refuse to start unless every database URL names a
database ending in `_test` **and** `STATCAT_TEST_DATABASE=1` is set. Set it up
once:

```bash
npm run test:db                 # creates statcat_test and writes .env.test
npx playwright install chromium # before the first end-to-end run
```

The suites create an invented business to work in (`tests/fixtures/business.ts`):
two shops, one with counter lines, and a set of categories. The end-to-end
accounts get a fresh random password on every run; there is no test password in
this repository.

## Branches and releases

| Branch or tag | What it holds                                                             |
| ------------- | ------------------------------------------------------------------------- |
| `development` | Where work lands. Branch off it and open pull requests against it.        |
| `main`        | Releases. The owner merges `development` into it when a release is ready. |
| `vX.Y.Z` tags | Releases, tagged on `main`. Installs deploy tags, never a branch.         |

A pull request merges only after every required check has run and passed. CI
runs in two tiers, to keep the heavy jobs for release candidates. A
pull request into `development` runs the light checks: format, lint, types,
tests and build (with the client-bundle check); dependency scan; migrations
and schema tests; and the upgrade from the latest release. A pull request into
`main` (and every release tag) adds the heavy checks:
end-to-end tests, the ARM64 image build, the install, update and backup-drill
jobs, and the release dry run. On a `development` pull request the heavy jobs
show as skipped. To run them on a branch early, use
`gh workflow run ci.yml --ref <branch>`. Pushing a tag runs the Release workflow, which builds signed
images and a signed release bundle once, in CI. Install machines never build
anything. See [Publish a release](docs/RUNBOOK.md#publish-a-release).

## Layout

```text
app/                 Next.js routes and layouts
components/          reusable presentation components
lib/auth/            passwords, sessions, and authorization
lib/claude/          the AI access service: keys, read tools and drafts
lib/revenue/         recording entries: the day, sales, stock, credit, bills, pay
lib/db/              database client, schema, and queries
lib/reporting/       report aggregates, ranges, CSV and PDF export
lib/setup/           adding shops, lines and categories from the command line
drizzle/             the baseline migration and any after it
scripts/             build, run, and administration helpers
tests/unit/          unit tests
tests/integration/   integration tests
tests/integration/actions/  server actions against the database
tests/e2e/           Playwright end-to-end tests
tests/fixtures/      the invented business and test accounts the suites use
ops/                 deployment, backup, and recovery assets
docs/                project and operating documentation, and the docs site
assistant/           the Claude Code plugin and skill for AI access
.github/             CI and the release workflows
```

## Production

Each customer install runs an unpacked release bundle from `/opt/statcat`:
the bundle's `compose.prod.yaml`, with every image pinned by digest. The
install downloads a release from GitHub's container registry, checks its
signatures with `ops/verify-release`, and updates when the owner chooses
**Update now** in Settings or with `ops/update <release tag>`. It never builds
an image. Its `.env` needs one line development does not,
`COMPOSE_FILE=compose.prod.yaml`, so every `docker compose` command there
targets production rather than the development `compose.yaml`.

Installing, deploying a release, setting up a new machine and restoring are in
[docs/RUNBOOK.md](docs/RUNBOOK.md). Read [ops/BACKUP.md](ops/BACKUP.md) before
the first deployment.

The application publishes to `127.0.0.1:3000` only, and Tailscale Serve on the
host forwards to it. PostgreSQL publishes no port at all and is reachable only
on the internal container network.

## Conventions

- Money is stored and calculated as integer cents. Binary floating point is
  never used to hold or accumulate a monetary value, and parsing refuses rather
  than rounds.
- Business dates are `DATE` values in the business's timezone (Settings;
  `APP_TIMEZONE` is only the default before it is saved), kept separate from
  `TIMESTAMPTZ` event timestamps recorded in UTC. A business open past
  midnight can say what hour its day ends ("The day ends at"), and "today"
  is read from the database function `business_today()`.
- Reporting weeks are ISO weeks, running Monday to Sunday. Reports group daily,
  weekly, monthly, quarterly or yearly.
- The interface is built on one set of design tokens in `app/globals.css`. Dark
  mode restates each token against the dark surface rather than inverting.
- The business name shown in titles, the shell, exports and PDFs comes from one
  helper (`lib/branding.ts`), never from text on a page.
- Tables restack into labelled cards below 640px, driven by the same column
  definitions, so the phone and desktop views cannot disagree.
- Schema changes are made only through reviewed migrations. Edit
  `lib/db/schema.ts`, run `npm run db:generate`, and commit the generated SQL;
  CI fails if the two disagree.
- Business rows are never hard-deleted. Voiding retires a row and keeps its
  history, enforced by a trigger and by withholding `DELETE` from the
  application role.
- Every change to business rows writes an audit row. The application sets
  `app.actor_id` and `app.actor_role` per transaction; a change made outside
  the dashboard is still recorded, with a null actor.
- Entry forms carry a submission key, so a double-click or a retried request
  resolves to the entry the first attempt created rather than duplicating it.
- A recorded entry is shown, not offered for editing. Correcting or voiding it
  is for administrators and the owner only, on the entry's own page
  (`/corrections/<kind>/<id>`): change the figures, give a reason, review the
  before and after, then confirm. `/corrections` lists every correction and
  void in the shop for anyone to read.
- Corrections carry the version the page was opened at. A stale one is refused
  with an explanation rather than overwriting someone else's work.
- A select always includes the record's current value, so saving unchanged
  never changes it.
- `bigint` is parsed to a JavaScript number (see `lib/db/types.ts`). Money in
  cents stays far inside the safe-integer range, and the parser throws rather
  than return a rounded figure.
- Every chart is accompanied by a table carrying the same figures.
- CSV exports lead with their provenance, write money as a plain decimal so a
  spreadsheet parses it as a number, and escape values that would otherwise be
  read as formulas.

## Contributing

Bug reports and pull requests are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) first: it sets out how to propose a change
and the rules every change keeps. Report a security problem privately, as
[SECURITY.md](SECURITY.md) describes.

## License

Statcat is free software, licensed under the
[GNU Affero General Public License, version 3](LICENSE). You may use, study,
change and share it. If you run a changed version for other people to use
over a network, you must offer them its source under the same licence.

The bundled fonts under `public/fonts/` are licensed separately, under the
SIL Open Font License; their licence files sit beside them.
