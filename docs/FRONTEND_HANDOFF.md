# Frontend handoff

**Audience:** an agent or developer picking up **interface work only** on
Statcat, without reading or changing the backend.

**The one-line brief:** you may change how this application _looks_; you may not
change what it _records_, who may see it, or what the tests assert.

---

## 1. What this application is

A revenue dashboard installed once per customer business, self-hosted on the
customer's own machine or VM and reachable only over a private Tailscale
network. It is not a public website and has no anonymous surface. A handful of
staff use each install, often standing behind a counter on a phone.

It records, per business day: counter revenue, product sales by product, expenses
by category, and pack receipts from suppliers. It reports over arbitrary date
ranges and exports CSV and PDF.

The database enforces its own rules — integer cents, append-only audit trails,
no hard deletes, closed accounting periods. **None of that is your concern, and
none of it is reachable from the files you should be editing.**

---

## 2. The boundary

### Yours to change

| Path                                                                            | What it is                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `app/globals.css`                                                               | The entire design system. ~1,250 lines, all of it yours.            |
| `components/*.tsx`                                                              | Shared presentational components.                                   |
| `app/**/page.tsx`                                                               | Page composition — layout, headings, which component renders where. |
| `app/deferred/*`                                                                | The credit ledger page and its forms.                               |
| `app/loans/*`                                                                   | The cash loans page and its forms (administrators and the owner).   |
| `app/**/*-chart.tsx`, `app/revenue-trend.tsx`, `app/expenses/expense-trend.tsx` | Chart components.                                                   |
| `app/**/*-forms.tsx`, `app/expenses/quick-expense.tsx`                          | Form markup and labels.                                             |
| `lib/reporting/axis.ts`                                                         | Chart axis scaling. Presentation, despite living in `lib/`.         |
| `lib/reporting/compare.ts`                                                      | Period-over-period trend maths for the stat chips.                  |

### Not yours

| Path                                              | Why                                                                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `lib/db/**`, `drizzle/**`, `migrations`           | Schema and database access.                                                                                           |
| `lib/auth/**`                                     | Sessions, password hashing, authorization.                                                                            |
| `lib/revenue/**`, `lib/setup/**`                  | Business rules and validation.                                                                                        |
| `lib/reporting/*.ts` (except the two named above) | Queries, CSV, PDF generation.                                                                                         |
| `app/**/actions.ts`                               | Server actions. Call them; do not change their signatures or behaviour.                                               |
| `app/api/**`                                      | Route handlers.                                                                                                       |
| `ops/**`, `compose*.yaml`, `Dockerfile`           | Deployment.                                                                                                           |
| `tests/**`                                        | See §6 — you may need to _read_ these, but changing a test to accommodate a redesign is almost always the wrong move. |

If a change you want to make requires touching the right-hand column, that is
the signal to stop and ask rather than to proceed.

---

## 3. Hard constraints

These are not style preferences. Each one breaks the build, the deployment, or
a security property if ignored.

### 3.1 No external resources — the CSP forbids them

`next.config.ts` sets `default-src 'self'`. There is no CDN, no Google Fonts, no
Tailwind Play script, no external image host. Anything fetched from another
origin is blocked by the browser with no visible error, so it will look like
your CSS simply did nothing.

- **Fonts:** system font stack only. If you want a typeface, it must be
  self-hosted in `public/` and served from the same origin.
- **CSS/JS libraries:** must be an npm dependency compiled into the bundle.
- Do not relax the CSP to make something work.

### 3.2 No native dependencies

The production image is **cross-built for ARM64** on an x86 CI runner. A package
carrying a platform-specific binary compiles fine in CI and then fails on the
install machine. This is why the project uses `scrypt` rather than Argon2 and `pdfkit`
rather than a headless browser.

Before adding any dependency, check that it is pure JavaScript.

### 3.3 Server components stay server components

Pages are React Server Components and query the database directly. Adding
`'use client'` to a page would pull database code — and potentially a connection
string — into the browser bundle.

`npm run check:bundle` fails the build if anything server-only reaches the
client. If you need interactivity, extract the interactive part into its own
small `'use client'` component and keep the page a server component. The
existing charts are the pattern to copy.

### 3.4 Money is integer cents

Every amount in this codebase is an integer number of cents. Never convert to a
float, never do arithmetic on a formatted string. Render with `formatCents()`
from `lib/money`. Money is displayed with `font-variant-numeric: tabular-nums`
so columns line up — the `.numeric` class does this.

### 3.5 Accessibility is load-bearing, not decorative

The end-to-end suite locates elements by their **accessible names**. A
decorative change that removes a label or a heading does not just hurt a screen
reader — it fails CI. See §6.

