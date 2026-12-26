# Statcat: project context

What Statcat is, the decisions behind it, and the rules every change keeps.
Read it before starting any work. It changes by pull request only, and
`tests/unit/project-context.test.ts` checks that every repository path it names
exists.

## What it is

A reusable shop dashboard for any small business that sells goods or
services: daily counter revenue (with optional counter lines, tax in the
takings and money held for others such as tips), product sales by weight,
volume or count, services and other charges, sales tax, a daily till check,
expenses, supplier bills and repeating bills, other money in, staff pay,
delivery checks, stock per shop, credit (deferred payments), cash loans,
invoices for business customers, optional bank balances and AI access, and
reports and profit and loss on screen, as CSV and as PDF. It is open source
(AGPL-3.0) with every feature free, and the owner of this repository
installs it for small business customers.

**One install per customer.** Each customer business gets its own install: one
machine or VM, one PostgreSQL database, one `.env`, with as many shops inside it
as the business needs. It is not a hosted multi-tenant app. The security model
is per install (local auth, a least-privilege app role, an audit trail the app
cannot write, database triggers, no published database port, access over
Tailscale only), and each customer's books stay on their own machine, backed up
to their own storage.

Revisit only at roughly 10 to 20 customers, or for customers who cannot host
hardware: first as managed single-tenant (one stack per customer on VMs the
owner runs, same template), and true multi-tenancy only after that, as its own
project.

**Vocabulary.**

- **Install / business:** one customer, one database, one `.env`.
- **Shop:** a location inside a business. Shops are rows an owner creates.
- **Line (optional):** a named part of a shop's counter revenue; a shop's lines
  must add up to the day's figure. A fresh install has none.

**Stack.** Next.js 16 (App Router, `output: standalone`; it has breaking
changes, so read `node_modules/next/dist/docs/` before writing Next code),
React 19, TypeScript, PostgreSQL 18 with Drizzle migrations plus custom SQL,
zod, Vitest, Playwright, pdfkit. Docker Compose for development and
production; images for arm64 and amd64.

## What Statcat is not

It was started from an existing single-client dashboard, but it carries
nothing from that client: no business, shop or line names, categories,
spreadsheet layouts, branding or old identifiers. Nothing in the repository,
its docs, pull requests or ops names that app or its client. Every identifier
uses `statcat`. Anything client-specific becomes a setting or a row an owner
creates in the app, never a seed, default or example in the repository.

## Codebase map

- **Ledger:** integer cents everywhere (`lib/money.ts`), strict parsing that
  refuses rather than rounds; daily revenue, expenses, product sales, credit,
  loans, delivery checks, and products with their types and stock (`lib/revenue/`,
  `lib/products.ts`).
- **Database guarantees:** a baseline migration
  (`drizzle/0000_baseline.sql`, squashed from the development migrations
  before the first release) and those after it (`drizzle/`), holding the
  schema and the custom SQL: audit
  triggers, row versioning, no hard deletes, closed periods, the counter-lines
  sum, salary and payee rules (which categories pay staff is the owner's to
  set and fixed once used, `SC055` and `SC056`; a person's pay terms are the owner's, `SC057`;
  salary names someone who works in the shop, `SC058`; pay kinds and pay periods only on
  an expense that names a person; pay never takes off more than a person owes in advances,
  `SC059`, and advances are the owner's, `SC060`; an issued invoice keeps at least one line,
  `SC062`; a closed entry changes what it points at only to follow a merge), stock that never goes negative, product types
  whose unit is fixed once used, and the
  `SCxxx` error codes that `lib/revenue/errors.ts` turns into sentences.
- **Corrections:** a separate, reviewed step (edit or void, reason, review,
  confirm) with optimistic versioning (`app/corrections/`, `lib/corrections/`).
- **Auth:** local passwords, database sessions, setup tokens, sign-in limits per
  address and per account at an address (`lib/auth/client-address.ts`),
  two-step sign-in with an authenticator app (`lib/auth/two-step.ts`), emailed
  password reset when mail is set up (`lib/auth/password-reset.ts`), roles
  `member`, `admin` and `owner` with capabilities (`lib/auth/authorize.ts`).
- **Shop safety:** every form says which shop it was opened for, and a save into
  any other shop is refused; with more than one shop there is no default
  (`lib/shops/`).
- **Reporting:** aggregates, ranges, CSV and PDF (`lib/reporting/`). Every PDF
  shares one kit (`lib/pdf/`): embedded fonts, a running header, page numbers
  and the business's logo. The report PDF is summary first, compared with the
  same number of days before, and grouped more coarsely for long ranges
  (`lib/reporting/pdf-summary.ts`); Profit and loss has its own PDF and CSV
  (`lib/reporting/profit-csv.ts`), and with more than one shop the owner may
  read it for the whole business, a column per shop and their total
  (`lib/reporting/profit-business.ts`, `/profit?shops=all`; stock moved
  between shops cancels in the total). For the accountant, an administrator or
  the owner downloads each kind of entry in a range as a CSV file, one row
  per entry (`books:export`, `lib/reporting/ledger-export.ts`, served by
  `app/api/exports/[kind]/route.ts`, offered on the Reports page): counter
  revenue, product sales, returns, credit sales and payments, supplier bills,
  other money in,
  loans and repayments, and stock entries, with cost columns only for someone
  who sees cost, and every download recorded (the accounting review,
  2026-12-18).
- **Settings and branding:** one owner-edited `business_settings` row holds
  the name, short name, currency, locale, timezone, grams per ounce, accent,
  logo and which features are on (`lib/settings/`, `app/settings/`); the
  name helpers are in
  `lib/branding.ts`. `APP_TIMEZONE` is only the default before it is saved.
  Statcat's own logo and icons are in `public/brand/`: the first-run page,
  the tab icon until a business logo is uploaded, and a muted "Powered by
  Statcat" line.
