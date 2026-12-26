# UI handoff for Codex

**You are taking over interface work on Statcat.** You change
how the app looks and how its pages are laid out. You do not change what it
records, who may see what, or how anything is calculated.

Read this file first, then `docs/FRONTEND_HANDOFF.md` (the full design-system and
test-contract reference). Where they disagree, this file is newer.

---

## 1. Non-negotiable safety rules

These come from the owner. Breaking one is worse than shipping nothing.

1. **Never touch production.** Production installs run on customers' machines;
   never connect to one, SSH into one or hit its address. On any machine,
   production lives in `/opt/statcat` on port 3000: do not `cd` there, do not
   run anything against port 3000, and do not run
   `docker compose -f compose.prod.yaml`.
   Development uses port 3300 and the end-to-end suite uses 3400. `lib/ports.ts`
   blocks the obvious mistakes; don't work around it.
2. **Never read out or commit secrets.** Do not print, cat, copy or quote values
   from `.env`, `.env.test`, `ops/secrets/` or `ops/mail/`. Key names only. Never
   hard-code a password, even a test one. Search with `git grep`, never `grep -r`,
   so you don't search untracked secret files.
3. **No real figures anywhere.** Don't commit or paste real amounts, buyer
   names, counts or spreadsheet data into code, docs, PR descriptions, screenshots
   or test fixtures. Use made-up test data only. Keep screenshots out of the
   repository.
4. **Tests run only against `statcat_test`.** The suites refuse any database
   whose name doesn't end in `_test`. Don't change that.
5. **Stay inside the boundary in §2.** If a change needs a file on the
   "not yours" list, stop and ask the owner. Don't do a small backend change
   "while you're there".

---

## 2. The boundary

### Yours

| Path                                                               | What it is                                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `app/globals.css`                                                  | The whole design system: tokens, layout, components, breakpoints.                                            |
| `components/**`                                                    | Shared presentational components, the app shell, the nav and its icons.                                      |
| `app/**/page.tsx`, `app/**/layout.tsx`, `loading.tsx`, `error.tsx` | Page composition. Keep pages as server components.                                                           |
| `app/**/*-forms.tsx`, `app/expenses/quick-expense.tsx`             | Form markup, labels, pending states, client-side niceties.                                                   |
| `app/**/*-chart.tsx`, `*-trend.tsx`                                | Chart components (Recharts, client components).                                                              |
| `lib/reporting/axis.ts`, `lib/reporting/compare.ts`                | Axis scaling and trend chips, presentation only.                                                             |
| `public/**`                                                        | Static assets (fonts are self-hosted here).                                                                  |
| `tests/e2e/*.spec.ts`, `tests/unit/*.test.ts`                      | **Adding** tests for your UI changes. Don't weaken or rewrite an existing assertion to make a redesign pass. |
| `docs/FRONTEND_HANDOFF.md`                                         | Keep it current when you change a convention or finish a backlog item.                                       |

### Not yours: stop and ask

| Path                                                                                                                              | Why                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `app/**/actions.ts`, `app/api/**`                                                                                                 | Server actions and route handlers. Call them as they are. Don't change signatures.        |
| `lib/db/**`, `drizzle/**`                                                                                                         | Schema and migrations.                                                                    |
| `lib/auth/**`                                                                                                                     | Sessions, passwords, capabilities. Use `can(user, '…')` to show or hide; never change it. |
| `lib/revenue/**`, `lib/setup/**`, `lib/corrections/**`, `lib/import/**`, `lib/reporting/*` (except the two above), `lib/shops/**` | Business rules, validation, queries, CSV and PDF.                                         |
| `tests/e2e/global-setup.ts`, `tests/integration/**`, `tests/test-database.ts`, `playwright.config.ts`, `vitest*.config.*`         | Test infrastructure and database safety.                                                  |
| `ops/**`, `compose*.yaml`, `Dockerfile`, `.github/**`, `scripts/**`, `next.config.ts`, `package.json` dependencies                | Deployment, CI, CSP, dependencies.                                                        |
| `.env*`                                                                                                                           | Secrets. Never open them.                                                                 |

A new npm dependency counts as "not yours". If you think you need one, ask. It
must be pure JavaScript, because the image is cross-built for ARM64.

---

## 3. Hard technical constraints

- **Next.js 16.4.6 / React 19.** It is not the Next.js you remember. Read the
  relevant guide in `node_modules/next/dist/docs/` before using a Next API.
- **Pages are server components.** They query the database directly. Never add
  `'use client'` to a page. Put interactive parts in a small client component;
  the charts, `RailMenu` and `NavLink` show the pattern. `npm run check:bundle`
  fails the build if server-only code reaches the browser.
- **No external origins.** The CSP is `default-src 'self'`. No CDNs, no Google
  Fonts, no remote images. Geist is self-hosted in `public/fonts`.
- **Money is integer cents.** Render it with `formatCents(cents, business)`
  from `lib/money`, which takes the business's currency and locale. A server
  page gets them from `await getBusinessSettings()` (`lib/settings/business`);
  a client component from `useBusinessFormat()` (`components/business-format`),
  or renders `<Money>`/`<MoneyText>`. Never write a `$` or a currency by hand.
  Never do arithmetic on a formatted string, and never use floats.
- **The business's name, clock and ounce come from settings too.** Name:
  `businessName(business)` and `shortNameOf(business)` from `lib/branding`.
  Today: `await businessToday()`, never a date of your own: the business's
  day may end after midnight (`business.dayEndsHour`, migration 0048; the
  Settings field "The day ends at"), and a client component reckons it with
  `todayIn(business.timezone, now, business.dayEndsHour)`. A stored time:
  `shopTime(at, business.timezone)`. Weights: pass `business.gramsPerOunce` (see §8).
- **`exactOptionalPropertyTypes` is on.** An optional prop that may be passed as
  `undefined` must say `| undefined` in its type.
- **Accessible names are a contract.** The Playwright suite finds elements by
  role and accessible name. Before renaming a heading, button, label, region or
  `aria-label`, check where it is used: `git grep -n "the text" tests/`. The list
  in `FRONTEND_HANDOFF.md` §6 is a guide; the specs are the source of truth.

---

## 4. Staying consistent with the theme

The owner's standing instruction: **"When you make changes please ensure that
they are consistent with the theme."** The last miss was a new Loans page that
shipped with no nav icon, so its link sat unaligned in the menu. Tests passed.
Only looking at the page would have caught it.

### Tokens

Every colour, radius and shadow is a custom property at the top of
`app/globals.css`. Never hard-code a colour in a component or a rule.

- **Surfaces:** `--page`, `--card`, `--sunken`, `--raised`, `--rail`
- **On the rail's dark surface** (the rail, and the sign-in page's sign):
  `--rail-ink`, `--rail-ink-secondary`, `--rail-ink-muted`, `--rail-sunken`,
  `--rail-line`. Dark in both schemes, so they have no separate dark values.
- **Type:** `--font-display` (Gloock, self-hosted in `public/fonts`) is for
  large titles only: every page's `h1`, and the business's name and heading on
  the sign-in page. It is drawn for large sizes and blurs below them, so the
  rail's name, section headings (`h2`) and figures stay in Geist;
  `tests/unit/styles.test.ts` fails if it reaches them.
- **Ink:** `--ink`, `--ink-secondary`, `--ink-muted`
- **Lines:** `--line`, `--line-strong`, and `--field-line` for the edge of a
  text field, select or date field only (3:1 against the card, WCAG 1.4.11)
- **Accent and actions:**
  - The business's accent, for links and focus: `--accent`, `--accent-hover`,
    `--accent-ink`, `--accent-wash`. Sage by default; the owner can pick slate,
    plum, ochre, brick or teal in Settings, which sets `data-accent` on
    `<html>`. Use the tokens and every accent follows. `--accent-on-dark*` are
    its tones on a dark surface (the rail, and dark mode).
  - Neutral fills, for buttons: `--action`, `--action-hover`, `--action-ink`
- **Chart series:**
  - `--series-1` slate, `--series-2` plum, `--series-3` sage.
  - `--series-4` ochre, used only for other income (loan interest and money
    in recorded as other income).
  - Each colour was checked for colour-blind separation. Don't change one, or
    add a fifth, without re-checking it on both light and dark surfaces.
- **Status:** `--good`, `--warn`, `--critical` and their `-wash` versions. These
  are reserved for states and are never reused as a series colour.
- **Shops:** `--shop-1` to `--shop-8` with `--shop-ink`, each with a dark
  value. A shop's colour is stored on its row (`shop.tone`, 1 to 8) and the
  owner picks it on the Shops page; put `data-tone={shop.tone}` on an element
  and the global `[data-tone]` rules set `--tone` for it. Never pick a colour
  by a shop's place in the list. A retired shop (`shop.retired`) is still
  shown with its colour wherever its history is.
- **Asking which shop:** nobody is asked which shop they are at unless there
  is a choice. The sign-in form never asks: the shop step after the password
  (`app/login/shop/`, `lib/shops/sign-in.ts`) asks an account with more than
  one trading shop of its own, and puts an account with one straight in it.
  `ShopChoice` (`components/shop-choice.tsx`) is a ruled, numbered list, one
  line per shop with its colour down the left edge; keep it a list, not a
  grid of boxes. The
  shell's shop tag is a link to `/shop` only when `otherShops(…)`
  (`lib/shops/shops.ts`) is not empty; otherwise it renders as
  `.shop-tag-link.shop-tag-static`, naming the shop with no "Change". Keep
  any new way into `/shop` behind the same check. `sessionShops()` and
  `currentShops()` (`lib/shops/current.ts`) answer `shops`, the shops the
  signed-in account works in (offer only these for choosing where to work),
  and `everyShop`, every shop of the business (for naming a shop, and for
  where stock may be sent). See "Who works where" in §8.
- **Chart chrome:** `--chart-surface`, `--chart-grid`, `--chart-axis`, `--chart-muted`, `--chart-cursor`
- **Shape:** `--radius-lg` 10px, `--radius` 6px, `--radius-sm` 5px, `--radius-pill`
- **Depth:** `--shadow-card` (a hairline and a long, faint shadow under every
  card), `--shadow-raised`
- **Motion:** `--ease-settle`, the easing every entrance uses
- **Layout:** `--rail-width`

Dark mode re-states every token under `@media (prefers-color-scheme: dark)`.
If you add a token, add its dark value in the same change and look at both. No
inversion or filters.

### Breakpoints already in use

`22rem`, `26rem` (very narrow phones), `640px` / `40rem` (phone to tablet),
`60rem` (below it the rail becomes a one-row header with a Menu button),
`75rem` (narrow desktop). Reuse these. Don't invent new ones without a reason.

### What every page has

Match a sibling page. `app/deferred/page.tsx` (Credit) and `app/loans/page.tsx`
(Loans) are good references.

- **Nav link with an icon.** Add a 24-unit outline path to `NAV_ICONS` in
  `components/nav-link.tsx`, in the same stroke style. `tests/unit/nav-icons.test.ts`
  fails if a `<NavLink>` has no icon. Hide links the role can't use with `can()`.
- **Page head.** `<main className="page">` → `.page-head` with an `h1` and a
  one-sentence `p` saying what the page is for.
- **Notices.** `<CorrectionNotice>` near the top if entries on the page can be
  corrected.
- **Figures.** A `<section className="stats" aria-label="…">` of `<Stat>` cards.
  Mark one or two as `lead`.
- **Entry forms.** Put each form in a `.panel` → `.panel-head` (with an `h2`) →
  `.panel-body`.
- **Tables.**
  - Every table is a `<DataTable>` with a `title` and a `caption`. On a phone
    each row is a slip, never a stack of label and value pairs: give its
    columns `slip` roles (see "Final UI pass" in section 8), and mark the ones
    that can wait for a tap `fold` (see "Actions on a phone").
  - A table that grows with a date range uses `ledger`.
  - A wide table (more than about six columns, or one with a form in a row)
    uses `cardsUntil="tablet"`.
  - Wrap a date with its age in `<span className="nowrap">`. Row links such
    as "Correct or void" already stay on one line.
  - A table never breaks a word: cells use `overflow-wrap: break-word`, not
    `anywhere`, which lets a full table squeeze a column to a few letters.
    A table too wide for its card scrolls inside it. A second thing said under
    a figure (the tax on a sale) is a `.figure-note`, on its own line.
    `splitWords` (`tests/e2e/whole-words.ts`) finds a broken word.