---

## 4. The design system

### 4.1 Tokens

Everything is a CSS custom property defined at the top of `app/globals.css`.
**Never hard-code a colour in a component.**

- Surfaces: `--page`, `--card`, `--sunken`, `--raised`, `--rail`
- Ink: `--ink`, `--ink-secondary`, `--ink-muted`
- Lines: `--line`, `--line-strong`
- Interaction: `--accent`, `--accent-hover`, `--accent-ink`, `--accent-wash`
- Chart series: `--series-1`, `--series-2`, `--series-3`
- Status: `--good`, `--warn`, `--critical` and their `-wash` variants
- Shape: `--radius-lg`, `--radius`, `--radius-sm`, `--radius-pill`
- Depth: `--shadow-card`, `--shadow-raised`

### 4.2 Dark mode is chosen, not inverted

Every token is **restated** under `@media (prefers-color-scheme: dark)` with a
value selected for the dark surface. Do not implement dark mode by filtering,
inverting, or algorithmically darkening. If you add a token, add its dark value
in the same commit, and check the result — a colour that reads well on white
frequently glares on near-black.

### 4.3 The chart palette is validated, not chosen by eye

`--series-1/2/3` were checked against both surfaces for colour-vision
separation, chroma, lightness banding and contrast. If you change a series
colour, re-validate it rather than trusting your eye.

Rules that must hold for any chart you add:

- **One y-axis. Never two.** Two measures on different scales become two charts,
  small multiples, or one indexed to a common base. Both series on the current
  home chart are money, which is the only reason they share an axis.
- **The axis starts at zero.** `moneyAxis()` in `lib/reporting/axis.ts`
  guarantees this, and picks a round _step_ so every label is readable. It
  takes the business's money format, so the labels use its currency.
- **Every chart sits above or beside a table carrying the same figures.** This
  is what makes the chart optional rather than the only way to read the data.
- **Identity is never colour alone.** Legends are present, and the trend chips
  carry an arrow glyph as well as a colour.
- **No animation.** All charts pass `isAnimationActive={false}`. A chart that
  draws itself in over 1.5 seconds is a chart that is wrong for 1.5 seconds.

### 4.4 Components

| Component     | Use                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `AppShell`    | The frame. Fixed left rail on desktop; under 60rem a one-row header with the links behind a Menu button (`RailMenu`).   |
| `Stat`        | A headline figure. Optional `delta` chip and `spark` sparkline. `lead` marks the one or two figures to land on first.   |
| `DataTable`   | Every table. Pass `title`/`action` to get a panel head.                                                                 |
| `Sparkline`   | Pure SVG, server-rendered, no client JavaScript.                                                                        |
| `Delta`       | The trend chip. Pass `upIsGood={false}` for spend, where a rise is bad.                                                 |
| `RangePicker` | The range of days a page shows: arrows either side of the range in words, with quick ranges and exact dates in a panel. |
| `ChartLegend` | Written out rather than generated, so order and markup are ours.                                                        |

Layout classes: `.panel` + `.panel-head` + `.panel-body` for a titled card;
`.toolbar` for a filter bar; `.stats` for a KPI row; `.segmented` for a set of
mutually exclusive links. A range of days is always `RangePicker`
(`components/range-picker.tsx`), never dates or chips laid out on the page.

### 4.5 Tables become cards on a phone

Below 640px `.stack-on-mobile` restacks each row into a labelled card. The
labels come from `data-label` attributes that `DataTable` renders from the
column definitions, so the desktop and phone views cannot disagree. If you
hand-roll a table, you lose this.

A table that grows with the chosen range passes `ledger` instead: on a phone
each row is one line with a single figure and a hairline for its share, which
opens to the rest, and only the first lines are shown until "Show all" is
tapped. The reports period and product tables and the home page's daily
breakdown use it. Both views are drawn from the same rows and columns.

### 4.6 Shared interaction and empty-state conventions

- `AppShell` starts with a keyboard-visible **Skip to content** link. Its
  `#main-content` target is the focusable content wrapper around the page.
- Phone `.form-actions` use full-width buttons and put helper copy on its own
  row. Search uses a full-width submit button on phones. Credit payments and loan repayments
  stack a labeled amount input and button below the outstanding balance.
- Day shortcuts link to Counter, Product sales, Expenses, Credit payments, and
  History on mobile and desktop. A new day starts with the counter form. Once
  counted, Revenue, Expenses, and Net lead, with source detail under Revenue
  breakdown. Record sale and Record expense open dialogs beside their ledgers
  and preserve the draft when closed.
- Credit and Loans show the new-entry action beside the heading and open
  balances first. The row keeps payment separate from management. Management
  opens correction and write-off controls for that entry, for administrators
  and the owner; a member's Credit row has no management button. Payment dialogs show
  the recording date before review.