- **Shops:** rows the owner adds, renames, recolours, retires and reactivates
  on the Shops page, with each shop's counter lines (`app/shops/`,
  `lib/shops/manage.ts`). A retired shop keeps its history, which can still be
  corrected, but the database refuses new entries (`SC027`); the last trading
  shop cannot be retired (`SC028`); only the owner changes shops and lines
  (`SC029`). Each shop wears one of eight colours stored on its row
  (`lib/shops/tone.ts`). A retired line stays on the days that used it.
- **Who works where:** the owner works in every shop. Anyone else,
  administrators included, works in the shops the owner gives them on the
  Accounts page, or in every shop including ones added later
  (`drizzle/0018_shop_access.sql`, `lib/shops/access.ts`; the owner,
  2026-12-04). Sign-in, the change-shop page and the shell offer only their
  shops (`lib/shops/current.ts`, `lib/shops/sign-in.ts`), and every page reads only the session's
  shop. The database refuses an entry, correction or void in a shop the
  acting account does not work in (`SC050`, on every table with a shop's
  entries; a CI test checks each has the trigger), a session in such a shop
  (`SC051`), and changing an owner's shops or giving one that does not exist
  (`SC052`). Changes go through the owner-only `admin_set_user_shops`; access
  is ended, never deleted, and audited. Stock may be sent to any trading shop.
  Someone kept to some shops sees no cross-shop stock totals and only the
  stock entries of their shops. Accounts that existed before, and accounts
  made with `npm run user` without `--shop`, work in every shop; an account
  added on the Accounts page starts in none and is given its shops at once.
- **First-run setup:** while an install has no accounts, every page goes to
  `/welcome` (`app/welcome/`, `lib/setup/first-run.ts`). The owner types the
  one-time code from `npm run setup -- code` (`scripts/manage-setup.ts`,
  `lib/setup/setup-code.ts`), then one transaction creates their account, the
  business settings, the shops and lines, and the starting categories, and
  signs them in. The Spending step offers generic starter category sets
  (`lib/setup/category-sets.ts`) that only fill the box; nothing is seeded.
  The database holds the rules: the code is
  stored only as a hash the app role cannot read, five wrong codes lock setup
  for 15 minutes, a code lasts 24 hours, and setup refuses once any account
  exists (`SC031`) or the code is no longer good (`SC032`). Accounts with no
  shop yet send the owner to the Shops page (`app/shop/page.tsx`).
- **Bank balances (optional):** the owner can see what each bank account
  holds, read through SimpleFIN Bridge (`app/bank/`, `lib/bank/`, migration
  `drizzle/0035_bank_balances.sql`; 2026-12-16). The owner pastes a setup
  token once; Statcat claims the access URL, seals it with AES-256-GCM under
  `BANK_LINK_KEY` from `.env` (`lib/bank/seal.ts`, written by `ops/bank-key`),
  and the application role cannot select it (`bank_link_access` gives it to
  the owner only). One connection at a time holds every bank and account;
  each balance is kept as it came, accounts can be hidden (off the page and out of the total) or
  given to one shop (or shared by all, the default; the page totals by shop),
  and accounts in another currency are listed but not added in. The owner's alone
  (`bank:read`, `SC074`); a link's access never changes and an ended link is
  never checked again (`SC075`). It needs the internet and nothing in the books
  reads from it: the page shows stored figures and checks again at most once
  an hour, on its own when they are over six hours old. Plaid is not used.
- **AI access (optional):** the owner can let Claude Code, Codex or
  Claude Desktop, on a computer in the business's tailnet, read the books
  through an MCP service that is off by default and answers only on its own
  Tailscale Serve port (the owner, 2026-12-17). Never claude.ai on the web or
  phone, and never Desktop's own connectors: both connect from Anthropic's
  cloud and would need a public address. Each key is made by the owner
  (`lib/claude/keys.ts`, `npm run claude-key`, migration
  `drizzle/0036_claude_keys.sql`), shown once and kept only as a hash the
  application role cannot select (`claude_key_check()` answers for one), and
  reads only its scopes (books, stock, owed, and pay and bank only when named)
  in its shops, or every shop its maker works in. A key expires within 366
  days (90 by default), is revoked with a reason and never deleted, and stops
  when its maker is no longer an active owner. Only the owner makes, renames or
  revokes one (`claude:manage`, `SC076`), on the AI access page
  (`app/ai/page.tsx`; named for no one assistant, the owner, 2026-12-17) or from the command line; what a key reads never changes, a
  revoked key stays revoked, and its shops are chosen when it is made
  (`SC077`). The service is the app's own image started with
  `STATCAT_SURFACE=claude` (`lib/claude/surface.ts`, the `mcp` service in
  `compose.prod.yaml`, profile `claude`, 127.0.0.1:3001); `proxy.ts` keeps it
  to `/mcp` and the liveness probe, and keeps the dashboard off `/mcp`. It is
  stateless MCP over HTTP (`app/mcp/route.ts`): each call builds a server for
  that key with read-only tools (`lib/claude/tools.ts`) that read one of the
  key's shops at a time (no default shop with more than one), shape answers
  by the key's scopes, never name who recorded an entry (pay is read one shop
  at a time; bank balances are the stored ones, never a fresh check, and the
  accounts every shop shares go only to a key that reads every shop;
  `lib/claude/reads.ts`; a day's and a range's read carry what counter
  lines held for others, such as tips, apart from revenue, and the till
  checks), and record every
  call and refusal in `activity_log` (`claude_call`) without a figure. At most
  60 calls a minute per key. Keys only read. A key with the `drafts` scope may
  propose an expense, a correction or a void (`claude_drafts`,
  `drizzle/0037_claude_drafts.sql`, `lib/claude/drafts.ts`): the draft is
  saved, the entry is not. A person with the matching right opens it at
  `/drafts/<id>` (`app/drafts/`) and saves it through the usual flow (an
  expense with the draft's idempotency key; a correction or void through the
  correction screen, filled in), as themselves. The database checks the key,
  its scope and shops, refuses pay and salary, caps a key at 50 open drafts and
  expires them after 48 hours (SC079), and keeps a draft's proposal fixed and
  its closing to the person signed in (SC078). A proposal is checked when it
  is made with the form's own rules (`lib/corrections/parse.ts`, which the
  correction action saves through too), and the database refuses an expense
  dated past the entry limit or a correction into a pay category
  (`drizzle/0038_draft_checks.sql`). A drafted expense and its draft's
  closing are one transaction (`confirmExpenseDraft`), and only people who
  work in a draft's shop can open it (`getDraftFor`). Claude Desktop, and any
  app that only starts a local program, use the bridge (`bridge/`): a small
  stdio MCP server, bundled by `scripts/build-bridge.ts` during `npm run
build` into the untracked .bridge folder as statcat-bridge.mjs and the
  Claude Desktop extension statcat.mcpb, that lists the service's tools and passes each call
  on with the key, deciding nothing itself. The owner downloads both from the
  AI access page. The service sends every assistant short core rules as its
  MCP instructions (`lib/claude/guide.ts`: overview first, cents, one shop,
  drafts wait for a person). The longer guide is the optional skill in
  `assistant/` (`assistant/skills/statcat/SKILL.md`), which is also a
  Claude Code plugin that sets up the connection; the build packs it as
  statcat-plugin.zip and statcat-skill.zip (for Claude Desktop and Codex)
  beside the bridge. A new tool must be named in the skill (a test checks
  it). Steps are in `docs/RUNBOOK.md` ("AI access").