- **Forms.**
  - Client components built on `useEntryForm` (`components/use-entry-form.ts`).
    It keeps what was typed when the server refuses an entry, and says what
    was saved. Settings, list and other non-entry forms use `useKeptForm`
    (`components/use-kept-form.ts`) the same way: spread its `form` on the
    `<form>` rather than passing `action={…}` alone, which React clears on
    every reply, refused or not. Both keep the form, and say so, when a save's
    answer is lost to a dropped connection.
  - A form that changes a versioned record passes `version` and the `values`
    it edits to the hook, and sends the `version` the hook returns in its
    hidden field, never the record's own: that is what refuses a change made
    over someone else's.
  - A `<select defaultValue={…}>` that shows a saved value sits in a form with
    a `key` made from that value (or the record's version). React gives a
    select its default once, when it is first drawn, so without the key the
    list goes back to the old choice when the form resets after a save, and
    the next save writes the old choice back. The same goes for a filter
    form, keyed by its query. `tests/unit/keyed-selects.test.ts` and
    `tests/unit/kept-forms.test.ts` fail on a form that breaks either rule.
  - State a form keeps for itself (an amount it works something out from, a
    chosen shop) is cleared in the form's `onReset`, so it goes with the
    fields when a save is answered.
  - A list or tick box whose choice is React state is `ControlledSelect` or
    `ControlledCheckbox` (`components/controlled.tsx`), never a bare `<select
value={…}>` or `<input type="checkbox" checked={…}>`. A form reset moves a
    bare one without telling React, so the form shows and sends a choice
    nobody made. `tests/unit/controlled-fields.test.ts` fails on one. Fields
    shared by several forms clear their own state with `useFormReset`
    (`components/use-form-reset.ts`).
  - A field that is shown but sent under another field's name is marked
    `data-review=""` so the review dialog reads it out. A dialog written
    inside a reviewed form submits on its own, without the review.
  - A form that offers a product reads it from the page's catalog each render,
    not from a copy kept when it was chosen, so stock and cost stay current.
  - Show the result with `<FormMessage error={state.error}
fieldErrors={state.fieldErrors} />`. It shows any field message the form
    does not print beside its own field (an element with class `error` inside
    the form), so a refusal is never silent. A unit test fails when a
    `FormMessage` with `error=` has no `fieldErrors=`.
  - A field's own refusal goes in `<FieldError message={state.fieldErrors?.x} />`
    (`components/field-error.tsx`) right after the field's input or hint,
    never in a bare `<p className="error">`. It marks the nearest control
    before it `aria-invalid` and described by the message (pass `name=` when
    that is not the right one; under a group of boxes it describes the
    fieldset). After a refusal both form hooks move focus to the first invalid
    field, or to the form's message when focus was lost
    (`components/focus-refusal.ts`). `tests/unit/accessibility.test.ts` fails
    on a bare error paragraph.
  - Text inputs take their limits from `lib/text-limits.ts` (`maxLength` on
    notes, names and reasons, `minLength` on reasons), matching the server.
  - Build the confirmation text with
    the helpers in `components/entry-summary.ts`.
  - Button labels go through `shopLabel(…)`, so they read "… at <shop>" when
    there is more than one shop.
  - Buttons say "Adding…" or "Saving…" while pending, and the fields are
    disabled. The Credit and Loans forms don't do this yet.
  - Every `<select>` without a meaningful default starts on a disabled
    "Select …" option and is `required`.
- **Charts.**
  - One y-axis, starting at zero (`moneyAxis(peak, money)`, with `money` from
    `useBusinessFormat()`, so the labels use the business's currency).
  - `isAnimationActive={false}`.
  - Always a legend, and always a table with the same figures nearby.
  - A series that may be empty is hidden entirely, not drawn as a zero line.

---

## 5. Running the app

The Postgres container and the `.env` / `.env.test` files are already set up on
this machine. Don't recreate or edit them.

```bash
npm ci                    # if node_modules is missing or stale
docker compose up -d db   # development Postgres (compose.yaml only, never compose.prod.yaml)
npm run dev               # http://127.0.0.1:3300
```

To sign in to the development server, ask the owner for an account. Don't
create accounts or set passwords yourself.

**Usually you don't need the dev server.** The end-to-end suite seeds its own
member, admin and owner accounts in `statcat_test`. Each run gets a fresh random
password, held in `process.env.E2E_PASSWORD`. It isn't written anywhere and you
never need to know it.

### Looking at your change (required for every UI change)

1. Build first, because the suite runs the production server:
   ```bash
   npm run build
   ```
2. Write a throwaway spec, for example `tests/e2e/zz-look.spec.ts`. Model it on
   `tests/e2e/loans.spec.ts`:
   - sign in with `signIn(page, ADMIN_EMAIL)` from `tests/e2e/sign-in.ts`
     (the addresses are in `tests/e2e/seed-users.ts`; pass a shop's name as
     the third argument to answer the shop step, or leave it out for the
     first shop);
   - create any data you need with dates from `farFutureDate('credit')`
     (`tests/e2e/dates.ts`; the blocks are in `tests/e2e/far-future.ts`), so
     the global setup sweeps it away;
   - save screenshots outside the repository (for example under `/tmp`).
3. Run it:
   ```bash
   npx playwright test tests/e2e/zz-look.spec.ts
   ```
4. Capture each page:
   - at **1280×900** (desktop rail) and **390×844** (phone);
   - at **800×1000** if the page has a wide table;
   - in **light** and **dark** (`page.emulateMedia({ colorScheme: 'dark' })`);
   - as a **member** and as an **admin or owner**, because the navigation
     differs by role;
   - with the phone **Menu open**.
5. Open the images and compare them with a sibling page.
6. Delete the throwaway spec before committing.

### Before opening a PR

```bash
npm run verify          # format, lint, typecheck, unit tests, production build
npm run check:bundle    # after the build: nothing server-only in the client
npm run test:e2e        # full Playwright suite on port 3400 against statcat_test
```

All three must pass locally. In the PR, say plainly if any did not.

---

## 6. Tests for every change

The owner's rule: **no change ships without a test that would fail without it.**
For UI work, choose the test that actually proves the change:

- **Behaviour or layout in the browser** (a field keeps its value, a row stays
  on one line, a control is hidden from a member): add a Playwright test in the
  relevant `tests/e2e/*.spec.ts`. Locate elements by role and name, scoped to a
  `form` or `table` by its name. After submitting, wait for the visible
  `status` or `alert` before navigating.
- **A rule about the source or the CSS** (every nav link has an icon, date
  inputs drop their native appearance): add a unit test in `tests/unit/`, as
  `nav-icons.test.ts` and `styles.test.ts` do.
- **Prove that it fails.** Revert your fix, see the test fail, then restore the
  fix. Say in the PR that you did this.

---

## 7. Git and pull requests

- Branch from `development`. Name the branch for the change, for example
  `ux-field-errors`.
- Open the PR against **`development`**, never `main`. Releases from
  `development` to `main` are the owner's job.
- Commits use the identity already in the local git config; don't change it,
  and never put a person's name or email in a commit. The public repository is
  `stacksandscripts/statcat`; the older history stays in a private archive.
- One concern per PR. Write commit subjects as plain sentences saying what
  changed for the people using the app. Recent `git log` shows the style.
- In the PR, describe what changed and how you verified it (screenshots taken,
  tests added and proven to fail). **Don't attach screenshots that show data.**
- **Don't merge your own PR** unless the owner tells you to. If you are told to:
  - wait until the 4 light CI checks have registered _and_ finished, with
    none failing (Format, lint, types, tests, build; Dependency scan;
    Migrations and schema tests; Upgrade from the latest release);
  - the end-to-end tests, ARM64 build, install, update and drill jobs show as
    **skipped** on a pull request into `development`. That is expected: they
    run on the pull request into `main`. If your change could break the
    end-to-end suite, ask the owner to run CI on your branch first
    (`gh workflow run ci.yml --ref <branch>`), or run `npm run test:e2e`
    locally;
  - remember that zero registered checks does not mean green.

---

## 8. Recent changes to know about

Read this before touching the pages it names. Check `git log` on `development`
for anything newer than this list.

### Shared form pieces (2026-12-20)

Pieces that were copied between pages now have one copy each. Use them rather
than writing another; `tests/unit/one-copy-components.test.ts` fails if a page
grows its own again.

- `components/feedback.tsx`: `<Feedback state={state} />` shows a form's saved
  or refused message. `tone="success"` is the green form the AI access and bank
  pages use.
- `components/key-field.tsx`: `<KeyField value={submissionKey} />` is the hidden
  field that stops a double save.
- `components/chart-tooltip.tsx`: `<ChartTooltip title rows total />` for every
  chart's hover card.
- `components/retire-toggle.tsx`, `components/write-off.tsx`,
  `components/filter-count.tsx`: the retire or bring-back button, the write-off
  form (credit and loans) and the count on a Filters button.
- `lib/paging.ts`: `pageFrom(value, pageSize, pageCount)` reads `?page=`.
- `app/stock/count/count-row.tsx`: the row head and row filter both stock count
  forms share.

Every posting form still writes its own `<ShopField />`; that stays out of any
shared piece.

### The side menu, redrawn (2026-12-19)

`components/app-shell.tsx`, `components/rail-day.tsx`, `components/nav-link.tsx`,
`components/rail-group.tsx`, and the last section of `app/globals.css` ("The menu,
redrawn"). Tests: `tests/e2e/side-menu.spec.ts`, `tests/unit/rail.test.ts`,
`tests/integration/rail-summary.test.ts`. No migration.

- **The top.** `.rail-head` holds the business's name (`.brand`) and the shop
  (`.shop-tag`, still the "Current shop" region). On a desk the shop is a
  one-line button under the name: its colour as a dot, its name in mono
  capitals, the up-and-down mark that opens `/shop`. On a phone and a tablet
  the name, the shop and the Menu button share the one-row header, so the
  shop is in view and one tap away with the menu closed. Below 40rem the Menu
  button shows only its three lines (its name stays "Menu").
- **Yesterday** (`RailDay`), first inside the menu, for anyone with
  `revenue:read` in a shop: yesterday's takings (`getTotals` money in, one tap
  to that day's page), the same weekday the week before with a `Delta`, and
  the till line (to `#till-check`). Yesterday, not today (the owner's choice):
  a shop that records at closing has nothing for today until it is over.
  Nothing recorded reads "Nothing recorded". The till line is quiet until the
  day has takings (`data-till`: `idle`, `due` in amber, `checked`). Never give
  it an animation that does not end: tests wait for `document.getAnimations()`.
- **Counts** are only for things waiting for someone (`lib/reporting/rail.ts`):
  Bills (late or due within 7 days, the Bills page's late plus due soon),
  Invoices (overdue, `invoiceStatus`'s rule; only with Products & stock on) and
  AI access (open drafts, owner only). Each is for the current shop except
  drafts, which the AI access page lists for every shop. Pass
  `count={{ n, says }}` to `NavLink`: `n` is drawn (99+ at most) and hidden from
  screen readers, `says` is the link's description, so the link's name never
  changes. A folded `RailGroup` takes `waiting` and shows the sum; it no
  longer shows how many pages it holds. Don't add a count that isn't an action
  (no totals, no "new").
- **Mono.** `--font-mono` is Geist Mono (`public/fonts/geist-mono-latin.woff2`,
  same licence as Geist). Use it only for the rail's small labels, its counts
  and the shop name. Section names (`.rail-section`) are 0.625rem mono capitals.
- **Rail tokens** added for its dark surface in both schemes: `--rail-warn`,
  `--rail-warn-wash` (counts, a till check that is due), `--rail-good`,
  `--rail-bad` (the card's change and the till dot).
- **The foot.** Name, then role and Sign-in security, then Sign out in words
  with its mark: across the foot on a desk, beside the name in the phone's
  menu; Powered by under them.

### Final UI review before launch (2026-12-19)

Browser checks in `tests/e2e/ui-review.spec.ts`, plus assertions in the
credit, till check, charge lines, invoices, two-step, settings, bank and shop
management specs. No migration.

- Money tiles: nothing is coloured by its place in the strip. The lead tile
  (`Stat lead`) has the accent wash, and its figure stays in ink. A figure
  that is money gone late takes `Stat late` and is set in `--critical`; $0
  is muted. Never write `.stat:first-child` rules again.
- A row with several actions: the first `.financial-trigger` in
  `.financial-row-actions` is the bordered button; the others (and Manage
  debt) are quiet, borderless until hovered.
- `.page-narrow` at desk width is two columns: the form (32rem) and an aside
  beside it (`AccountAside` on the account pages). Bank's connect card puts
  the steps and the token form side by side (`.bank-connect`).
- An invoice's Bill to holds the buyer and its terms (`.bill-to`,
  `.bill-to-terms`): Terms, Dated, Due, their reference, sent.
- Page heads at desk width keep the title on the left and their actions top
  right on one row (`.page-head:has(> .head-actions)`), on every page.
- A list's filters go in its own panel head (`.filters-in-head`, the
  `DataTable` `action`), as on Invoices and the expense ledger, not in a
  toolbar of their own above it.
- Count stock on a phone is a slip per product: name across the top, by the
  books and the count beside it.
- Sales from a count on a phone is a slip per product too (`.count-sales-table`):
  name, by the books, then Left and Price, Given away and Damaged two by two
  with their names drawn above them (`.count-sales-field`, `data-label`), and
  what sold across the bottom.
- Shops: each counter line is one row at desk width (name and Rename, tax and
  Save tax, days used, order, Retire), and on a phone name, then tax, then
  the rest.
- Sign-in, two-step, forgot password, the setup link and choose shop all use
  `SignInSign` (Statcat logo, date, name, tagline) and the split layout. At
  desk width each form opens at the same height.
- The Reports chart opens scrolled to its newest bar.
- `--font-body` is the interface face; `.badge` sets it, so a badge in a
  heading is not set in Gloock.
- A change that rounds to 0.0% shows as flat (`shownDirection` in
  `lib/reporting/compare.ts`): no arrow, no colour.
- Expenses with no grouping chosen groups by the range's length
  (`spendGroupingForSpan`): days up to a fortnight, weeks up to three months.
- The rail at desk width does not scroll; its menu scrolls inside it, so the
  name, shop, yesterday's card and who is signed in stay put.
- A charge line (delivery, a fee) offers Refund, not Return.
- Not allowed renders inside the app shell for a signed-in person.
- Lists tabs are as wide as their names and never wrap at desk width; the
  accountant's files sit in an even grid.
- Dates shown to people are `formatDay` / `formatDayOf`, never ISO.

### Wording (review of 2026-12-18, migration 0043)

- Button verbs: **Record** for anything that enters money or stock into the
  books (Record sale, Record expense, Record bill, Record delivery check),
  **Add** for something added to a list or the catalog (product, buyer,
  payee, shop, variant, size, type, tax), **Save** for settings and details,
  naming what is saved where two forms sit close (Save cost, Save tax rate).
  Bringing a retired thing back is **Reactivate** everywhere; an account is
  **Restore access**. A skipped bill period is undone with **Undo skip**.
- A busy button says its own verb (Voiding…, Writing off…, Reactivating…,
  Renaming…, Adding…), never "Saving…" for something that is not a save.
  `ConfirmAction` derives it from its go-ahead button (`busyLabel`), so a new
  dialog's go-ahead starts with its verb and names the thing: "Revoke key",
  "Retire Mill Lane".
- Refusals come from the server; do not retype them. A refused capability
  says who can, from `refusal()` in `lib/auth/refusals.ts`; an edit conflict
  is `editConflict(noun)` in `lib/revenue/errors.ts`; a stale form says "This
  page is out of date, so nothing was saved. Reload it and try again."
  Dates in refusals are in words ("Sun 1 Mar 2026").
- An empty table says what goes there and how to start, when a new install
  would see it. The `DataTable` default is "Nothing recorded yet."
- Download links (`app/api/*`) send someone signed out to sign in and back,
  and answer a wrong role in a plain sentence (`lib/auth/download.ts`).

### House style (premium finish)

- The last section of `app/globals.css`, "House style", is the final word on
  the shared components: the letterhead of ledger rules behind the top of every
  page (`.main::before`), the rail, cards, the joined `.stats` strip, tables
  with no grey header band, buttons, fields, and one entrance per page
  (`page-rise`, a fade only, off for reduced motion: never animate a transform
  on page content, because the layout specs measure boxes). Change a shared
  component there, not in the older rules above it.
- **Asking first.** A step that takes something away (suspending an account,
  retiring a name from a list) goes through `components/confirm-action.tsx`.
  The button on the page only opens a dialog; the form is inside it. The
  dialog's title and its red button name the person, the way out is focused
  first, and giving something back (Restore access, Reactivate) stays one click.
  Tests find the dialog by its title, such as "Suspend Test Subject?".
- **Which steps ask first.** Suspend, End session, Merge, Remove logo, and
  every Retire (list names, shops, counter lines, products, variants, types,
  sizes). `tests/unit/asks-first.test.ts` fails if one of those words is on a
  form's own submit button. `ConfirmAction` puts `<ShopField />` in its form
  itself, so leave it out of `fields`. Where a choice comes first (Merge),
  pass `formId` and the question submits that form once it is complete. The
  two answers are always the same width.
- **Dialog layout.** One rule in `app/globals.css` for every
  `.financial-dialog`: fields and lists fill their column, a field alone in
  its row takes `field wide`, and `.form-actions` ends the foot on the right
  edge with any note on the left. Do not size a dialog's fields per form.
  `tests/e2e/dialog-layout.spec.ts` measures four dialogs against it.
- **Page edges.** Every page keeps the same left and right edge and, on a
  wide screen, the same space under its `.page-head` (one rule on
  `main.page > .page-head`; do not set a heading's bottom margin per page or
  give a page its own narrower width). A date field is as tall as the button
  beside it. On the change-shop card the question and "Sign out" sit on the
  card's two edges. The same spec measures fifteen pages and that card.
- **Setup (`/welcome`).** "Back" and the button beside it are level at one
  height; the starter sets are a grid under their label (four across, two on
  a phone); filling the list from a set leaves it at its first row.
  `tests/e2e/first-run.spec.ts` measures these on an empty install
  (`--project=first-run`).
- **Day page.** History rows start on the panel heading's edge; their wording
  comes from `describeChange` in `lib/revenue/history.ts` (add a table there
  when its rows carry a business date). The shortcut row is labelled "Jump
  to". `Stat` mutes a zero figure with `is-zero`, on every page. The figure a
  history row ends with comes from `describeAmount` in the same file; an
  invoice's row shows `invoiceTotalCents` from `getDayHistory`. The head's
  controls are one row at one height with even gaps, and the date's label is
  read there, not shown.
- **Page not found.** `app/not-found.tsx`, in the same card as
  `app/forbidden.tsx`.
- **A record's page.** On Accounts and Lists each `section.directory-setting`
  is a row: its heading on the left, then a sentence and the control on the
  right, all starting on one edge. Buttons there are `secondary`, not `ghost`.
  The Add account dialog is one narrow column (`.invite-fields`) with the
  button across the foot.
- **Menu.** Four sections in `components/app-shell.tsx`: Daily (Record today,
  Days), Trade (Stock, Deliveries, Invoices, Credit, Loans), Analysis, and
  Admin. Admin is a `RailGroup` (`components/rail-group.tsx`): folded until
  opened or until the page open is one of its own. A new admin page goes in
  `ADMIN_PAGES` and `ADMIN_LABEL` there. A spec that follows an admin link
  from the menu calls `openAdminMenu(page)` (`tests/e2e/menu.ts`) first.
- **Page head.** Put `<p className="page-eyebrow">` above the `h1`: the date,
  or where the page sits, which is its section of the menu ("Analysis" on
  Reports, Expenses, Search and Corrections; "Trade" on Stock, Deliveries,
  Invoices, Credit and Loans; "Admin" on the admin pages). A page head's
  eyebrow, title and line of description sit together in one `<div>`.
- **Small forms and file fields.** A page that is one short form takes
  `page page-narrow`, which keeps its panel narrow. `input[type='file']` is
  styled globally; do not restyle the browser's button per page.
- **Dates are written for people**, never as `2026-12-02`: `formatShortDay`
  ("Wed 2 Dec"), `formatDayMonth` ("2 Dec", chart axes), `weekdayName` and
  `formatLongDate` ("2 December 2026") in `lib/reporting/days.ts`. Wrap one in
  `<time dateTime={iso}>`; the specs read the calendar date from that attribute.
  A list that can span years uses `formatDay`, which carries the year. A row
  in a table uses `<Day date today />` (`components/day.tsx`), which leaves
  the year off when it is this one and puts the ISO date on the element. A chart
  takes `axisLabel` for its axis and `periodName` or `bucketName` for the
  tooltip title (`title` on each point).
- **Figures.** A headline figure never wraps: it sizes itself to its column.
  `Stat` takes `note` (what the chip is compared with) and `extra` (a small
  drawing, such as `.day-marks`). In a table, wrap a zero in
  `<span className="is-zero">` and a loss in `<span className="is-negative">`.
- **Columns of nothing.** `homeColumns` (`app/home-columns.ts`) leaves out a
  kind of revenue the fortnight has none of, and a lone Counter column that
  would repeat Revenue.
- **Buttons that open a form** (`FinancialAction`) wear a plus when they start
  something new (`CREATES`: Record, New, Add, Receive, Check) and are plain
  words otherwise. No outward arrows.
- **Charts of days are bars**, a pair per day, with no bar on a day with
  nothing recorded (`app/revenue-trend.tsx`).
- **Ranges of days.** A page that shows a span of days sets it with
  `RangePicker` (`components/range-picker.tsx`) and nothing else: an arrow to
  the same span earlier, the range in words with its dates, an arrow later.
  The range opens a panel (`RangeMenu`, a `<details>`) with the quick ranges
  (`presetsFor`) and a GET form for exact dates, named per page ("Report
  range"). Pass `grouping` where the page groups, and `keep` for a filter the
  address must not lose. Do not lay out dates or chips on a page:
  `tests/unit/one-range-picker.test.ts` fails if one does. Its styles are the
  "range picker" section that ends `app/globals.css`. A spec opens the panel
  with `openRange(page)` (`tests/e2e/range.ts`) before choosing a range or
  reading the dates.
- **Day page.** Back a day, the date and forward a day are siblings in
  `.day-head-controls`, one row on a phone; the links are named "Previous day,
  Tue 1 Dec" and "Next day, …". An empty list is one italic line (`.empty`).

### PDFs (summary-first report, page frame, Profit and loss)

Every PDF is drawn on the server with pdfkit through `lib/pdf/kit.ts` (fonts,
colours, page frame, logo) and `lib/pdf/table.ts` (tables that break across
pages). Not yours: ask before changing them. What the interface depends on:

- **Fonts** are static TrueType copies of the app's own, in `public/fonts/pdf/`
  (Geist Regular, SemiBold and Italic; Gloock). Do not move or rename them: the
  standalone server reads them from `public/` at run time.
- **Colours** in the kit are the light theme's tokens (`--ink`, `--ink-muted`,
  `--accent`, `--warn`) copied as hex, because a PDF cannot read CSS. If the
  light theme's accent changes, change `ACCENT` in the kit too.
- **Reports page:** "Download PDF" is now a button inside a GET form
  (`.report-pdf-form`) with an "Include every day" checkbox (`name="days"`).
  The e2e specs find the button by role and name, and the box by its label.
- **Profit and loss page:** a "Download PDF" link (`/api/profit/pdf`) in the
  page head's `head-actions`. Owner only, as the page is.
- **Logo:** the Settings logo form turns a WebP image into a PNG in the browser
  (`components/logo-png.ts`) before uploading it, so PDFs can draw it. Settings
  shows a note when the saved logo is still WebP.

### Final UI pass (slips, one inner edge)

- **Slips.** On a phone every `DataTable` row is a slip, the layout Repeating
  bills introduced: an optional eyebrow and state badge, the row's name with
  its one figure opposite, the rest on a quiet line, and actions across the
  foot at 44px. It is CSS over the same cells ("Slips" in `app/globals.css`),
  chosen by `data-slip`, which `DataTable` writes from each column's `slip`
  role: `eyebrow`, `state`, `figure`, `meta` (prints its label), `plain` (no
  label), `note` (a line of its own), `bar`, `actions`, `hide`. A column that
  names none is given one by `slipRoles`: the last numeric column is the
  figure, a column with no heading (or headed "Actions") is actions, the rest
  are meta. Give a new table's columns roles and look at it at 390px. A cell
  holding only "—" is left off the slip (`cell-none`).
- A table with `cardsUntil="tablet"` is slips up to 60rem. The rules are
  written twice (phone, tablet) and `tests/unit/styles.test.ts` fails if the
  two differ: change both.
- `slips={false}` is for a table with a phone layout of its own (the two
  Repeating bills tables). Do not add another without asking.
- What qualifies a figure ("less $0.01") is a `.figure-note` with its dot in
  `.figure-note-dot`: beside the figure at a desk, under it on a slip.
- A second line under a row's name is `.cell-sub` beside `.cell-main` in the
  lead cell (Credit: goods under the buyer), instead of a squeezed column.
- **One inner edge.** `--inset` (1.5rem, 1.125rem on a phone) is the left and
  right edge of everything inside a card: panel heads and bodies, table rows,
  slips, ledger lines, tiles, toolbars, empty states, search results and the
  audit log. Use `padding-inline: var(--inset)`, never a number of your own.
  `tests/e2e/slips.spec.ts` measures it on Accounts at 390px and 1280px.
- **A row's actions** end on the card's right edge at a desk. A row with
  three controls sets the main one across the top and the other two beneath.
- **Page heads on a phone.** `.head-actions` and `.financial-heading-actions`
  are an even row, two buttons to a line, labels on one line; with three or
  more, see "Actions on a phone". Delivery checks
  puts its action under the description. Reports keeps "Report options"
  beside its title and a tighter gap, because `tests/e2e/reports.spec.ts`
  needs the totals and chart on the first screen.
- **Tiles and filters on a phone.** A tile alone on the last row takes the
  row; a change chip sits under its label in every tile; the button ending a
  `.filters` form runs the full width.
- **Day page on a phone.** "Jump to" is one row that scrolls sideways; a
  history line is what was done with its amount opposite, then when and who.

- **No half-empty panels.** A card that runs the page's width is filled to
  both edges at a desk: a search field takes the room there is, the fields of
  a `.filters` form in a `.toolbar` share it, the button ends the row, and a
  strip of tiles is divided among the tiles it has. Never cap a field's width
  inside a full-width card. `tests/e2e/filled-panels.spec.ts` measures the
  stock search.

- **Long tables on a phone.** A `DataTable` of more than eight rows shows its
  first six as slips and offers the rest ("Show all 18 products"; pass `noun`).
  It is a checkbox and CSS ("Long tables on a phone" in `app/globals.css`), so
  a desk shows every row and nothing needs a script. `SLIP_PREVIEW` in
  `components/data-table.tsx` and the `n + 7` in the stylesheet must agree. A
  list that is not a table uses the same control: give the `ol` the class
  `capped` when `isCapped(count)` and put `<RowsMore>` after it (the audit
  log, the day's history). A spec that needs a row past the sixth at phone or
  tablet width clicks "Show all …" first.

### Actions on a phone (one main button, rows that open)

All of this is below 40rem. A desk still shows every button and column.
`tests/e2e/phone-actions.spec.ts` measures it at 320px and 390px.

- **One solid button to a heading.** In a page head or a panel head the action
  it is there for is solid (`--action`). `FinancialAction` works that out: a
  trigger that starts something new (`CREATES`) is the main one. Pass `main`
  where another is ("Issue invoice"), or `main={false}`. A plain link or button
  takes the class `is-main`. Every other button is soft: `--soft` behind it and
  no outline. Never put an outlined button beside an underlined link.
- **Three or more actions** in a heading are the main button and a chevron,
  `<ActionSheet label title choices>` (`components/action-sheet.tsx`), last in
  the `head-actions`. The other buttons stay in the markup for the desk and are
  hidden on a phone. A choice's `href` is a page, or `#anchor` of a
  `FinancialAction`, which opens its dialog. Do not write a dialog inside the
  sheet: one inside a closed dialog cannot show.
- **Rows that open.** A column marked `fold` shows only once its row is tapped,
  as a line of a statement (name left, value right), with the actions across
  the foot. Leave the name, the figure and what tells two rows apart unfolded.
  It is a checkbox and CSS (`RowFold`), named "Details of …" from the lead
  cell; pass the row a `foldLabel` when that cell is not plain words. A row
  reached by its `#anchor` is already open. A spec at phone width ticks the box
  before it uses what is folded.
- **Rows with a page of their own** are one link: mark the column that holds
  the link `opens` and the whole row can be tapped, with a chevron at its
  right. Never `opens` and `fold` in one table.
- **Rows waiting for something** (a repeating bill due, pay due) keep their
  buttons in sight. The action is what the list is for.
- **Recorded figures** (`.recorded-figures`, `.draft-facts`) read as a receipt:
  one to a line, with a rule above each `.sum`.
- **The rest of a list** ("All expenses", "Credit ledger") goes in `DataTable`'s
  `more`, a line at the card's foot at every width, not in its heading.
- A way back that the eyebrow already gives is `desk-only`.

### Two-step sign-in

After the password, an account with an authenticator app is sent to
`/login/two-step` for a six-digit code or a recovery code (migration 0020).
Backend facts for the interface:

- `/login/two-step` (`two-step-form.tsx`, `twoStepAction`): one field named
  `code` labelled "Code", a "Continue" button, and `.error` text such as "That
  code is not right. 4 tries left…". With no sign-in in progress it redirects
  to `/login?again=1`, which shows a notice.
- `/account/security` (`security-forms.tsx`): reached from the "Sign-in
  security" link on the role line under the name in the rail (`.whoami-security`). Off: a "Set
  up two-step sign-in" button, then a QR code (`qr-code.tsx`, drawn with the
  rail tokens so it is dark-on-light in both themes), the key in
  `.two-step-key`, and a "Code from the app" field. On success the ten recovery
  codes are shown once in a list named "Recovery codes". On: how many recovery
  codes are left, and a form to turn it off with a code. Keep these names: the
  tests read them.
- Owner and administrator accounts without an app are sent to
  `/account/security` by `requireUser` (like the change-password gate) until
  they set one up; their actions answer 403 meanwhile. The end-to-end server
  runs with `TWO_STEP_REQUIRED_ROLES=''`, so the seeded accounts sign in with a
  password only.

### Forgot your password

The sign-in form has a "Forgot your password?" link to `/login/forgot`
(migration 0021). Backend facts for the interface:

- With mail set up (`SMTP_HOST` and `APP_BASE_URL`, `lib/mail/settings.ts`):
  one field named `email` labelled "Email" and an "Email me a link" button
  (`forgot-form.tsx`, `forgotAction`). The answer is the same `.notice` for
  every address, known or not: keep it that way, never say whether an account
  exists. The link opens the existing `/setup/<token>` page and lasts 30
  minutes.
- Without mail: no form, only text saying to ask the owner or an administrator
  (who use the Accounts page's reset link). The end-to-end server has no mail.
- Both have a "Back to sign in" link. Keep these names: the tests read them.
- `/login` and `/login/forgot` lead with Statcat's full logo
  (`components/sign-in-logo.tsx`, `.signin-logo`), centred on the whole sign,
  not its body (the owner, 2026-12-05). The business's own uploaded logo still shows
  by its name; its initial does not. `tests/e2e/forgot-password.spec.ts`
  measures the centring at 1280px and 390px. While the business is unnamed
  (its name is still "Statcat"), the name heading is `.visually-hidden`, since
  the logo already says it.

### Who works where (staff kept to their shops)

The owner works in every shop. Anyone else, administrators included, works in
the shops the owner gives them, or in every shop (migration 0018). Backend
facts for the interface:

- The Accounts page (`app/users/`) asks which shops when adding an account
  (`ShopChoice` in `user-forms.tsx`: an "Every shop" box, then a box per
  trading shop, named `allShops` and `shops`), and each account's details
  have a **Shops** section (`ShopsForm`, `shopsAction`) for the owner;
  administrators see the shops in words. The list has a **Shops** column once
  the business has two shops. An owner account says "An owner works in every
  shop." Keep those names and labels: the actions and tests read them.
- A shop someone no longer works at is gone from their sign-in result, the
  change-shop page and the shell's shop tag. `/shop` says "No shop to work
  in" to someone given none.
- On the Stock page, someone kept to some shops sees no "in all shops"
  totals, and the Stock entries table holds only entries made in, or moved
  into, their shops (its caption says so). Transfer destinations still list
  every trading shop.
- Refusals: a save in a shop not theirs says "You do not work at this shop…"
  (`shop_not_yours`, SC050); sign-in to one says "You are not set up to work
  at …" only after the right password; merging a shared name used in another
  shop's entries is refused with a sentence of its own on the Reference page.

### Final review before v0.1.0 (migration 0028)

Refusals a form can now get back, each a sentence from
`lib/revenue/errors.ts` shown where the form shows any other:

- **Amounts stop at 1,000,000,000.00** (`MAX_MONEY_CENTS` in `lib/money.ts`).
  `parseMoneyToCents` answers `out_of_range` above it, and a quantity at a
  price, or a weight at a price, that comes to more is refused on the line.
- **A weight at a price that rounds to nothing** is refused on a credit sale
  (`price_rounds_to_zero`); a product sale may still come to 0.00.
- **A payment recorded from the Pay page, corrected.** Re-filed under a
  category that does not pay staff it stops being pay (kind, period, days and
  rate go with the person); an advance, or pay an advance was taken off, is
  refused instead (`advance_stays_pay`). A corrected amount drops the days
  and rate, since they no longer multiply out to it.
- **The last line of an issued invoice** cannot be voided on its own
  (`SC062`, `invoice_last_line`): the invoice is voided instead.
- **Turning two-step sign-in off** counts wrong codes like a wrong sign-in.
  `turnOffTwoStep` answers `'off'`, `'wrong'` or `'locked'`, and the action
  says "Too many wrong codes" for the last.
- **A closed period** now refuses, in the database too, a change of buyer,
  brand, name, category, person or payee that does not follow a merge.

### Closed periods and write-offs (pre-release review)

- A closed period is read-only for **everyone**, administrators and the owner
  included, until it is reopened on Periods (the database refuses otherwise,
  SC001). It now covers credit sales, loans, stock entries and delivery checks
  as well as revenue, sales, expenses and payments. The day page disables its
  forms for every role while the day is closed (`locked` in
  `app/days/[date]/page.tsx`) and tells whoever can reopen where to do it; a
  correction page shows `closedBecause` and no form. There is no
  `period:edit_closed` capability any more: never render a form as editable
  because of the viewer's role.
- A refusal reads `<date in words> is in a closed period, so nothing was
saved.` followed by `REOPEN_FIRST` from `lib/revenue/errors.ts`. Use that
  constant; do not retype the sentence.
- Writing off a credit sale is for administrators and the owner
  (`credit:write_off`; the database refuses a member, SC039). On Credit, a
  member's row has "Record payment" and no "Manage debt" button; keep the
  check (`correcting || writingOff` in `app/deferred/page.tsx`) when the row
  is restyled.
- Counts read "1 sale", "3 sales" through `countOf` in `lib/count.ts`; do not
  write "sale(s)".
- An entry dated more than seven days ahead is refused by the database
  (SC040) and the form shows the `date_too_far` message from
  `lib/revenue/errors.ts`. End-to-end specs are not affected: the test
  servers run with the limit lifted, so keep using `farFutureDate`.
- An entry dated before `statcat.entry_earliest_date` (1 January 2000 by
  default) is refused too (SC080, `date_too_early`). A text over its database
  limit gives `text_too_long` and an amount over `MAX_MONEY_CENTS` gives
  `amount_too_large`.
- An account that must change its password is refused by every server action
  and export (403), not only redirected by the pages. A form shown to such an
  account will fail on submit; only `/account/password` works for it.

### Accessibility review before launch (2026-12-18)

WCAG 2.1 AA. Browser checks in `tests/e2e/accessibility.spec.ts`, stylesheet
and source rules in `tests/unit/accessibility.test.ts`.

- Dialogs written inside a page head are not reached by the head's paragraph
  rules: every `.page-head p` selector carries `:not(dialog *)`. Write any new
  `.page-head` descendant rule the same way.
- Field refusals: `FieldError` (see Forms above).
- `DataTable` puts a `.cell-name` ("Amount: ") in each cell, shown to no one
  and read only where the table is stacked (the header row is hidden there);
  the stacked `::before` labels use `content: attr(data-label) / ''` so they
  are not read twice. A column with no heading gets a visually hidden one
  ("Actions", or "Share of the total" for a bar).
- The rail is a `<header>` (the banner landmark). Every page puts its content
  in `<main>`.
- `--warn` is `#8a5700` in light (4.5:1 on page, sunken and its wash).
- Tap sizes: a `.feature-choice` card toggles its box from anywhere on it;
  range picker parts, `.field-check`, the report and stocktake checkboxes are
  44px tall; on phones, links in slips, the eyebrow link and the header brand
  are padded to 44px with the padding taken back by margin.
- Titles: Days is "Days — <name>", a day is its date, an invoice its number,
  a person's pay "Pay for <person>".
- The phone menu closes on Escape from anywhere while open, unless a dialog
  is open.

### The accountant's files (2026-12-18)

- The Reports page shows a "For your accountant" panel to anyone holding
  `books:export` (administrators and the owner): one `button secondary` link
  per listing in `.ledger-files`, each to `/api/exports/<kind>?from&to`, plus
  the expenses export. Which listings are offered comes from
  `offeredLedgerKinds(business.features)` and their titles from `LISTINGS`
  (`lib/reporting/ledger-export.ts`); do not hard-code the list in the page.
- Profit and loss has an "Export CSV" link beside "Download PDF"
  (`/api/profit/csv`).
- With more than one shop, Profit and loss shows a `.segmented.pl-scope`
  switch between the session's shop and "All shops" (`/profit?shops=all`).
  All shops renders `BusinessStatement` (`app/profit/business-statement.tsx`):
  the `.pl-statement.pl-business` table inside `.table-scroll`, one column per
  shop and a "Total", with the line names sticky on the left. Its rows come
  from `businessStatement()` (`lib/reporting/profit-business.ts`); do not
  rebuild them in the page. The PDF link is hidden there; the CSV link carries
  `shops=all`.
- Both CSV routes refuse rather than repair what they are asked for
  (`lib/reporting/export-request.ts`): 400 for a date that is not one, dates
  the wrong way round, a range too long, or a `shops` that is not `all`; 409
  when the session has no shop chosen. Build the links from the page's
  resolved range (`range.from`, `range.to`), never from raw query values, so
  a page that repaired its range links to the repaired one.

### Bank balances (migration 0035)

- `/bank` (`app/bank/page.tsx`, forms in `app/bank/bank-forms.tsx`) is the
  owner's alone (`bank:read`). The **Bank** link sits under Analysis after Pay
  and shows only once a bank is connected; until then the owner starts from
  the **Bank balances** panel on Settings. Its icon is `/bank` in `NAV_ICONS`.
- The page reads stored figures only (`getBankLink`, `listBankAccounts`,
  `bankTotal` in `lib/bank/balances.ts`); it never waits on the network to
  render. `CheckBalancesForm` checks from the browser on its own when the
  last check is over six hours old, and "Check now" is disabled for an hour
  after a check. Keep both: SimpleFIN asks for no more than one check an hour.
- Three states: not set up (no `BANK_LINK_KEY`: a notice, no form), not
  connected (`page-narrow`, the steps and the token form), connected (stats,
  then inside `.bank-sections`, a grid with one gap between panels: the By
  shop table, the Accounts table, and the Connection panel with Disconnect,
  which asks first through `ConfirmAction`).
- Hiding an account takes it off the page altogether: it is not listed and
  not added in. Hidden accounts wait under Connection in a closed `<details
className="bank-off-page">` ("N accounts not shown"), each with its Show
  button. Don't bring back a Hidden table.
- Each account belongs to one shop or to all of them (`bank_accounts.shop_id`,
  null means shared; `setAccountShop`). `AccountShopForm` is a select that
  saves on change, keyed on version and shop, and always includes the current
  shop even when it is retired. The bank's name sits under the account name
  (`.cell-sub`), not in a column. The Shop column and the By shop table show
  only when there is more than one trading shop or an account already has a
  shop. Shop names carry the shop's tone as a dot (`.bank-shop-name`,
  `.bank-shop-pick` with `data-tone`); shared accounts get a ring
  (`data-shared`). The database refuses a retired shop (`SC027`) and a shop
  the owner can't work in (`SC050`); the owner sees every shop.
- The bank link is business-wide, so its forms take no `ShopField` and are in
  the exemption lists of `tests/unit/shops.test.ts`.
- Account names, bank names and SimpleFIN's messages come from a bank. Show
  them as text only (React escapes them); never as HTML or in an attribute
  that is read as markup. A balance can be null (the bank's figure was not an
  exact amount): show the dash and the account's `readError`.
- Totals add only shown accounts in the business's currency; others are listed
  with their own currency, through `formatCents(cents, { currency, locale })`.
- Styles are the "Bank balances" section that ends `app/globals.css`.

### AI access (migration 0036)

- `/ai` (`app/ai/page.tsx`, forms in `app/ai/ai-forms.tsx`,
  actions in `app/ai/actions.ts`) is the owner's alone (`claude:manage`).
  Its link, **AI access**, is the last entry in the Admin section
  (`ADMIN_PAGES`), and its icon is `/ai` in `NAV_ICONS`. The page names no one
  assistant (Claude Code and Codex both use it); keep its wording neutral.
- The notice under the heading says that what the assistant reads goes to
  the company behind it (Anthropic or OpenAI) and that it works only from an allowed computer in the tailnet. Keep it
  above everything else on the page.
- Order: the stats (keys in force, calls in the last 7 days, last call), then
  inside `.claude-sections`: the **Make a key** panel, the Keys table and the
  Recent calls table.
- Make a key: a name, `ShopChoice` from `app/users/user-forms.tsx` with
  nothing ticked (there is no default shop), the scopes from
  `lib/claude/scope-choices.ts` (books, stock and owed ticked; pay and bank
  never ticked to begin with), and how long it lasts (90 days selected). A
  refused save keeps what was typed (`useKeptForm`).
- The new key is shown once, in `.claude-key-once`, with a Copy button and the
  Claude Code and Codex settings (both read the key from `STATCAT_AI_KEY` and
  never hold it), the address and header for any other MCP app, and four
  downloads: Claude Desktop's `statcat.mcpb`, `statcat-bridge.mjs` for apps
  that only start a local command, the Claude Code plugin
  `statcat-plugin.zip` (its own slip, first, with the two install commands)
  and the skill alone, `statcat-skill.zip` (last slip). The downloads are
  served by `app/ai/bridge/[file]/route.ts` (owner only, the four names in
  `lib/claude/bridge-files.ts`, nothing else); `npm run build` writes them to
  `.bridge/`, so a dev server without a build answers 404 there. Every tool
  in `CLAUDE_TOOLS` needs a name in the page's `TOOL_NAMES` (the type checks it). It is in the action's answer only: never put it in the page, a
  URL, storage or a log, and never show it again after a reload.
- Keys show their last four characters (`…hint`), never more. Revoke goes
  through `ConfirmAction` with a required reason; revoked and expired keys
  stay listed with a badge and no button. Status and call outcomes use the
  existing `.badge` tones.
- Recent calls come from `activity_log` (`lib/claude/calls.ts`) and hold no
  figure: the key, tool, shop, range, row count and outcome only. Keep it that
  way.
- The page is business-wide, so its forms take no `ShopField` (and are in the
  exemption lists of `tests/unit/shops.test.ts`).
- Styles are the "AI access" section of `app/globals.css`.

### AI drafts (migration 0037)

- A key with the Drafts scope (never ticked to begin with) lets an assistant
  propose an expense, a correction or a void. The draft is a row in
  `claude_drafts`; the entry is saved only when a person confirms it.
- `/drafts/<id>` (`app/drafts/[id]/page.tsx`, forms in `draft-forms.tsx`,
  actions in `app/drafts/actions.ts`) needs the right the draft's kind
  needs (`DRAFT_CAPABILITY` in `lib/claude/drafts.ts`). The notice under the
  heading says nothing is saved until confirmed; keep it first.
- An expense draft lists its facts in `.draft-facts` and offers **Save this
  expense** (`ShopField`, the draft's own shop) and **Discard the draft**
  (`ConfirmAction` with an optional note) in `.draft-actions`.
- A correction or void shows `ChangeTable` (exported from the correction
  flow) or what voiding does, the assistant's reason, and a link to
  `/corrections/<kind>/<id>?do=<correct|void>&draft=<id>`. That page fills the
  form from the draft and shows a notice naming the key; the save goes through
  the usual review and confirm, and confirming closes the draft. When the
  entry changed since the draft, the draft page says so and links nowhere.
- `/ai` lists drafts in a Drafts table (status badges: Waiting `is-warn`,
  Confirmed `is-good`, Discarded, Expired) with an Open link per row.
- Styles are the "Drafts (/drafts/<id>)" section that ends `app/globals.css`.
- Review fixes (migration 0038): the page answers "not found" to anyone who
  does not work in the draft's shop (`getDraftFor`). In `.draft-actions` the
  save form is `display: contents`, so its refusal takes a full line above
  both buttons and the save is full width on phones; keep the error a direct
  child of that form (`tests/unit/styles.test.ts`). The key form's choice
  grids use `auto-fit`, never `auto-fill`, so they fill the card.

### No licensing

- Statcat is open source and every feature is free. Nothing in the interface
  may hide, disable or caveat a feature because of a licence, plan or
  subscription: there are none. The Subscription panel, its banner and the
  paid-feature notes were removed, with `lib/licence/` and
  `getPaidFeatures()`. Only the feature switches in Settings decide what an
  install shows (`getFeatures()` in `lib/features.ts`).

### Business settings (Phase 1)

- `/settings` is owner only (`settings:edit`): name, short name, currency,
  number format, timezone, grams per ounce, accent and logo. The values live
  in one `business_settings` row; with no row, the app uses
  Statcat, USD, en-US, 28 g and `APP_TIMEZONE`.
- The mark beside the name is `<BrandMark business size>`
  (`components/brand-mark.tsx`): the uploaded logo, else the name's initial.
- Statcat's own artwork is in `public/brand/`, named by `PRODUCT_LOGO` and
  `PRODUCT_MARK` in `lib/branding.ts`. It is the software's, not the
  business's: the full logo heads `/welcome` only (no business exists yet);
  the tab and home-screen icon are the uploaded logo, else Statcat's cat
  (`appIcons`, `manifestIcons`); and `<PoweredBy />`
  (`components/powered-by.tsx`, `.powered-by`) credits it quietly at the foot
  of the rail and the sign-in panel. Don't add it anywhere else, and never in
  reports or PDFs. The e2e specs find "Powered by Statcat", the image named
  "Statcat" on `/welcome`, and `link[rel="icon"]`.
- The phone header shows the short name; the rail shows the full one
  (`.brand-name`, `.brand-name-short`).
- Page titles: export `metadata = { title: 'Page' }`. The layout adds
  " — <short name>".
- Weights follow the business's ounce: `costBasis(typeOrProduct, gramsPerOunce)`.
  `GRAMS_PER_POUND` is gone, and so is `lib/weights.ts` (the fixed QP/HP/LB
  pack weights): a pack is now one of a product type's sizes.
- Keep the accessible names "Business settings", "Business name", "Short name
  (optional)", "Save settings", "Upload a logo", "Logo image", "Upload logo",
  "Remove logo" and the "Settings" nav link; `tests/e2e/settings.spec.ts` uses
  them.
- Updating is at the top of the page (`UpdateCard` in
  `app/settings/version-panel.tsx`; `UpdateForm` and `UpdateProgress` in
  `app/settings/update-forms.tsx`; `.update-card`, `.update-form`,
  `.update-steps`). What it says comes from `updateView()` in
  `lib/release/update-view.ts`, failure wording included: change the words
  there, and keep the runbook's table in "When an update fails" the same.
  While an update runs, `UpdateProgress` asks `/api/update` every few seconds,
  and a failed request is expected as the app restarts: never show it as an
  error. Keep the names "Update now", "Try again", "Update to <release>" and "Not now". The go-ahead
  uses `ConfirmAction` with `tone="plain"`, since nothing is being destroyed;
  every other dialog keeps the default, `danger`.

### First-run setup (Phase 3)

- `/welcome` (`app/welcome/`) is the only page an install with no accounts
  shows. It reuses the sign-in layout (`.signin`, plus `.welcome`): the sign
  on the left, a stepped form on the right (`.welcome-steps`,
  `.welcome-fields`, `.welcome-shop`). Steps: Code, Business, Account, Shops,
  Track, Spending. All fields stay in one form; only the current step's fieldset is
  shown, and the last step sends everything.
- The form submits through `onSubmit`, not `action`, so React keeps what was
  typed when the server refuses something; the reply names the step to go
  back to. Keep it that way.
- Keep the accessible names: the form "Set up the business", "Setup code",
  "Business name", "Currency", "Timezone", "Your name", "Email address",
  "Password", "Password again", "Shop name", "Expense categories…", and the
  buttons "Continue", "Back", "Add another shop" and "Open the books".
  `tests/e2e/first-run.spec.ts` uses them. It runs on its own server and
  empty database (the `first-run` Playwright project).
- `AppShell` now renders when the business has no shop at all (no shop tag,
  no `ShopProvider`), so the owner can reach the Shops page; `/shop` shows
  "No shop yet" to everyone else. Every page that reads shop data still calls
  `currentShop()` and is sent away.

### Feature switches and starter categories (Phase 4)

- The owner switches Delivery checks, Products & stock, Credit and Loans on or off in a
  "Features" form on Settings, and at `/welcome` on the "What you track" step.
  Both use `.feature-choices` / `.feature-choice` (a checkbox, its name, and
  a hint under it). The list and its hints are `FEATURES` in
  `lib/settings/options.ts`; read them from there, never retype them.
- A switched-off feature has **no nav link** and its pages answer **404**
  (`requireFeature` in `lib/features.ts`, called by the page). A page that
  links to another feature's page checks `business.features` first: the day
  page hides "Record sale" and the "Credit ledger" link, the Delivery checks and
  Stock pages drop their links to each other, and search opens a switched-off
  feature's entries on their correction page. Keep those checks when you
  move links around; a link to a switched-off page is a link to a 404.
- History stays: a day that recorded product sales or credit payments before the
  feature went off still shows them. Only the forms go.
- Credit and Loans are shown ticked and disabled, with the reason, while
  money is owed on them (the database refuses otherwise, SC035). Credit and
  Delivery checks need Products & stock (SC034); the error is shown on the box that
  needs it (`feature-credit` or `feature-packs`).
- `/welcome`'s Spending step has starter sets (`.welcome-sets`, buttons with
  `aria-pressed`, names from `CATEGORY_SETS` in `lib/setup/category-sets.ts`)
  that fill the categories box, plus "Start empty".
- Accessible names the specs use: the form "Features", the checkboxes
  "Delivery checks", "Products & stock", "Credit" and "Loans", the button "Save
  features", the step heading "What you track", and the buttons "General
  retail" and "Start empty" (`tests/e2e/features.spec.ts`,
  `tests/e2e/first-run.spec.ts`).

### CSV import (Phase 5)

- `/import` is for administrators and the owner (`can(user, 'entries:import')`),
  with a nav link under Admin and its icon in `NAV_ICONS`. Members get 403.
- The page has template links (`/api/import/template?kind=revenue|expenses`,
  heading row only, per shop) and `app/import/import-form.tsx`: one
  `importAction` (`app/import/actions.ts`) with `intent` `check` or `save`. A
  check returns either `problems` (shown as a Row / Problem table) or `ready`
  (a summary, the first 50 rows, and a form holding the file's text that
  saves it). Nothing is saved until the whole file is clean.
- The rules and messages are in `lib/import/check.ts`; don't retype them.
  Saving is all rows or none (`lib/import/save.ts`); each saved row is an
  ordinary entry, corrected or voided on the Corrections page.
- Accessible names the spec uses: the select "The file holds", the file input
  "CSV file", the buttons "Check file" and "Import N days/expenses", the
  links "Daily revenue template" and "Expenses template", the headings
  "N problems in <file>" and "Ready to import" (`tests/e2e/import.spec.ts`).

### Sign-in page

- `/login` is its own layout (`.signin`), not `.auth-shell`: the business's
  sign on the left (a band on top on a phone) and the form on the right. The
  setup, change-shop and error pages still use `.auth-shell` / `.auth-card`.
- The sign shows the business's name as the page's only `h1`, its mark, and
  today's date on the business's clock. All of it comes from settings.
- The opening animation is CSS only and is switched off under
  `prefers-reduced-motion`; `tests/unit/styles.test.ts` pins that.
- Keep the accessible names: the region named after the business, the region
  "Sign in", "Email", "Password" and the "Sign in" button, and on the shop
  step the heading "Choose your shop", the group "Which shop are you at?" and
  the "Continue" button. `tests/e2e/auth.spec.ts` and `tests/e2e/shops.spec.ts`
  use them.

### Staff list and who each salary paid

Salary is now recorded against a person from a shared **Staff** list, and
**pay per person is the owner's alone to see**. This is a privacy rule, not a
layout choice: a redesign that shows a name or an amount per person to an
admin or member is a leak, even if every test still passes.

What exists now:

- **Lists → Staff tab** (`app/reference/page.tsx`). Anyone who can add list
  entries can add staff. Only the owner sees how many entries use each person.
- **`components/expense-category-fields.tsx`.** The Category select plus a
  required "Paid to" select that appears only when the chosen category pays
  staff (`paysStaff`). Both expense forms use it: the day page
  (`app/days/[date]/day-forms.tsx`) and Expenses (`app/expenses/quick-expense.tsx`).
  With an empty staff list it links to `/reference?kind=staff` instead. Reuse
  it; don't rebuild the category select in a form.
- **Owner-only display**, each gated on `can(user, 'pay:read')` (the pages call
  it `seesPay`):
  - the **Pay by person** table on Expenses;
  - the "Paid to" column on Expenses and on the day page;
  - the "Paid to" column in the expenses CSV;
  - the person's name in the corrections log;
  - the "Correct or void" link on salary rows. Admins and members don't get it.
- **Layout.** When "Paid to" appears, the expense form has four fields, and a
  rule in `app/globals.css` (`.entry-form-expense .fields:has(> .field:nth-child(4))`)
  gives Notes the full row. Keep that behaviour if you restyle the form.

- **Which categories pay staff** is the owner's to say (migration 0022). At
  `/welcome`, the Spending step has a "Staff pay is filed under" field
  (`payCategory`), which a starter set fills in. On Lists, an expense
  category's page shows a "Staff pay" section to the owner only, with one
  button ("Use for staff pay" / "Stop paying staff from this",
  `CategoryPayForm`). Once the category has an expense the button is replaced
  by a sentence, because the database fixes the answer (SC056) and refuses
  anyone but the owner (SC055). `tests/e2e/first-run.spec.ts` finds the field,
  the section and the buttons by those names.

- **The Pay section** (migration 0023, owner only, in the menu once a category
  pays staff). `app/pay/page.tsx` lists everyone the business pays, with what
  each was paid in the chosen dates across every shop. `app/pay/[id]/page.tsx`
  shows one person: their payments, the total from each shop, and the pay
  profile form (`PayProfileForm` in `app/pay/pay-forms.tsx`): usual amount,
  cycle, first and last day, the shops they work in (the Accounts page's
  `ShopChoice`) and an optional sign-in account. Reading needs `pay:read`,
  saving needs `pay:manage`, and the database refuses anyone else (`SC057`).
- **Who is due, and recording pay** (migration 0024). The Pay page's "Due"
  table lists everyone with a usual amount and a fixed cycle, soonest first,
  with the days their next pay is for. It follows the last day their regular
  pay covered (`nextPayPeriod` in `lib/revenue/pay-terms.ts`); nothing is
  stored. "Record pay" opens `RecordPayForm` on the person's page (the
  `#record-pay` fragment opens it), filled in with the usual amount and those
  days. It saves an ordinary expense in the open shop with a kind (regular
  pay or bonus) and, for regular pay, the days it is for. "Pay summary (PDF)"
  downloads `/api/pay/<id>/summary` for the dates shown. The button is left
  out, with a sentence saying why, when the person does not work at the open
  shop.
- **Advances** (migration 0025). "Advance" is a third kind of pay on
  `RecordPayForm`: pay handed over early, for no days. When the person owes
  an advance, the form for regular pay or a bonus shows "Taken off for
  advances": the amount typed is what is paid now, after that came off. The
  Pay pages show "Advances owed" (a stat, and a column that appears only
  when someone owes) and the payment row says what was taken off. The
  database refuses taking off more than is owed, and voiding or shrinking an
  advance that later pay has already taken off (`SC059`), and refuses anyone
  but the owner (`SC060`). No interest, and no licence needed.
- **Pay types and a daily cycle** (migration 0026). How a person's pay is
  worked out is separate from how often they are paid. The profile's "Worked
  out as" select (`basis`: fixed amount, by the day, by the hour) renames the
  amount field ("Amount each time", "Rate per day", "Rate per hour"), and
  "Paid" also offers Daily. For someone on a rate, `RecordPayForm` shows
  "Days worked" or "Hours worked" for regular pay; typing it fills in the
  amount, which stays editable, and the entry keeps the units and the rate at
  the time. The Pay pages show a rate as "$80.00 per day". Someone paid daily
  is due today for every day not yet recorded, as one line, never overdue.
- **Staff belong to shops.** A person added on Lists works at the shop they
  were added in; the owner adds other shops on their Pay page. Lists and the
  "Paid to" select offer only the people who work at the open shop, and the
  database refuses a salary that names anyone else (`SC058`). Staff who
  existed before migration 0023 keep every shop.

Rules for you:

- **Never remove or loosen a `seesPay` / `pay:read` check**, and never add pay
  or staff names to a page, table, chart, export or tooltip without one. If a
  design seems to need it, stop and ask.
- **Keep the accessible names** "Paid to", "Paid to (salary only)", "Pay by
  person", "Salary paid to each person…", "Add a staff member", "Add staff
  member", "Everyone the business pays…", "Pay recorded for…", "Pay totals",
  "Pay profile for <name>", "Amount each time", "Paid", "Save profile", "Who is to be paid next…",
  "Record pay for <name>", "Kind of pay", "First day", "Pay totals", "Taken off for advances", "Advances owed", "Worked out as", "Rate per day",
  "Rate per hour", "Days worked", "Hours worked" and
  "Pay summary (PDF)". `tests/e2e/staff-pay.spec.ts` finds elements by them.
- **E2E dates.** Data for these pages uses `farFutureDate('expenses-and-packs')`.
  There's no room for a new block in `tests/e2e/far-future.ts`; share an
  existing one.
- The rules behind this (who may correct salary, that a salary needs a person)
  live in the database and `lib/revenue/**`. They're not yours.

### Payees: who every other expense paid

Every expense that is not salary now names who it was paid to, from a shared
**Payees** list. Each payee is tagged with the categories it is paid under
(a farm under Tab, the landlord under Rent), and the form offers only the
payees tagged for the chosen category. **Payees are not private**: anyone who
sees expenses sees them. Salary is unchanged and still the owner's alone.

- **Lists → Payees tab**, with a "Paid under" checkbox group on the add form
  and a "Save categories" form per payee.
- **`ExpenseCategoryFields`** now shows "Paid to" for every category once one
  is chosen: staff for salary, the tagged payees otherwise, or a link to
  `/reference?kind=payee` when none are tagged.
- **"Paid to" columns** on Expenses and the day page are now shown to
  everyone. The cell is the payee, or for salary the person only when
  `seesPay`. Keep that order; never fall back to the person without the check.
- **Paid by payee** table on Expenses, for everyone.
- **Corrections:** show one recipient selector for the selected category:
  "Paid to (salary only)" for salary (owner only), otherwise "Paid to (other
  expenses)". Switching category swaps the selector; the inactive recipient
  submits an empty value. Draft selections survive switching back.
- **Keep the accessible names** "Add a payee", "Add payee", "Paid under",
  "Categories for <payee>", "Save categories", "Paid to (other expenses)" and
  "Paid by payee". `tests/e2e/payees.spec.ts` uses them.
- **Tests that record an expense** must choose a payee:
  `choosePayee(form)` from `tests/e2e/payee.ts` picks the seeded "E2E Payee".

### Products, product types and stock

A product sale (formerly "weight sale") and a credit sale pick a **product** from
a shared catalog, then one of its **sizes**, a quantity and a unit price.
The catalog is general:

- A **product type** (Coffee, Candle, Soap…) is added by whoever keeps the
  lists (`reference:edit`). None ship with an install. Each is sold **by
  weight** or **by count** (stock in units, cost per unit). A weight type
  also has two units, each g, kg, oz or lb (migration 0005): "Amounts in"
  (`measureUnit`: what stock, sizes and deliveries are shown and typed in)
  and "Cost per" (`costUnit`). Stock is always stored in grams. A weight type
  made without units is grams costed per pound. All of it is fixed once a
  product uses the type (SC021).
- **Always format through `lib/products.ts`**, passing the type or product
  itself (it carries `unitKind`, `measureUnit`, `costUnit`), never a bare
  kind: `amountText`, `sizeText`, `costPer`, `amountUnitWord` ("Kilograms").
  A form's amount field is in the type's unit; the server turns it into grams
  (`toBaseAmount`), refusing more decimals than the unit holds exactly (three
  for g and kg, two for lb, one for oz) with `unit_precision`.
- A type's **sizes** are added under "Manage type" on the Stock page. A
  weight type's are in its unit (250 g bag, Case 10 kg…). A count type starts with
  "Each" (1 unit), made by the database, and can have packs of whole units
  added (Case of 12, Dozen); the database refuses a fraction (SC022). The
  Receive stock form offers a "+ size" button for every weight size and every
  count size above one unit.
- A sale of a **weight** type can also be **sold by weight** (migration
  0006): the size select (`SizeField` with `byWeight`) adds "By weight",
  which sends `sizeId=weight` (`BY_WEIGHT`) with `weight` (in the type's
  unit) and `pricePerUnit` instead of `quantity` and `unitPrice`. A weight
  type with no sizes is sold this way only. The line is stored with no size,
  quantity 1, label "By weight", and `price_unit`/`price_per_unit_cents`; its
  price is the weight at that price rounded half up to the cent, worked out
  by the database. Show the rounded total before saving with
  `weighedPrice` from `lib/products.ts` (it says whether anything was
  rounded), and show such a line's price as "$8.99 per kg". A correction keeps
  a line sold by weight sold by weight. Only weight types: SC041,
  `not_by_weight`.
- **Saved selling prices and discounts** (migration 0027). A product keeps
  a price for each size of its type, and for a weight type one per unit of
  weight (`Product.prices`, `savedPrice` in `lib/products.ts`), set under
  "Manage product" on the Stock page (`ProductPricesForm`, administrators and
  the owner: `prices:edit`, SC061). `SaleGoodsFields` fills "Unit price" (or
  "Price per kg") from it when the product or "Sold as" changes, unless the
  person typed their own. Every sale line also has a "Discount" box
  (`discount`: blank, an amount, or a percent such as `10%`); the form shows
  what comes off and what the line comes to (`parseDiscount`,
  `discountCents` in `lib/discount.ts`, the same half-up rounding the
  database uses). Line totals, tax and what a buyer owes are after the
  discount. Show a line's discount with `invoiceLineDiscount` ("less 10%
  ($7.50)"). A credit line's discount must leave something owed;
  `discount_too_large` explains a refusal.
- **Returns and refunds** (migration 0029). `ReturnForm` in
  `components/return-form.tsx` is a "Return" button on each product sale
  of a day, each open or settled credit sale, and each invoice line; it
  asks the date it came back, how many, for a credit sale whether the refund
  comes off what the buyer owes or is paid back, whether it goes back on
  the shelf, and why, and shows the refund before saving (`refundFor` in
  `lib/revenue/refund.ts`, the database's rounding). Returns are listed on
  the day they came back (`day.returns`) and on their invoice
  (`listReturnsForInvoice`), with `VoidReturnForm` for administrators and the
  owner. A day's product sales and credit received are after cash refunds;
  `DeferredSaleRow.returnedCents` and `InvoiceSummary.returnedCents` are
  what returns took off what is owed, and statements have `return` entries.
  A credit return off the account that is more than is still owed pays the
  rest back (migration 0041: `SaleReturn.cashBackCents` and
  `cashBackTaxCents`); say how with `refundedHow` and count cash with
  `paidBackCents` (`lib/revenue/returns.ts`), never by `method` alone.
  Refusals: `return_too_many`, `return_not_of_sale`, `refund_too_large`,
  `return_fixed`, `return_line_fixed` (a sale line's product, size, price,
  tax or discount while a return stands) and `refund_needs_payment` (voiding
  or lowering a credit payment below what was paid back).
- **Stocktakes and adjustment reasons** (migration 0030). "Adjust count"
  asks a Reason (`ADJUSTMENT_REASONS` and `ADJUSTMENT_REASON_TEXT` in
  `lib/products.ts`) as well as what happened; stock entries show it.
  `/stock/count` is the stocktake: `StocktakeForm` in
  `app/stock/count/stocktake-form.tsx` lists every product (by variant where
  it has them) with what the books say, a count box and the difference as it
  is typed, keeps the count in the browser's storage until it is saved, and
  sends the counted lines as JSON. Saving leads to `/stock/count/[id]`, which
  shows what was counted, differences first. The reports page has "Stock
  counted up or down" by reason, valued at cost for the owner. A count's
  "books say" is the stock at the end of its date (migration 0041). Refusals:
  `adjustment_reason`, `stocktake_fixed`.
  `/stock/count/sales` is Sales from a count (migration 0049):
  `CountSalesForm` in `app/stock/count/sales/count-sales-form.tsx`, for
  `revenue:write`. Each row has Left, Given away, Damaged and Price (prefilled
  from the saved price), and shows what sold and its takings as it is typed;
  a row's problem ("Enter the price", "More than the books hold", "Whole units
  only", "No “Each” size to sell by") keeps Record sales disabled. The draft
  is kept in the browser (`lib/count-sales-draft.ts`). Saving leads to
  `/stock/count/[id]`, which for a count of kind 'sales' shows sold, given
  away and damaged instead of differences. A day's Product sales has a
  "From a count" link to `/stock/count/sales?on=<date>`. Refusals:
  `count_sales_rules`, `count_more_than_books`, `count_needs_price`,
  `count_no_each`.
- **Profit and loss** (migration 0031, `/profit`, owner only: `cost:read`).
  `app/profit/page.tsx` reads `getProfitAndLoss` (`lib/reporting/profit.ts`)
  and lays it out as a two-column statement (`.statement` in
  `app/globals.css`): revenue, cost of goods sold (stock at the start, the
  expenses of categories that buy stock, stock moved in from and out to
  other shops (`movedInCents`, `movedOutCents`, rows shown only when not
  zero, also in the PDF), less stock at the end, valued at today's cost),
  gross profit, running costs by category, net profit. Credit sales and
  supplier bills count when earned or owed, not when paid: the revenue line
  is `CREDIT_SALES_LABEL` ("Credit sales"), a cost line's count comes from
  `entriesLabel(line)` ("2 expenses and 1 bill"; `ExpenseLine.bills`), a
  written-off credit sale adds a running cost line `WRITTEN_OFF_LABEL`, and
  every copy of the statement ends with `TIMING_NOTE` (all in
  `lib/reporting/profit.ts`; do not retype them). Stock is valued at what
  each product cost on the day (migration 0045, `product_costs`), not at
  today's cost, so the notes say "on the day". The
  Lists page has a "Profit and loss" setting on each expense category for the
  owner (`CategoryStockForm`, `categoryStockAction`): "Count as stock bought"
  or "Count as a running cost". Refusal: `category_stock`. The same form has
  a second button (migration 0042, `categoryOutsideProfitAction`): "Not a
  business cost", and "Count as a running cost" to take it back; the two
  buttons sit in `.inline-forms`, and a category that is one offers only the
  way back. Refusal: `category_outside_profit`. Expenses of such a category
  are `ProfitAndLoss.notCosts` / `notCostsCents`: in no figure, and a
  "Paid out, not a business cost" section after net profit on the page, the
  all-shops table, the PDF and the CSV, shown only when there are some
  (`NOT_COSTS`, `NOT_COSTS_NOTE` in `lib/reporting/profit-business.ts`).
- **Till check** (migration 0047). The day page has a "Till check" panel
  (`#till-check`, in "Jump to"). Unchecked, its head has a "Check the till"
  `FinancialAction` holding `TillCheckForm`
  (`app/days/[date]/till-check-form.tsx`, form "Check the till": fields
  `float` "Cash at the start", `cashIn` "Cash taken", `cashOut` "Cash paid
  out", `counted` "Cash counted", `notes`; button "Record till check";
  `saveTillCheck`). The form shows "Should be in the till" and "Result" as
  figures are typed; say the result with `tillVerdictText` from
  `lib/revenue/till-verdict.ts` ("Over by", "Short by", "Balanced"), never
  retyped. Checked, the panel shows the figures (group "Recorded till
  check"; the result's `dd` has `data-till="off"` when over or short) and,
  for `revenue:void`, `VoidTillCheckForm` ("Void", form "Void the till
  check", `voidTillCheckAction`). Reports has a "Till checks" table when the
  range has any. Refusal: `till_check_rules` (SC091).
  `tests/e2e/till-check.spec.ts` uses these names.
- **Other money in** (migration 0044, `/money-in`, first in the folded Admin
  section of the menu, for `money-in:write`: administrators and the owner; a member gets
  the 403 page). `MoneyInForm` and `VoidMoneyInForm` are in
  `app/money-in/money-in-forms.tsx`, saved by `saveMoneyIn` and
  `voidMoneyInAction`. The form's Kind select (`capital`, `borrowed`,
  `refund`, `income`, `other`) starts unchosen; only a refund shows
  `ExpenseCategoryFields` (category and supplier, both required then), and
  the other kinds send neither. Entries are never edited: the row's only
  action is Void, with a reason, and a voided row stays listed (`quiet`,
  amount struck through, "Voided: reason" in the notes). Refusals:
  `money_in_rules` (SC090) and the usual shop, date and closed-period ones.
  On profit and loss a refund is `ExpenseLine.refundCents` on its category's
  line (the line shows the cost less the refund and may be below zero; the
  count reads ", less X refunded"), and the other kinds are
  `ProfitAndLoss.paidIn` / `paidInCents`: a "Paid in, not revenue" section
  after "Paid out, not a business cost" on the page, the all-shops table,
  the PDF and the CSV, shown only when there are some (`PAID_IN`,
  `PAID_IN_NOTE`, `REFUND_NOTE`). The accountant's files gain "Other money
  in" (`money-in`).
- **Other income** (migration 0054): money in of kind `income` ("Other
  income": rent received, a fee, a commission) is revenue. The `other_income`
  view is loan interest received plus standing `income` entries, and replaces
  `loan_interest_received` in every revenue figure. The field once named
  `interestRevenueCents` (day, `getRecentDays`, Reports periods and totals,
  `getRangeBreakdown`) is now `otherIncomeCents`, and profit and loss's
  `interestCents` is `otherIncomeCents`. Every label that said "Loan
  interest" for that figure says "Other income" (day breakdown, home column,
  Reports column, chart series, report CSV and PDF, profit and loss). The
  money-in page shows an "Other income" stat, "counted as revenue", only when
  there is some. `income` is not in `ProfitAndLoss.paidIn`.
- **Supplier bills** (migration 0032, `/bills`, `/bills/[id]`, under Trade
  for everyone). `BillForm`, `PayBillForm`, `PaySupplierForm` and `VoidBillForm` are in
  `app/bills/bill-forms.tsx`; the bill form reuses `ExpenseCategoryFields`
  with `payeeLabel="Supplier"`. The list shows what is owed (stats and "Owed by
  age", in the invoices' `.invoice-ageing` layout) and To pay or Paid; a
  bill's page shows its payments, each an expense. "Pay supplier" (shown
  when someone is owed) pays one amount across a supplier's bills, oldest due
  first (`paySupplierAction`). Refusals: `bill_rules`, `bill_payment`, and
  more than the supplier is owed.
- **Repeating bills** (migration 0033, the "Repeating" tab of `/bills`).
  Forms are in `app/bills/schedule-forms.tsx`, actions in
  `app/bills/schedule-actions.ts`. `NewScheduleForm` and `EditScheduleForm`
  (administrator or owner, `bills:schedule`) reuse `ExpenseCategoryFields`
  with `payeeLabel="From"`, which now takes `initialCategoryId` and
  `initialPayeeId` for a form that changes something saved; the page adds a
  schedule's own category and payee to the lists so they are always on
  offer. Once a period is added or skipped, cycle and first date are shown
  disabled and sent as hidden fields. "Repeating bills due" sits above the
  bill lists for anyone with `revenue:write`: each row has `AddDueBillForm`
  ("Add", or "Record paid" for one paid automatically, which sends the
  schedule's amount and due day) and `SkipDueBillForm`; `AddAllDueButton`
  shows when more than one has a known amount. Row actions sit in
  `.bill-due-actions`. Refusals: `schedule_rules`, `schedule_period`, and a
  period someone else added first. At 60rem and narrower both tables
  (`.bills-due`, `.bills-schedules`) lay each row out as a slip with CSS
  grid instead of the usual label and value card: category (and cycle) as
  an eyebrow, the name and the figure on one line, the dates on one quiet
  line, then actions at least 44px tall. That layout addresses cells by
  position, so adding, removing or reordering a column in either table
  means updating the `nth-child` rules in the "Repeating bills" block of
  `app/globals.css`. Words that only the slip needs ("Due ", "Next bill ")
  go in `.card-prefix`, and what only the table needs goes in
  `.table-only`. A schedule's state is a `.badge`. The two switches on the
  set-up form are `.schedule-option` rows inside `.schedule-options`. The
  phone layout is measured in `tests/e2e/bill-schedules.spec.ts`. A
  schedule with live skips has `skipped` (period and reason); for
  `revenue:void` its row shows `SkippedPeriodsButton` ("Skipped (n)"), a
  dialog listing each with `TakeBackSkipForm` (`voidBillSkipAction`, a
  reason). The list is `.skip-list`. Refusal: `skip_fixed`. A bill
  payment's expense cannot be corrected to another category or payee or
  into pay (`bill_payment_fixed`).
- **Invoices** (migration 0008, `/invoices`, `/invoices/[id]`,
  `/api/invoices/[id]/pdf`) put several lines of one sale under one number.
  Each line is an ordinary product sale (cash) or credit sale (credit) with an
  `invoice_id`, so it shows on its day and in reports as before; the day page
  links a line to its invoice. The form names a line's fields
  `lines.0.productId`, `lines.0.sizeId`… (`SaleGoodsFields` takes
  `namePrefix`; `ProductPicker` and `SizeField` take `name`), and errors come
  back under the same keys. A fieldset with `data-review-group="Line 1"`
  labels its fields "Line 1 · Product" in the review dialog. Cash needs
  Products & stock, credit needs Credit and a buyer; a cash invoice may name a
  buyer. The number is `prefix + sequence` from one series for the business,
  set by the owner in Settings → Invoice numbers, never reused. The database
  keeps every live line on its invoice's shop, date, kind and buyer, and
  keeps an invoice's number, kind and shop: SC042, `invoice_mismatch`. A
  payment against a credit invoice pays its lines oldest first; voiding an
  invoice voids every line (refused while a line has payments, SC004).
- **Invoices to companies** (migration 0013). An invoice may be saved as a
  **draft** (`addInvoice(..., { draft: true })`; the new-invoice form's
  second submit button sends `intent=draft`): no number (`number` is null,
  show "Draft" via `invoiceLabel`), no lines and no stock, only
  `draftLines`, its lines as typed, which refill the form
  (`InvoiceForm draft={...}`, action `saveDraftInvoice`). Issuing
  (`issueInvoiceAction`: `id`, `version`, `businessDate`) gives it its
  number and writes its lines; a line that no longer passes comes back as
  `fieldErrors` like `lines.0.quantity`. An issued invoice is never a draft
  again (SC046, `invoice_issued`). Each invoice has a derived `status`
  (`draft`, `unsent`, `sent`, `part_paid`, `overdue`, `paid`,
  `written_off`, `void`; words from `invoiceStatusText`, badge in
  `app/invoices/status-badge.tsx`) and `daysOverdue`; `ageing()` buckets
  what is owed. `paymentTermsDays` (0 = due on receipt) sets the due date
  from the invoice date; `customerReference` is the buyer's PO number;
  `sentOn` is recorded by `markInvoiceSentAction`, even after the
  invoice's month is closed (it is the one change a closed period allows). The seller's details
  are business settings (`invoiceDetails`, Settings → Invoice details,
  owner only) and a buyer's billing details are on the buyer (Lists →
  Buyers, `BuyerDetailsForm`). Both are copied onto the invoice when it is
  issued (`seller`, `billTo`) and never change after (SC045); a draft
  shows the current ones (`currentParties`). The app does not email
  invoices: the owner downloads the PDF and marks it sent.
- **Sales tax** (migration 0016). The owner keeps rates in Settings → Sales
  tax (`TaxRatesForm`: form "Add a sales tax" with "Tax name", "Percent",
  "Add tax"; each rate a form "Sales tax <name>" with "Name", "Percent" and a
  "Charged" checkbox; rates are switched off, never deleted; owner only,
  SC023) and pick the one a new invoice starts with (`defaultTaxRateId`).
  `InvoiceForm` takes `taxRates` and `defaultTaxRateId`; its "Sales tax"
  select is field `taxRateId`, and each line has a "Taxed" checkbox (hidden
  field `lines.N.taxable`, "false" when unticked). A buyer with a "Sales tax
  exemption number" (`taxExemptNumber`, on `BuyerDetailsForm`) is charged
  none: the select is disabled. The database refuses an off rate, a rate on
  an exempt buyer and a line percent other than 0 or the invoice's (SC047,
  `invoice_tax`). `InvoiceSummary` has `subtotalCents`, `taxCents`,
  `taxName`, `taxPercent`, and `totalCents` now includes tax; each line has
  `taxCents` and `taxPercent`. Label the tax with `invoiceTaxLabel` from
  `lib/revenue/invoice-text.ts`. Revenue figures exclude tax; reports have
  `Report.tax` (rows of `name`, `percent`, `cents`), shown as "Sales tax
  collected". `tests/e2e/sales-tax.spec.ts` uses these names.
- **Sales tax in counter takings** (migration 0046) **and takings held for
  others** (migration 0053). On the Shops page each trading line has a form
  "What the takings of <line> are" (`LineItem` takes `taxRates`; select
  `taxRateId` labelled "Takings of <line>": "Sales, no tax" (or "Sales" with
  no rates) as `''`, "Sales with <tax> (<n>%)" per rate, and "Held for
  others, such as tips" as `held`; button "Save", `lineTaxAction`).
  `RevenueLine.held` marks a held line: the day form says "Held for others,
  such as tips: in the till, not revenue." under it, `counterColumns` gives
  it no column, the day's recorded figures add "Held for others" with
  "Revenue" after, and `CounterRevenue.lines` carry `heldCents`. Reports
  has a "Held for others" table (`Report.held`). Amounts typed on the day form are takings with the tax in them;
  `RevenueLine.tax` (`name`, `percent`) gives the hint under a taxed line's
  field. A day's `CounterRevenue.lines` carry `taxCents` and `taxPercent`,
  `counterRevenueCents` and every report figure are after tax, and
  `counterRevenue.amountCents` is still what was typed. The counter export
  has "Takings", "Sales tax in takings", "Held for others" and "Revenue"
  columns.
  `tests/e2e/shop-management.spec.ts` uses these names.
- **Sales tax on product sales** (migration 0050). In Stock → Product types,
  "Manage type" has a form "Sales tax on <type>" (`ProductTypeTaxForm`,
  select `taxRateId` labelled "Sales tax", "None" first, button "Save tax",
  `saveProductTypeTax`, owner only), shown only when a rate exists; the
  type's row says the tax after how it is sold. Settings → Sales tax's form
  is now "Sales tax choices" (button "Save tax choices") with a "Prices"
  select (`pricesIncludeTax`: "added" or "included";
  `BusinessSettings.pricesIncludeTax`). A day's `BulkSaleRow` has `taxName`,
  `taxPercent` and `taxIncluded`; `lineTotalCents` is before tax either way,
  and the line shows "+ <tax> <name>". `tests/e2e/product-sale-tax.spec.ts`
  uses these names.
- **Sales without stock** (migration 0051). A day's sales section has an
  "Other sale" button (or "Record sale" with Products & stock off, when the
  section is titled "Sales") opening `ChargeSaleForm`: form "Add a sale
  without stock" with "What was sold" (`charge`, a datalist of past labels
  from `listPastChargeLabels`), "Quantity", "Unit price", "Discount (amount
  or %)" and, when a rate exists, "Sales tax" (`taxRateId`); action
  `saveChargeSale`. A charge with no invoice gets "Correct or void"; its
  correction entry has `charge: true` and fields `quantity`, `unitPrice`,
  `discount`. `tests/e2e/day-charges.spec.ts` uses these names.
- **Volume units** (migration 0052). `unitKind` is now `'weight' | 'volume' |
'count'`. A volume type's `measureUnit`/`costUnit` are `ml`, `l` or `floz`
  (`MeasureUnit`; `WeightUnit` stays the four weight units). Test "is it
  measured?" with `isMeasured(kind)`, never `unitKind === 'weight'`; list a
  kind's units with `unitsOf(kind)`; write a unit with `unitSymbol(unit)`
  ("L", "fl oz", never the raw `l`/`floz`) or `costUnitSymbol(type)`; the
  base unit is `baseUnitOf(kind)` (g or ml). A sale sold by its measure is
  labelled `byMeasureLabel(kind)` ("By volume" for volume), still sent as
  `sizeId=weight` with `weight` and `pricePerUnit`; its field reads "Amount
  (fl oz)" rather than "Weight". "Add type" offers "By volume (ml, L, fl
  oz)", with "Amounts in" starting at ml and "Cost per" at L. The Stock page
  shows a "By volume" stat only when a volume product exists.
  `tests/e2e/volume-units.spec.ts` uses these names.
- **Charge lines** (migration 0017). An invoice line may be a charge that
  is not stock: delivery, a service, a fee. `InvoiceForm` has an "Add a
  charge" button beside "Add a line"; a charge line (`ChargeFields`) has
  "Charge" (field `lines.N.charge`, up to 80 characters), "Quantity" and
  "Unit price", and the same "Taxed" box. A charge is taxed, owed, paid,
  voided and counted as revenue as goods are, but takes no stock and has no
  product or cost. Rows carry `chargeLabel` (invoice lines, day-page sales,
  credit sales); `goodsLabel` and `invoiceLineGoods` print the label alone,
  and the goods fields are blank strings. A charge is never corrected on its
  own: the corrections page says to void the invoice, and the day and Credit
  pages offer no correction link for one. `tests/e2e/charge-lines.spec.ts`
  uses these names.
- **Customer statements** (no migration). The Invoices page has a
  "Customer statement" panel (form "Customer statement": "Buyer", "From",
  "To", "Download statement"), shown with Credit on and at least one buyer.
  It is a plain GET to `/api/statements?buyer=&from=&to=`, which answers a
  PDF (`lib/revenue/statement-pdf.ts`), 400 for no buyer or a period ending
  before it starts, and 404 for a buyer not of the current shop.
  `getStatement` (`lib/revenue/statements.ts`) gives the opening balance,
  entries (`invoice`, `sale`, `payment`, `write_off`, each with
  `chargeCents`, `creditCents` and the running `balanceCents`; words from
  `statementEntryText`), the closing balance and its `ageing`. Age labels
  for both the page and the PDF are `AGE_BUCKET_TEXT` in
  `lib/revenue/invoice-text.ts`. `tests/e2e/statements.spec.ts` uses these names.
- **Variants** (migration 0009): a product may come in sizes or colours
  ("M / Red"), each with its own stock (`product.variants`, each with
  `label`, `onHand`, `isActive`; `onHand` of the product is their sum). They
  are added, renamed and retired in the product's "Manage product" dialog
  (`VariantsPanel`). Once a product has a variant, every sale, receipt and
  count of it names one: `VariantField` (`components/variant-field.tsx`,
  field `variantId`, label "Variant") appears after the product only when it
  has active variants, and the stock shown on the sale form is the variant's.
  The database refuses a line with none (SC043, `variant_choice`), a retired
  one for new entries (SC043), one of another product (`variant_not_of_product`),
  a duplicate label (`variant_taken`), and a product's first variant while it
  has stock not counted by variant (SC044, `variant_rules`). A sale copies the
  label (`variantLabel` on day, credit and invoice rows); show it with
  `goodsLabel` from `lib/products.ts`. The sale form's size select is
  labelled **"Sold as"** (placeholder "Choose how it is sold"), so "Size"
  never reads as a garment size; the delivery check keeps "Size".
- **Stock per shop** (migration 0010): each shop has its own stock and
  sells only that. `listProducts({ shopId })` gives `onHand` (and each
  variant's) for that shop, plus `onHandAllShops`; without `shopId` it is the
  install's total. Pages that sell or receive pass the current shop's id.
  `OnHand` shows the shop's amount, a "below zero" badge for a shop that sold
  stock another received before this change, and "… in all shops" when given
  `allShops`. **"Move stock"** on the Stock page (only with another trading
  shop) opens `TransferStockForm`: "Product", "Variant", **"To shop"**, **"Date
  moved"**, **"<Units|Grams…> moved"**, "Notes" and a "Move stock" button; it
  flags "Only … in stock here". A transfer is a stock entry of kind
  `transfer` with `toShopId`/`toShopName`, listed as "Moved to <shop>" and
  corrected or voided from the shop it left. The database refuses moving
  more than the shop has (`insufficient_stock`), to the same shop
  (`transfer_same_shop`), to a retired shop, and, for everyone, into a closed
  period at either shop. A shop that still holds stock cannot be retired
  (SC049, `holds_stock` on the Shops page): its stock is moved or counted
  down first. The amounts `listProducts` returns are read from running
  totals the database keeps (`stock_balances`, migration 0015); nothing in
  the interface changes, and the app never writes them. `tests/e2e/shop-stock.spec.ts` uses these names.
- A **product** is a type, a brand and a name ("Name" in the interface,
  `variety` in code; it used to be "strain"); all three are required. Its
  cost is per its type's
  cost unit or per unit, and **only the owner sees it** (`can(user, 'cost:read')`).
- Stock is kept in the type's own unit and is **never added across units**:
  the Stock page has a "By weight" and a "By count" stat, not one total.

What the interface has:

- **`/stock`**: receive stock ("Kilograms received", "Grams received" or "Units received"; a weight
  product also gets "+ QP", "+ HP"… buttons from its type's sizes), adjust a
  count with a reason, the product list, a **Product types** section ("Add
  type", and "Manage type" to add or retire sizes or retire the type), and
  recent stock entries. The owner also sees "At cost", a "Cost per kilogram"
  (or pound, ounce, gram, unit) form per product, and a "Stock at cost" stat.
  "Add type" has "Amounts in" and "Cost per" selects while "Sold" is "By
  weight".
- **`ProductPicker`** (`components/product-picker.tsx`) takes one `Catalog`
  (`products`, `types`, `seesCost`, `brands`, `varieties`). Its "Add a
  product" dialog has "Product type", "Brand", "Name" and, for the owner,
  "Cost per pound" or "Cost per unit".
- **`SaleGoodsFields`** (`components/sale-goods.tsx`) adds a "Size" select of
  the product's type's active sizes. A type with one size (every count type)
  shows it as text with a hidden `sizeId` instead of a select. It then says
  what the sale uses and leaves in the product's unit, flags "Only … in
  stock", and on the owner's form adds the cost and profit.
- **`SizeField`** (`components/size-field.tsx`) is that size select on its
  own; `SaleGoodsFields` and the pack form both use it.
- **`/deliveries`** ("Delivery checks", nav "Deliveries"; `/packs` redirects
  here): "Check a delivery" picks a **Product** with `ProductPicker` (its hint
  says checking a delivery does not change stock), then a **"Size"** of the
  product's type, then "Expected" and "Actually received". The table has a
  "Size" column. Delivery checks never change stock. Keep those names;
  `tests/e2e/expenses-and-packs.spec.ts` uses them. In code the feature key is
  still `packs`, the table `pack_receipts` and the correction kind `pack`.
- **Wording:** user-facing text says "Product sales" (never "Bulk sales") and
  "Delivery checks" (never "Packs"). The names are fixed for every install,
  not a setting. Code identifiers (`bulk_sales`, `bulkRevenueCents`) keep their
  names.
- **Never pass cost to a non-owner.** `listProducts({ withCost })` leaves it
  out unless asked; pass `can(user, 'cost:read')`, never `true`. Cost has its
  own capability, apart from `pay:read` (who was paid what); the owner holds
  both, and a page checks the one that matches what it shows.
- **Owner only:** "Cost" and "Profit" columns and a "Bulk profit" stat on the
  day page, and "Bulk profit" on Reports. Reports list product sales by product,
  with each amount in its own unit.
- **Write amounts with `amountText(amount, unitKind)`** from `lib/products.ts`
  ("1,344 g (3 lb)", "12 units"), and a product with `productLabel` ("Brand ·
  Name (Type)"). Never add grams to units.
- **Keep the accessible names** "Product", "Size", "Product not listed? Add a
  product", "Add a product", "Product type", "Name", "Add product", "Receive
  stock", "Adjust stock", "Grams received", "Units received", "+ LB", "Cost per
  pound", "Cost per unit", "Cost per pound of <product>", "Product types", "Add
  type", "Add a product type", "Type name", "Sold", "Manage type". The tests
  in `tests/e2e/stock.spec.ts` use them.
- **Tests that record a bulk or credit sale** must choose a product and a
  size: `chooseProduct(form)` and `chooseSize(form, 'QP')` from
  `tests/e2e/product.ts` pick the seeded "E2E Supply · E2E Strain (E2E
  Coffee)", which has stock for the whole run.

---

## 9. The backlog

Open interface work, roughly in priority order. Check each item against the
code before starting, because some may be partly done.

| Item                                                                                                                                        | Boundary                        |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Field errors linked to their inputs (`aria-invalid`, `aria-describedby`), and focus moved to the first one                                  | Yours                           |
| Pending labels and disabled fields on the Credit and Loans forms                                                                            | Yours                           |
| Tap targets under 44px on a phone                                                                                                           | Yours                           |
| Focus lost when the correction review step opens                                                                                            | Yours                           |
| The phone ledger previews the oldest rows and hides the newest                                                                              | Yours                           |
| `loading.tsx` skeleton inside the frame (route-group layout)                                                                                | Yours; plan it first            |
| Open any particular day; link report rows to their days                                                                                     | Yours if it's links only        |
| Change-shop flow, date formats, empty charts, layout of Net, PDF button styling, weight wording, tab titles, skip link, muted-text contrast | Mostly yours                    |
| A credit payment is always dated today                                                                                                      | Needs an action change: **ask** |
| Lists that grow without limit                                                                                                               | Needs query limits: **ask**     |
| The reports chart at weekly grouping is cramped at 390px                                                                                    | Yours                           |
| Some pairs among `--series-1..3` are weakly separated for colour-blind readers                                                              | Yours; re-validate any change   |

---

## 10. When to stop and ask the owner

- The change needs a file from the "not yours" table.
- A test you didn't write fails and the obvious fix is to change its assertion.
- You want a new dependency, a new route, or to change who can see something.
- Anything would involve `/opt/statcat`, port 3000, a non-`_test` database, or a
  secret file.
- A backlog item and the current code disagree about how something
  should behave.