- Expenses shows the trend and breakdowns before the ledger. Record expense
  opens the editor in a dialog and closing it keeps the draft. Notes takes a
  full row above the save action.
- The Expenses ledger shows 25 entries per page in date and ID order. Page links
  keep the range, grouping, and entry category in the URL. Date and category
  changes restart at page one. The ledger category does not change the range
  analytics. Entry tables use labeled cards through tablet width, and
  recipient summaries sit side by side on wide screens for the owner.
- Stock puts the searchable product catalog before movement history. Search
  filters the catalog only. Stock totals and product pickers still use the
  complete active catalog. Receive stock, Adjust count, and Manage product
  open dialogs with the existing role and shop checks.
- Packs leads with received units, shortfalls, fill rate, and the supplier
  breakdown. Check a delivery opens a dialog. Receipts have 25-row pages
  that retain the selected dates while supplier totals cover the whole range.
  On mobile, supplier and receipt rows expand for details.
- **Go to date** on the Days overview and day page opens the selected day.
- The menu offers **Record today** and **Reports**.
- Touch-device inputs stay at 16px even in landscape, via `pointer: coarse`.
- Empty home and expense charts show a written empty state instead of a flat
  axis of repeated zero labels.
- Reports starts with Revenue, Expenses, and Net in one summary, followed by
  the revenue chart. The range picker sits under the heading and holds the
  quick ranges, exact dates and grouping. Report options links to the exports
  beneath the chart. Detailed figures and the period ledger follow.
- The phone Reports ledger starts with the newest periods. The desktop table
  and chart use chronological order.
- Long report charts scroll within `.chart-scroll`; the legend stays outside
  the scrolling plot, and the complete figures remain in the nearby table.
- Search shows a compact result list with linked titles, matching notes, and
  amounts. Dates and entry types sit under Filters with a count of active
  filter groups. Previous and Next preserve the query and filters across
  25-result pages. Submitting the search form returns to page one.
- Corrections searches displayed reasons and actors, and filters by the date
  of the change and entry type. The 25-entry pager preserves those controls.
  Before and after values have separate columns. Counter lines stay with their
  total, and salary recipient visibility follows the existing owner check.
- Lists filters names within the active tab. Accounts filters by name or
  email. Selecting a row opens the record details, and the back link returns
  to the same results. Add actions open dialogs. Sessions are loaded for
  the selected account only.
- Accounting-period tables use `DataTable`, including captions and labelled
  phone cards.
- Credit and Loans use the shared `FinancialAction` dialog and `ReviewedForm`.
  New sales, new loans and row-level payments are opened deliberately; the
  ledger has no exposed amount inputs. Closing an editor preserves its draft.
  A first submission opens a review and only "Confirm and save" dispatches
  the existing server action. Write-offs use the same review step. Escape and
  returning to edit restore focus. Financial dialogs identify the specific
  entry and balance; keep those details when changing the layout.
- Opening a correction or void review focuses its heading. Going back restores
  focus to the review button without discarding the draft.

---

## 5. Running it

```bash
docker compose -f compose.yaml up -d db   # PostgreSQL on localhost
npm install
npm run dev                      # http://localhost:3300
```

To sign in to the development server, ask the owner for an account. The
end-to-end suite seeds its own member, admin and owner accounts in
`statcat_test`, each run with a fresh random password held only in
`process.env.E2E_PASSWORD`. No password is written in this repository. To look
at a page as each role, use a throwaway Playwright spec; see
`docs/CODEX_UI_HANDOFF.md` §5.

A member cannot see Periods. **Check both roles** — it is easy to
build a layout that only works with the admin navigation present.

### Verifying your work

```bash
npm run verify           # format, lint, types, unit tests, build
npm run check:bundle     # after build: nothing server-only in the client
npm run test:e2e         # Playwright
```

All of these must pass. `npm run verify` is what CI runs first.

### Looking at it

Screenshots beat reasoning about CSS. Drive the app with Playwright, capture
full-page shots at 1440px and 390px in both colour schemes, and **look at the
images** before calling a change done. Several bugs fixed during the last pass
— a chart series rendering black, an axis reading `$11.3k`, money inputs with
no border — were invisible in the code and obvious in a screenshot.

---

## 6. What the tests depend on

The Playwright suite finds elements by accessible name. Renaming any of the
following breaks CI:

**Buttons:** `Sign in`, `Sign out`, `Record sale`, `Record expense`,
`Record revenue`, `Record delivery check`, `Record credit sale`, `Record payment`,
`Close period`, `Review correction`, `Confirm correction at …`, `Review void`,
`Confirm void at …`, `Change shop`, `Discard`. Buttons that
add to a shop end with "at <shop>" once there is more than one shop.