- **Feature switches:** the owner switches Delivery checks, Products & stock, Credit
  and Loans on or off, on Settings or at `/welcome`. A
  switched-off feature has no menu link, its pages answer 404
  (`lib/features.ts`), and the database refuses its new entries (`SC033`);
  what it recorded stays in reports and search and can still be corrected.
  Credit and Delivery checks need Products & stock (`SC034`), and Credit and Loans stay
  on while money is owed on them (`SC035`). Counter revenue, expenses, reports, search
  and corrections are always on.
- **Open source, every feature free:** Statcat is licensed under AGPL-3.0
  (`LICENSE`), and nothing in the app or the database asks about a licence or
  a subscription. Credit, loans and billed invoices are features like any
  other, governed only by their switches in Settings (`SC033`). The owner
  sells installs, not features (the owner, 2026-12-15). Migration 0034 removed the
  paid locks (`SC048`, retired and never reused), the licence tables and the
  install id; the licence service, enrolment and the AWS registry went with
  them. `tests/integration/free-features.test.ts` proves a fresh install
  records all three, and `tests/unit/no-licensing.test.ts` keeps licensing
  from coming back. Contributing rules are in `CONTRIBUTING.md`, and how to
  report a vulnerability in `SECURITY.md`.
- **Setup from the command line:** `npm run user` (with `--shop <name>` on
  create, and `set-shops`), `npm run shop` (list, add,
  add-line, retire, reactivate) and `npm run category` (`scripts/`,
  `lib/setup/business-admin.ts`), for the install machine and for installs set
  up before `/welcome` existed.
- **Guards:** `lib/ports.ts` refuses dev, start and e2e on the production port
  or from the production path; the test suites refuse any database whose name
  doesn't end in `_test` (`tests/test-database.ts`); the client-bundle check
  (`scripts/check-client-bundle.ts`); CI's schema-matches-migrations check.
- **UI system:** design tokens in `app/globals.css`, the app shell, nav icons
  (`components/nav-link.tsx`), light and dark themes, and the conventions in
  `docs/CODEX_UI_HANDOFF.md`.
- **Test fixture:** the invented business every suite works in
  (`tests/fixtures/business.ts`). Shared helpers: `tests/e2e/sign-in.ts`
  (`signIn(page, email, shop?)` signs a seeded account in as far as the home
  page) and `tests/fixtures/users.ts` (`addUser` makes an integration suite's
  own account); use them rather than a copy.
