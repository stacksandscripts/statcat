# Contributing to Statcat

Thank you for helping. Statcat keeps a small shop's books, so a change is
judged first on whether the books stay true, and second on everything else.

## Before you start

- For a bug, open an issue with the steps, what you expected and what
  happened. Use invented figures and names, never a real shop's data.
- For a feature or a change in behaviour, open an issue first and wait for a
  reply before writing code, so nobody builds something that cannot merge.
- For a security problem, do not open an issue. See [SECURITY.md](SECURITY.md).

## Setting up

The [README](README.md#getting-started) covers requirements and first run.
Development uses its own ports and databases and refuses the production port
and install path, so it is safe on a machine that also runs an install.

Statcat uses Next.js 16, which differs from earlier versions. Read the guide
for what you are touching in `node_modules/next/dist/docs/` before writing
Next code.

## Making a change

1. Branch off `development` and open the pull request against `development`.
   `main` only receives merges from `development`, and installs deploy
   release tags, never a branch.
2. Keep one concern per pull request.
3. Run `npm run verify` (format, lint, types, unit tests, build) and
   `npm run test:integration` before pushing. Run `npm run test:e2e` as well
   for anything that changes a page or a flow.
4. Say in the pull request which test failed before your change, and how.

### Every change ships with a test

Add a test that fails on the old code, at the layer that proves the claim:

| Layer       | Command                    | Use it for                               |
| ----------- | -------------------------- | ---------------------------------------- |
| Unit        | `npm test`                 | Pure logic, parsing, formatting          |
| Integration | `npm run test:integration` | Anything the database enforces or stores |
| End-to-end  | `npm run test:e2e`         | Pages, forms and flows in a browser      |

Integration and end-to-end suites refuse any database whose name does not end
in `_test`. Sign a seeded account in with `signIn` from `tests/e2e/sign-in.ts`,
and give an integration suite an account of its own with `addUser` from
`tests/fixtures/users.ts`, rather than writing another copy.

## Rules every change keeps

These are enforced by tests, by CI or by the database itself.

- **Money is integer cents.** No floats, no silent rounding. Input that
  cannot be parsed exactly is an error, not a guess.
- **Nothing is hard-deleted.** Records are voided with a reason, deactivated
  or merged. The application's database role has no `DELETE` privilege.
- **Every change is audited** by database triggers. The application role
  cannot write to the audit trail.
- **Invariants live in the database** as constraints and triggers that raise
  `SCxxx` error codes, not only in application code.
- **Every entry belongs to a shop.** A form names the shop it was opened for,
  and a save into any other shop is refused.
- **Corrections are a reviewed step**: edit or void, give a reason, review,
  confirm, with optimistic versioning.
- **A select always includes the record's current value**, so saving an
  unchanged form never changes the record.
- **Migrations are the source of truth.** Add a new migration rather than
  editing one that has shipped in a release. A fresh migrate creates no shops,
  no accounts and no business data.
- **No secrets and no real data** in code, tests, fixtures, issues, pull
  requests or screenshots. Never hard-code a password, token or key, even in
  a test. Use invented names and amounts.
- **Nothing specific to one business.** Shop names, categories, product types
  and branding are things an owner creates in the app, never a seed or a
  default.

## Interface changes

- Match the sibling pages and use the design tokens in `app/globals.css`.
  Do not hard-code colours.
- The business's name and logo come from its settings, never from fixed text.
- Check the page at 1280px and 390px wide, in light and dark mode. Attach
  screenshots to the pull request rather than committing them.

## Operations changes

[docs/RUNBOOK.md](docs/RUNBOOK.md) is the single source for installing,
updating and restoring. A pull request that changes any of those steps
updates the runbook in the same change.

## Licence of contributions

Statcat is licensed under the GNU Affero General Public License, version 3
(see [LICENSE](LICENSE)). By submitting a contribution you agree that it is
licensed under the same terms, and you confirm that you have the right to
submit it. Sign your commits off with `git commit -s` to state this, as
described by the [Developer Certificate of Origin](https://developercertificate.org/).