**Correction pages:** `Correct or void` (link), `Correct the figures`,
`Void the entry`, the forms `Correct this entry` and `Void this entry`, and the
regions `Review the correction` and `Review the void`.

**Links:** `Days`, `Packs`, `Periods`, `Reports`, `Export CSV`,
`Download PDF`, `Download as CSV`, `Clear filter`, `Year to date`

**Headings (level 1):** the business name (`Statcat` until business
settings exist), `Last fourteen days`, `Reports`, `Packs received`,
`Not allowed`

**Other headings:** `<category> entries`

**Form labels:** `Email`, `Password`, `From`, `To`, `Date`, `Amount`,
`Category`, `Notes`, `Counted total`, `Product`, `Size`, `Name`, `Quantity`,
`Unit price`, `Brand`, `Expected`, `Actually received`, `Date received`,
`Group by`, `Paid to` (once a category is chosen: staff
for Salary, payees tagged for the category otherwise), `Paid to (salary only)`
(the owner's correction form), `Paid to (other expenses)` (every correction
form), `Paid under` (a payee's categories on Lists)

**Landmark and region labels** (`aria-label`): `Main`, `Quick ranges`,
`Report range`, `Expense range`, `Pack range`, `Totals for the selected range`,
`Breakdown for the selected range`, `Totals for the day`, `Expense totals`,
`Inventory totals`, `Record an expense`, `Check a delivery`,
`Record a credit sale`, `Credit totals`, `Lend cash`, `Loan totals`,
`Add a staff member`, `Add a payee`, `Categories for <payee>`

**Owner only:** the `Pay by person` table on Expenses, and the person on a
salary expense wherever `Paid to` shows it. Check a member and an
administrator see neither. **Everyone:** a payee, in the `Paid to` columns, the
CSV and the `Paid by payee` table (migration 0033).

**Built from data, so the exact text changes with the row:** the credit page
renders `Record a payment from <buyer>` on each payment form and
`Payment amount from <buyer>` on its input. The end-to-end suite finds one
buyer's form through those, so the _pattern_ has to survive even though the
text does not. The loans page does the same with `Record a repayment from
<borrower>`, `Repayment amount from <borrower>` and
`Write off the loan to <borrower>`.

**Chart `aria-label`s** are asserted by substring — `/Revenue by period/` must
remain in the reports chart's label.

Two traps that have already cost time:

1. **Scope your locators.** `getByLabel('Size')` once matched a void control's
   `aria-label` as well as the field. Scope to `getByRole('form', { name })` or
   `getByRole('table', { name })`.
2. **A click returns when the action is dispatched, not when it finishes.**
   Navigating straight after a form submission races the server action. Wait for
   the visible result first — `await expect(page.getByRole('status')).toBeVisible()`.

---

## 7. Where the interface could go next

Not required; these are the seams a designer would notice.

- **The reports page shows ten stat cards in two rows.** The second row
  (averages and extremes) is styled identically to the first row (totals) but is
  secondary information. A lighter treatment would restore the hierarchy.
- **The day page's two add-forms sit in unlabelled panels** below their tables.
  They read fine but are the only panels without a head.
- **`Days traded` has no sparkline** while its three neighbours do, so the card
  bottoms do not align. Either find an honest series for it or restyle the row.
- **No empty-state art or guidance.** A brand-new shop sees correct but bleak
  zeroes. A first-run state pointing at "Record today" would help.
- **The rail does not collapse on desktop.** At 1024–1200px it takes width that
  the period table would use. A collapse-to-icons toggle would need client state.
- **The pack form's name and brand fields are free-text inputs** with no
  autocomplete, so the same name can be typed three ways. A datalist would need a query, so this
  one crosses into §2's right-hand column — raise it rather than building it.
- **The PDFs share the web interface's fonts and light-theme colours**, through
  `lib/pdf/kit.ts`, which copies the tokens as hex. If the web design changes
  significantly the two will drift; aligning them means editing a file in the
  not-yours column.

---

## 8. Ground rules, restated

1. Do not change what is recorded, validated, or authorized.
2. Do not add a dependency with a native binary.
3. Do not load anything from another origin.
4. Do not make a page a client component.
5. Do not rename an accessible name the tests rely on — check §6 first.
6. Do not implement dark mode by inversion.
7. Do not give a chart a second y-axis.
8. Look at a screenshot before saying a visual change is done.
9. Run `npm run verify`, `npm run check:bundle` and `npm run test:e2e` before
   opening a pull request, and say plainly in the PR if any of them did not pass.