- **Documentation site:** `npm run docs:build` (`scripts/docs-site/site.ts`)
  builds a static site into the ignored `out` folder, and
  `.github/workflows/docs.yml` publishes it to GitHub Pages from `main`
  (<https://stacksandscripts.github.io/statcat/>). Guides to the app are written in
  `docs/site/pages/`; the install pages are cut from `docs/RUNBOOK.md`,
  `ops/BACKUP.md` and `ops/SECURITY.md` as they stand, each under a short
  introduction, so the runbook stays the single source. Screenshots in
  `docs/site/shots/` show an invented business and are the one place
  screenshots are kept in the repository (the owner, 2026-12-16). When a
  page of the app changes, change its guide in the same PR.
  `tests/unit/docs-site.test.ts` builds the site and checks every runbook
  section has a page and every link and picture resolves.

## Rules every change keeps

1. **Never touch a customer's production install.** Agents never connect to a
   customer machine or VM, never SSH into one, never hit its ports or tailnet
   addresses, and never run `compose.prod.yaml` anywhere. Development runs only
   on the owner's development machine, on its own ports and databases, and
   never interferes with any production install or the owner's other projects.
   The owner installs and deploys; agents write the steps in
   `docs/RUNBOOK.md`.
2. **Secrets never pass through chat.** The owner adds secrets locally and says
   where they are read at runtime. Never print or quote values from `.env`,
   `.env.test`, `ops/secrets/`, `ops/mail/` or any customer's config; refer to
   key names only. Never hard-code a password, token or key, even in a test, CI
   or as a development fallback. Install scripts generate passwords on the
   machine and write them to files with mode 600, without printing them.
3. **Search with `git grep`, never `grep -r`.** A recursive grep over `ops/`
   once leaked a backup key into chat.
4. **No real data anywhere.** No real amounts, customer, buyer or staff names,
   counts or spreadsheet data in code, docs, fixtures, seeds, PR text,
   screenshots or demo data. A customer's spreadsheet only confirms the shape of
   their data and is never committed or quoted. Invented test data only.
5. **Tests for every change,** shown to fail on the old code, at the layer that
   proves the claim: unit, integration (against a `_test` database) or
   end-to-end (Playwright). The PR says which test failed first, and how.
6. **Keep the UI consistent with the theme.** Match sibling pages, use the
   tokens in `app/globals.css` (no hard-coded colours), and give every new page
   a nav icon. Branding comes from business settings, never hard-coded text.
   Screenshot at 1280px and 390px in light and dark mode before shipping;
   screenshots stay out of the repository.
7. **Don't infer approval.** A "yes" to a compound question covers only the
   part answered. Ask rather than drop scope.
8. **Git:** the public repository is stacksandscripts/statcat on GitHub; the
   older history stays in a private archive and is never published. Commits
   use the identity in the local git config, never a person's name or email.
   Branch off `development` and open PRs against it. The owner merges
   `development` into `main` and tags releases;
   installs deploy tags, never branches. Commit and push only when asked. Merge
   only after every required CI check has registered and passed: "none
   pending" with zero checks is not green.
9. **Collaborators:** Codex does interface-only work under
   `docs/CODEX_UI_HANDOFF.md`; Claude does backend, schema, ops and full-stack
   work, plus reviews. When backend behaviour Codex depends on changes, update
   that handoff doc in the same PR.
10. **Wording:** plain full sentences, no contractions. A refusal says what
    happened, that nothing was saved, and who can help: `refusal()` in
    `lib/auth/refusals.ts` for a refused capability, `editConflict()` in
    `lib/revenue/errors.ts` for an edit conflict, dates in words. Buttons
    say Record for entries in the books, Add for lists and the catalog, Save
    for settings (`docs/CODEX_UI_HANDOFF.md`, "Wording").

## Database rules

- Money is integer cents. Never floats, never silent rounding; parsing errors
  rather than guesses.
- Nothing is hard-deleted. Records are voided with a reason, deactivated or
  merged, and every change is audited by database triggers.
- Invariants live in the database (triggers, constraints, `SCxxx` codes), not
  only in the app.
- Two roles: `statcat_owner` runs migrations; `statcat_app` has no `DELETE`
  and cannot write the audit trail. Role passwords are set from the environment
  when the database is created (`ops/postgres/init/10-app-role.sh`), never in a
  migration.
- Every entry belongs to a shop. Every form says which shop it was opened for,
  and a save into any other shop is refused. Once written, an entry stays in
  its shop and a payment or repayment stays with what it pays (`SC036`); a
  written-off loan or credit sale and its payments are fixed (`SC037`); only an
  admin or the owner closes or reopens a period, and a closed period's dates
  and closer never change (`SC038`). All three are in
  `drizzle/0002_ledger_invariants.sql`.
- A closed period holds for everyone, administrators, the owner and CSV
  imports included, and covers every dated entry: revenue, product sales,
  expenses, credit sales and payments, loans and repayments, stock entries and
  delivery checks (`SC001`). It is reopened first, which records who did. Only a
  merge and a write-off pass, because neither changes a figure in the period.
  Writing off a credit sale is an administrator's or the owner's (`SC039`).
  Both are in `drizzle/0003_closed_periods_for_all.sql`.
- An entry is dated at most seven days ahead of today on the business's clock
  (`SC040`, `drizzle/0004_entry_date_limit.sql`), so a mistyped year cannot
  hide a figure. The limit is the database setting
  `statcat.entry_days_ahead`; the test suites lift it for their own
  connections (`tests/test-database.ts`), because they date entries in years no
  real day reaches.
- No entry is dated before the database setting `statcat.entry_earliest_date`
  (default 2000-01-01; `SC080`, `drizzle/0039_input_limits.sql`), so a year
  typed as `0202` cannot stretch every report back two thousand years.
- Typed text and money have ceilings in the database as well as in the forms:
  notes 2,000 characters, reasons 500, list names 200 (`lib/text-limits.ts`),
  and every stored amount at most `MAX_MONEY_CENTS` (`*_text_len` and
  `*_money_max` checks, translated to words in `lib/revenue/errors.ts`).
- A select always includes the record's current value, so saving unchanged
  never changes it (see `lib/categories.ts`).
- Migrations are the source of truth, and CI checks the schema matches them.
- A migration a release shipped never changes: `drizzle/released.json` pins
  each to its hash, `npm run migrations:pin` adds a release's before it is
  tagged, and `tests/unit/released-migrations.test.ts` fails on an edit or on
  a journal out of time order (drizzle-kit would skip either without a word).
  A schema change is always a new migration.
- A fresh migrate yields no shops, no users and no client data; the one shipped
  row is the inactive system "Bad debt" category a loan write-off uses
  (`tests/integration/fresh-install.test.ts`).

## Environments and ops

- **Separated by port, database and guard code.** Production on 3000, dev on
  3300, e2e on 3400. Dev and production use different session cookie names.
  Compose files pin their project names.
- **Releases** are built once, in CI: a `v*` tag on `main` publishes signed
  amd64/arm64 images (`statcat-app`, `statcat-tool`, `statcat-postgres`) and a
  signed bundle (`statcat-bundle`: `compose.prod.yaml` pinned by digest, `ops/`,
  the runbook) to GitHub's registry (`ghcr.io/stacksandscripts/statcat-*`),
  with the run's own token. Install machines never build; they pull the
  public images with no login and check signatures with
  `ops/verify-release`. `ops/update-check` (daily timer) asks the registry
  for the newest release tag, sending nothing about the install, and records
  it in `release_checks` for Settings. Base images are pinned by digest.
- **Production** runs an unpacked release bundle's `compose.prod.yaml` from
  `/opt/statcat`. Postgres publishes no port and answers only on the internal
  `statcat_backend` network, which has no internet.
- **Install machines** are 64-bit Linux with systemd (amd64 or arm64; no
  32-bit), 4 GB memory minimum (8 recommended) and a 64 GB SSD minimum (128
  recommended): an x86 mini PC, a Raspberry Pi 4/5, a Jetson Orin Nano, or a
  VM. A Mac mini runs the install in an Ubuntu VM, because `ops/install`
  and the backup units need Linux and systemd; the original Jetson Nano
  (Ubuntu 18.04, no longer updated) is not used. Space measured for a busy
  2 to 3 shop business: database 0.3 to 0.5 GB a year, Backblaze 45 to 65 GB
  by year 5. The walkthrough and the full table are in `docs/RUNBOOK.md`
  ("A client install, start to finish", "Choose the machine", "Prepare the
  machine").
- **The tool container** (`ops/statcat-tool`) runs one command in the release's
  tool image on that network with `.env` mounted read-only; drizzle-kit reads
  the migration URL from it itself.
- **Deploy order** (`ops/update <tag>` runs it): verify the new release and
  pull its images, back up and check, put its files in place, migrate,
  restart, then check health and that the migration count in the database
  matches the release. It rolls back on its own only when no migration was
  applied.
- **Updating from Settings:** the owner's Update button adds a row to
  `update_requests` (`drizzle/0055_update_requests.sql`,
  `lib/release/request.ts`), the owner only and in their own name (SC095), and
  only for the newest release the check found (SC096). The app has no Docker
  socket; `ops/updater` (`ops/systemd/statcat-updater.service`, root on the
  host) picks the row up, runs the deploy order above and records how it went.
  Settings shows the button only where the check saw that service running
  (`release_checks.can_update`). A release that needs a hand step must be
  listed in `ops/manual-steps`, or the button installs it without the step.
- **Access** is over Tailscale only: Tailscale Serve to `127.0.0.1:3000`, the
  machine tagged `tag:statcat`, and an ACL. Never Funnel, never a public port.
- **Backups:** pgBackRest to the customer's own off-site storage plus a
  removable drive, weekly on Monday at 12:00am, with a regular restore test.
  Never delete an old backup until the new one is stored. A failed backup emails
  that install's owner (`ops/mail/alert-email`). See `ops/BACKUP.md`.
- **Storage:** `ops/backup/storage.sh` (daily timer), `ops/backup/backup.sh` and
  `ops/backup/snapshot.sh` record sizes in `storage_samples` (owner-written, app reads
  only); the Backups page shows them, and `storage_low` is the one rule for
  "nearly full" that the page and the daily email share.
- `docs/RUNBOOK.md` is the single source for installing, deploying, setting up
  a new machine and restoring, and is kept accurate in the same PR that
  changes any of those steps.
- **CI (required checks)** runs in two tiers (`.github/workflows/ci.yml`) on
  GitHub-hosted runners. The tiers date from when the repository was private
  and had GitHub Free's 2,000 Actions minutes a month; they still keep a
  development pull request's checks short:
  - **Light, required on pull requests into `development`:** format, lint,
    types, tests and build (with the client-bundle check); dependency scan;
    migrations and schema tests; upgrade from the latest release. About 7
    billable minutes.
  - **Heavy, added on pull requests into `main` and release
    tags:** end-to-end tests; ARM64 image build; `ops/install` on an empty
    machine; an update with rollback; a backup and restore drill
    (`tests/drill/backup-restore.sh`) that runs the restore commands in
    `ops/BACKUP.md` for real; and the release dry run
    (`.github/workflows/release-dry-run.yml`). About 40 more minutes. On a
    `development` pull request these show as skipped, which is expected.
    Run them on a branch early with `gh workflow run ci.yml --ref <branch>`.
  - `tests/unit/ci.test.ts` holds every job to one tier. Database passwords
    are generated per run.
- **Upgrades are tested with books in the database.** CI's "Upgrade from the
  latest release" job (`tests/upgrade/upgrade.ts`) builds the latest
  release's schema from the migrations `drizzle/released.json` pins, fills it
  from `tests/upgrade/seed.sql`, migrates to the commit under test and fails
  if any row count, money or quantity sum, stock on hand or loan interest
  moved. The seed is written against the released schema; keep it working
  there. A migration that changes a figure on purpose says so in its PR and
  changes the comparison in `tests/upgrade/figures.ts` with it.

## Cutting a release

On the development machine, on `development`, before merging it into `main`:

1. Pin the migrations the release ships, so they can never change afterwards:

   ```sh
   npm run migrations:pin -- v0.2.0
   ```

   It adds every migration not yet pinned to `drizzle/released.json` with its
   hash (a release with none is recorded with none), and
   `tests/unit/released-migrations.test.ts` fails from then on if any of them
   is edited. A change to a shipped schema is always a new migration.

   From then on the "Upgrade from the latest release" job upgrades from this
   release. Run it once now (`tests/upgrade/upgrade.ts`): it fills this release's
   schema from `tests/upgrade/seed.sql`, so the seed must save on the schema
   just pinned, and should hold a little of whatever the release added.

2. Add the release's notes under "Release notes for migrations" in
   `docs/RUNBOOK.md` if it carries a migration, and write
   `docs/releases/v0.2.0.md`, what is new in plain words for the people who
   use and install Statcat. The Release workflow puts it on GitHub's Releases
   page, so its links are full addresses. `tests/unit/release-page.test.ts`
   fails while a pinned release has no notes. Commit it all, and open the PR
   into `development` as usual.
3. Open a pull request from `development` into `main`. That runs the heavy
   checks for the first time on this code (see CI above). Once every check
   has passed, merge it and tag the merge (`git tag -a v0.2.0`, then
   `git push origin v0.2.0`). Installs deploy the tag.

## Learnings worth keeping

- Put invariants in the database, so the app role simply cannot break them.
- No silent defaults with money: no default shop, no guessed weight, no
  rounding. An absent value is honest; a guessed one is a wrong number.
- Every form says which shop it was opened for. Sessions switch shops; tabs
  don't.
- Corrections are a separate, reviewed step done by an administrator or the
  owner, not a pencil icon beside every entry.
- Products have owner-defined types sold by weight or by count (units, cost
  per unit). A weight type is shown in, and costed per, a unit its owner
  picks (g, kg, oz or lb; `drizzle/0005_weight_units.sql`), and stores grams
  either way; amounts typed in its unit become exact grams or are refused,
  never rounded. A sale of a weight type can be sold by its actual weight
  at a price per unit (`drizzle/0006_sold_by_weight.sql`); the database
  prices that line, rounded half up to the cent, and the form shows the
  rounded total first. A type may also be sold by volume
  (`drizzle/0052_volume_units.sql`): stock in millilitres, shown and costed
  in ml, L or US fl oz (29.57 ml, one decimal), sold in sizes or by the
  amount poured exactly as a weight type is; a volume type's units are of
  volume only (CHECK), and a sale's price unit must be of the product's own
  measure (SC094). `isMeasured(kind)` in `lib/products.ts` is "weight or
  volume"; `milligramsPer` gives microlitres for a volume unit. An invoice (`drizzle/0008_invoices.sql`) groups
  several such sales under one number from one series for the business
  (owner-set prefix and first number, never reused), cash or on credit,
  with a PDF; its lines stay ordinary sales, kept in agreement with it by
  deferred constraint triggers (SC042). Invoices to other companies
  (`drizzle/0013_invoice_details.sql`) may start as drafts (no number, no
  stock) and are issued later (SC046); they carry payment terms, the
  buyer's reference and the day sent, and copy the seller's and buyer's
  billing details when issued, fixed from then on (SC045). The app does not
  send email: the owner sends the PDF. Sales tax (`drizzle/0016_sales_tax.sql`)
  comes from the owner's `tax_rates`; an invoice charges one rate, copied
  when issued, on the lines ticked as taxed, never on an exempt buyer
  (SC047). Each line keeps its percent and a generated `tax_cents`; what a
  credit buyer owes includes it. Revenue never includes tax: the
  `deferred_payment_revenue` view splits each credit payment into revenue and
  tax, and reports show tax collected on its own. Counter takings can carry
  tax too (`drizzle/0046_counter_tax.sql`): the owner sets a rate on a
  counter line (`revenue_lines.tax_rate_id`, Shops page), staff type takings
  with the tax in them, a trigger copies the line's rate onto each day's
  `counter_revenue_lines` row when it is first written and keeps it from then
  on, `tax_cents` is generated from it, and reports read counter revenue
  after tax from the `counter_revenue` view. Product sales off an invoice
  can carry tax too (`drizzle/0050_product_sale_tax.sql`): the owner sets a
  rate on a product type (`product_types.tax_rate_id`, Stock page) and says
  whether prices include tax (`business_settings.prices_include_tax`); the
  `stamp_product_sale_tax` trigger copies the name, percent and inclusion
  onto each sale when it is written and keeps them, and the generated
  `line_total_cents` stays revenue before tax (a price with tax in it has
  it taken out) with `tax_cents` beside it. A charge may also be sold on
  the day's page with no invoice (`drizzle/0051_day_charges.sql`): a
  service or an item not kept in stock, taken with Products & stock
  switched off, with the tax chosen on the form (`bulk_sales.tax_rate_id`,
  stamped like a product's, SC093 for a rate no longer charged); it is
  corrected as a charge (quantity, price, discount) and its label stays
  fixed. A counter line may be held for others, such as tips
  (`drizzle/0053_tips_held.sql`, `revenue_lines.held_for_others`, owner's,
  no tax): each entry keeps `held` from its line, its takings are counted
  with the day but not revenue (`counter_revenue_lines.revenue_cents`,
  `held_cents`; the `counter_revenue` view subtracts them), and Reports
  lists them apart; paying them out is an expense in a category that is not
  a cost (0042). An invoice may also bill
  charges that are not stock (`drizzle/0017_charge_lines.sql`: delivery, a
  service, a fee): a line with a label in place of a product, taxed, owed
  and counted as revenue like goods, taking no stock. A product may keep a
  selling price for each size, and per unit of weight
  (`drizzle/0027_prices_discounts.sql`, set by an administrator or the owner,
  SC061); a sale form starts with it and the sale keeps what it charged. Any
  sale line may take a discount, an amount or a percent that the database
  turns into cents, rounded half up, and keeps in step when the line is
  corrected; the line's total, its tax and what a buyer owes are after it.
  Goods brought back are a return (`drizzle/0029_sale_returns.sql`,
  `lib/revenue/returns.ts`): some or all of one sale line, dated the day they
  came back, with a reason. The database works out the refund (the line's
  share after its discount, with its tax, rounded half up on the running
  total so every return of a whole line adds up to it), refuses more than
  was sold (SC063), a return of a voided line or before its sale (SC064),
  and on a credit sale a refund past what is owed or was paid (SC065). A
  cash refund comes off that day's product sales or credit payments and its
  tax off the tax collected (the `product_sale_revenue` and
  `credit_payment_revenue` views, which reporting reads); a credit sale's
  return may instead come off what the buyer owes (`credit_returned`).
  When it is more than is still owed, the rest, up to what was paid, is paid
  back in cash (`sale_returns.cash_back_cents` and its tax,
  `drizzle/0041_review_fixes.sql`); a credit payment cannot be voided or
  lowered below what was paid back (SC083). Each credit payment's tax split
  counts only returns dated on or before it, so a later return leaves an
  earlier (perhaps closed) payment's figures alone.
  Restocked goods go back as a `return` stock movement written and voided
  with the return; a return is otherwise fixed (SC066), and a sale with
  returns cannot be voided or corrected below them, nor have its product,
  variant, size, price, tax or discount changed while a return stands
  (SC081). Every new stock
  adjustment says why (`drizzle/0030_stocktakes.sql`, SC067): recounted,
  damaged, expired, stolen, used in the shop, found, entered wrongly or
  other, and the reports page adds them up by reason, at cost for the owner
  (`lib/reporting/stock-adjustments.ts`). A stocktake (`/stock/count`,
  `lib/revenue/stocktakes.ts`) counts the whole shelf in one list; as each
  line is saved the database keeps what the books expected on the count's
  date (from `dated_stock_effects`, so a backdated count is compared with
  that day's stock), under the product's lock, and writes the adjustment that brings the books to the
  count with the reason 'count'. Sales from a count (`/stock/count/sales`,
  `lib/revenue/count-sales.ts`, `drizzle/0049_sales_from_count.sql`, SC092)
  is a stocktake of kind 'sales': what is gone, less what was given away or
  damaged, is written as product sales (`bulk_sales.stocktake_id`) at the
  price typed, given away as $0 sales and damaged as a 'damaged' adjustment
  naming the count, and its line is saved only when those entries bring the
  books to the count; it writes no recount adjustment. A stocktake and its lines are fixed
  (SC068); a wrong count is put right by correcting or voiding its
  adjustment. Profit and loss (`/profit`, `lib/reporting/profit.ts`, the
  owner's) works out cost of goods sold from stock, because counter takings
  have no items to cost: stock at the start, plus the expenses of categories
  marked as buying stock (`expense_categories.buys_stock`,
  `drizzle/0031_profit_and_loss.sql`, SC069, set by the owner on the Lists
  page), plus stock moved in from other shops, less stock moved out, less
  stock at the end, each valued at the product's cost on the day
  (`product_costs`, `product_cost_on`, `drizzle/0045_cost_on_date.sql`: the
  database keeps each cost from the day it was set, so a new cost leaves
  earlier periods as they were) from
  `dated_stock_effects`, so a transfer is never counted as goods sold. An
  expense under a category marked as not a business cost
  (`expense_categories.outside_profit`, `drizzle/0042_outside_profit.sql`,
  SC085, the owner's on the Lists page: owner drawings, tax paid over, a
  loan repaid, equipment) stays an expense everywhere else, and profit and
  loss leaves it out of the costs and lists it under net profit
  (`notCosts`). Money in that is not revenue (`money_in`,
  `drizzle/0044_money_in.sql`, SC090, `lib/revenue/money-in.ts`,
  `/money-in`, `money-in:write` for an administrator and the owner: put in
  by the owner, borrowed, a supplier's refund, other) is never revenue; an
  entry is fixed once recorded and only voided. Its kind `income`
  (`drizzle/0054_other_income.sql`: rent received, fees, commissions) is the
  exception: the `other_income` view (loan interest received plus those
  entries) is the "Other income" line of revenue on the day, Reports and
  profit and loss. A refund names its supplier
  and category and profit and loss takes it off that category's cost; the
  other kinds are in no figure and are listed under net profit (`paidIn`).
  The business's day may end after midnight (`business_settings.day_ends_hour`,
  0 to 11, `drizzle/0048_day_ends_at.sql`): "today" is the local date less
  one day before that hour, reckoned alike by `business_today()` /
  `business_day_at()` in the database and `todayIn` in
  `lib/reporting/today-in.ts`. Only today moves; a stored business date never.
  A day's till check (`till_checks`, `drizzle/0047_till_check.sql`, SC091,
  `lib/revenue/till-check.ts`, on the day's page) holds the cash the till
  started with, took, paid out and was counted with; the database works out
  what should be there and the difference. It is in no revenue or profit
  figure, a shop has one standing check a day, anyone who records a day
  records it, and it is fixed once written: an administrator or the owner
  voids it so the till can be counted again.
  Profit and loss counts what was earned and owed (the owner's choice,
  2026-12-18), so it matches the stock it costs: a credit sale is revenue on
  the day sold, less returns, and its payments are in no figure; what was
  still owed on a written-off credit sale is a cost that day; a supplier
  bill is a cost (or stock bought) on the day it is dated and its payment
  expenses are left out, except under a category that is not a business
  cost, which lists what was paid. Counter sales, product sales, interest
  and other expenses count on their own day, and the Reports page stays
  money in and out on the day it moved. A supplier bill (`supplier_bills`, `drizzle/0032_supplier_bills.sql`,
  `lib/revenue/bills.ts`, `/bills`) is what a shop owes a supplier (a payee
  paid under the bill's category) and by when; it is not spending. Paying it,
  in part or in full, records an expense with `bill_id` on the day the money
  went out, under the bill's category and supplier, so reports and profit and
  loss count it then. The database keeps payments within the bill, on or after
  its date and in its shop (SC071), and a bill with payments cannot be voided
  or made smaller than what was paid (SC070). A bill names a supplier paid
  under its category (SC087), never a category that pays staff or that the app
  fills in itself (SC086), and a voided bill stays voided (SC088;
  `drizzle/0043_wording.sql` gave each rule its own code). A bill payment's expense keeps
  its bill's category and supplier and never pays a person (SC082). "Pay supplier" on Bills
  (`paySupplier`) takes one amount for a supplier and settles their open bills
  oldest due first, one expense per bill reached; it is refused if more than
  is owed. A repeating bill (`bill_schedules`, `drizzle/0033_bill_schedules.sql`,
  `lib/revenue/bill-schedules.ts`, the Repeating tab of `/bills`) is rent, a
  utility, a subscription or a supplier's regular charge: a payee, category,
  cycle (weekly to yearly, months counted from the first date so the 31st
  falls on a shorter month's last day), days until due, and a usual amount or
  none when it varies. Nothing is owed until a period is added: the Bills page
  lists each period as it comes due, and anyone who records bills adds it (an
  ordinary bill dated the period, with `schedule_id` and `period_date`, at most
  one live bill per period) or skips it with a reason
  (`bill_schedule_skips`). The app never adds one on its own (the owner,
  2026-12-10). One paid automatically records the bill and its payment on the
  due day together. Setting one up, changing and pausing it are an
  administrator's or the owner's (`bills:schedule`, SC072); a change applies
  to bills added afterwards, and the cycle and first date are fixed once a
  period is added or skipped, as its shop is (SC089). Resuming skips the periods passed while paused.
  A bill or skip must be one of the schedule's periods, in its shop, from its
  payee, and not a period on or after a pause (SC073). An administrator or
  the owner can undo a skip with a reason (`voidBillSkip`; skips are
  voided, never deleted, SC084), and the period is listed as due again. A customer statement
  (`lib/revenue/statements.ts`, a PDF from the Invoices page) gives one
  buyer's opening balance, the period's credit invoices, sales, payments and
  write-offs with a running balance, and what is owed at its end by age; it
  is read from the credit ledger, so it always agrees with it. A product may come in variants (`drizzle/0009_variants.sql`: sizes or
  colours, each with its own stock); once it has one, every sale, receipt
  and count names one (SC043), and its first waits until the product has
  nothing on hand (SC044). A product's cost is snapshotted onto each
  sale, stock is kept per shop (`drizzle/0010_shop_stock.sql`: each shop sells
  only its own, and stock is moved between shops by a transfer; sales of one
  product saved together queue on its lock, `drizzle/0011_stock_locks.sql`;
  a shop that still holds stock cannot be retired, SC049,
  `drizzle/0014_retire_needs_no_stock.sql`;
  each shop's total is kept in `stock_balances` by the database as entries
  are written, never by the app, and the `stock_balance_drift` view lists any
  total that disagrees with its history, `drizzle/0015_stock_balances.sql`) in the type's own unit and
  never added across units, stock never goes negative, and cost and profit
  are shown only to roles that see pay. A pound is sixteen of the business's
  ounces (28 g or 28.35 g, a setting fixed once a weight is recorded).
- Verify redactions by shape, not spelling: search every notation a value could
  take.

## Plan

Each phase ships by PR with tests shown failing on the old code, and ends with
something deployable.

- **Phase 0 (this baseline):** the clean repository: renamed identifiers, one
  baseline migration, no client data, command-line setup of shops and
  categories.
- **Phase 1 (done):** business settings (name, short name, logo, currency,
  locale, timezone, grams per ounce, accent) in a single-row table with an
  owner Settings page; one formatter for money and dates; the name helper reads
  settings. Feature toggles moved to Phase 4.
- **Phase 2 (done):** shops as owner-managed rows on a Shops page: add,
  rename, recolour, retire and reactivate (retired shops refuse new entries,
  `SC027`), lines per shop, eight shop colours stored per shop, the bad-debt
  category found by a flag (`SC030` keeps it), and the password check refusing
  the business's and shops' names.
- **Phase 3 (done):** first-run setup at `/welcome`, behind a one-time setup
  code from `npm run setup -- code` (the Phase 5 install script calls it); an
  install with no accounts sends there, and one with accounts but no shop
  sends the owner to the Shops page, instead of failing.
- **Phase 4 (done):** feature switches (a
  disabled feature's routes return 404) and starter category sets at
  `/welcome`. Units were covered by grams per ounce (Phase 1) and product
  sizes. Pack receipts now name a product and one of its type's sizes,
  so any product type can be received in packs.
- **Phase 5 (done):** `ops/install` sets up a new
  install from a release unpacked in `/opt/statcat` (asks only the
  timezone, generates the database passwords into `.env`, migrates, starts the
  app, waits for health, prints the setup code) and can be re-run. CI runs
  shellcheck on every shell script and an install job that runs the script
  twice on an empty machine. CSV import at `/import` (administrators and the
  owner) takes a shop's daily counter revenue or its expenses: every row is
  checked and every problem listed, and the file is saved whole or not at all
  (`lib/import/`).
- **Phase 6:** a pilot install on a spare machine with invented data, through
  the whole runbook including a backup and a restore drill.
- **Since the phases:** invoices for business customers, staff pay, supplier
  and repeating bills, per-shop staff and stock, sign-in hardening, open
  source with every feature free, bank balances, AI access, the accounting
  review's seven gaps, and the fixes from testing six business types (sales
  tax on product sales, services, volume units, tips held for others, other
  income). Each is in the codebase map and learnings above, and each
  migration in "Release notes for migrations" in `docs/RUNBOOK.md`. The first
  release pins every migration up to it, as "Cutting a release" describes.

## Decisions

- Fresh git history; the repository starts from one commit of the baseline.
- The counter-lines mechanism is kept, with no lines seeded.
- The baseline seeds only the inactive system "Bad debt" category.
- CSV import (Phase 5) covers daily counter revenue and expenses only;
  products, stock, credit and loans may follow. Categories, payees and staff
  must already exist (a file never creates one), dates are YYYY-MM-DD only
  (a spreadsheet's 03/04 is ambiguous), and imported rows are undone through
  corrections.
- Shops are managed on the Shops page (Phase 2); starting categories are typed
  at `/welcome` (Phase 3), with preset sets in Phase 4. The command line stays
  for installs.
- First-run setup (Phase 3): the code comes from `npm run setup -- code`,
  lasts 24 hours and is replaced by running it again; five wrong codes lock
  setup for 15 minutes; setup closes once any account exists, not only an
  owner. It asks for the business's name, currency and timezone, the owner's
  account, one or more shops with optional lines, and optional categories;
  the rest stays on Settings and Stock. The owner is signed straight in.
- A retired shop refuses new entries, but its entries can still be corrected
  and voided through the reviewed correction step; administrators and the
  owner can open it from the change-shop page to do so. Retiring is the
  owner's, and reversible.
- Nobody is asked which shop they are at when there is only one they could
  be at: sign-in skips the question, and the change-shop link is left out.
  The question comes after the password, never on the sign-in form, so the
  shops' names are not shown to anyone who has not signed in (the owner,
  2026-12-05). Choosing there needs no second password, because a session
  with no shop yet is finishing its sign-in; a session already in a shop
  moves only from the change-shop page, with the password.
  A second shop does not move anyone already signed in; they are asked at
  their next sign-in.
- Feature switches (Phase 4): Delivery checks (formerly Packs), Products & stock, Credit and Loans, the
  owner's on Settings and at `/welcome`, all on by default. Switching one off
  keeps its history; Credit and Loans cannot go off while money is owed.
- Pack receipts (Phase 4) name a product and one of its type's sizes, and
  do not change stock: they record what a supplier promised and what
  arrived, and stock still comes in on the Stock page. Delivery checks need Products &
  stock, since products are managed there.
- Starter category sets (General retail, Food & drink, Services) are offered
  only at `/welcome`, not on the Lists page.
- CI generates its database passwords on every run.

## Open questions

None open. Whether installs run on customers' hardware or on VMs the owner
runs was settled as both: any 64-bit Linux machine with systemd, or a VM (see
"Install machines" above).
