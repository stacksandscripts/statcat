# Security posture

What protects this system, what is deliberately accepted, and what must be done
on the install machine rather than in the repository.

Statements marked **verified** were checked against the running system; the rest
describe configuration that ships in this repository.

## The perimeter

The dashboard is reachable only over Tailscale. There is no public ingress, and
Tailscale Funnel is never enabled.

- The application publishes to `127.0.0.1:3000` only (`compose.prod.yaml`).
  Tailscale Serve on the host terminates TLS and forwards to it.
- PostgreSQL publishes **no port at all**. It is reachable solely on an internal
  container network marked `internal: true`, so it has no route off the host.
  Administration is through `docker compose exec`.

### Tailscale access control

Restrict the tailnet so only staff devices can reach the dashboard. In the
Tailscale admin console, under Access Controls:

```json
{
  "groups": {
    "group:statcat-staff": ["you@example.com"]
  },
  "tagOwners": {
    "tag:statcat": ["group:statcat-staff"],
    "tag:statcat-claude": ["group:statcat-staff"]
  },
  "acls": [
    {
      "action": "accept",
      "src": ["group:statcat-staff"],
      "dst": ["tag:statcat:443"]
    },
    {
      "action": "accept",
      "src": ["tag:statcat-claude"],
      "dst": ["tag:statcat:8443"]
    }
  ]
}
```

The second rule is only for AI access (docs/RUNBOOK.md, "AI access"): port
8443 is the AI access service (for Claude Code or Codex), which answers only
to keys the owner made, and only computers tagged `tag:statcat-claude` reach
it. A key only reads, unless the owner lets it draft: then the assistant may
propose an entry, which is saved only once a person signed in to Statcat
confirms it. Leave both the rule and the tag out when AI access is off.

Tag the install machine `tag:statcat` when joining it to the tailnet. Once any `acls`
block exists, Tailscale denies everything not listed, so no rule is needed to
exclude other devices. Removing someone from `group:statcat-staff` cuts network
access without touching their dashboard account, and deactivating their account
cuts access without touching the tailnet; both are worth doing when someone
leaves.

## Authentication and sessions

- Local to the machine. No identity provider, so no external outage can prevent
  signing in.
- Passwords are scrypt hashes. Verification is timing-safe, and a missing
  account performs comparable work so the form cannot enumerate addresses.
- Sign-in limits are read from the append-only `auth_events` trail (migration
  0019), so they survive a restart. Five wrong passwords for one account from
  one address in 15 minutes lock that account **at that address only**, so
  someone else's guesses cannot lock the owner out of their own device. Twenty
  wrong passwords or unknown addresses from one address, across every account,
  lock that address out of sign-in. `npm run user -- unlock <email>` lifts an
  account's lock everywhere; an address's lock passes in 15 minutes.
- The address is the entry our own proxy appended to `X-Forwarded-For`
  (`lib/auth/client-address.ts`), counted from the right by
  `TRUSTED_PROXY_HOPS` (default 1, for Tailscale Serve). Whatever a client
  writes into the header itself is never read, so it cannot pick the address
  its attempts are counted and audited under.
- `/api/health/ready` answers anyone with the verdict alone. Its checks (which
  backups exist, how long since each succeeded) go only to a signed-in account
  that may read the Backups page.
- Two-step sign-in (migration 0020): after the password, a six-digit code from
  an authenticator app, or one of ten one-time recovery codes stored as hashes.
  Required of the roles in `TWO_STEP_REQUIRED_ROLES` (default owner and
  administrators), optional for the rest. A code is never accepted twice. Wrong
  codes count toward the sign-in limits like wrong passwords, and five end the
  sign-in. The database refuses a live session that has not proved its second
  step for an account with an authenticator (SC053). The secret is redacted
  from the audit trail.
- Emailed password reset (migration 0021), only when `SMTP_HOST` is set: a
  one-time link that lasts 30 minutes, stored as a hash like every setup token.
  The page answers every address the same way and sends after the response, so
  neither the words nor the timing say whether an account exists. Each address
  may ask ten times an hour and one account gets at most three links an hour
  (`password_reset_allowed`). Links point at `APP_BASE_URL`, never the
  request's Host header, so a forged Host cannot send someone a link to another
  site. Accounts still waiting on an invite are left alone. A new password
  ends every session, and an account with an authenticator still needs its
  code.
- The session cookie is `__Host-` prefixed, `HttpOnly`, `Secure`, `SameSite=Lax`.
  No JavaScript on the page can read it. **Verified** in the end-to-end suite.
- Sessions are rows, not tokens. Deactivating a user or changing a password ends
  existing sessions on the next request rather than when a token expires.

## Authorization

Every page, route handler and server action authorizes for itself. There is no
central middleware gate, deliberately: a gate silently covers routes added
later, whereas a missing explicit call leaves a route with no principal at all
and fails loudly. An authorization failure renders a real 403.

## The database role

The application connects as `statcat_app`, which:

- is not a superuser and does not own the schema;
- holds **no `DELETE` or `TRUNCATE` privilege on any table**, so the
  no-hard-delete rule survives a bug in application code;
- cannot write `revenue_audit` or `activity_log` directly. Audit rows appear
  because `record_audit()` is `SECURITY DEFINER`, so history can be appended but
  never forged or amended.

Migrations run as `statcat_owner`, a separate role. **Verified** in the
integration suite.

### What the database guarantees, and what it does not

The grants above, and migrations 0015 and 0016 (no `INSERT` on `app_users`;
account changes only through `SECURITY DEFINER` functions that re-check the
acting role), make the database refuse a **mistaken** application: a bug that
tries to add an account, change a role or delete history directly is stopped.

They are **not** a boundary against a **compromised** runtime role — a SQL
injection, a dependency that executes code, or a leaked `DATABASE_URL`. The
acting role those functions check is set by the caller with `set_config`, and
`statcat_app` still holds what authentication itself needs: it reads password
hashes, writes sessions and sets setup tokens. Anything that can run SQL as
`statcat_app` can make itself the owner. The second security review (2026-09-23)
found the code and this page overstating that line; both now say it plainly.
The same holds for keeping staff to their own shops (migration 0018): the
database refuses a mistaken write or session in a shop the acting account does
not work in (`SC050`, `SC051`), but it reads who is acting from the same
caller-set values, so it does not stop a compromised `statcat_app`.

Closing it would mean moving password verification into the database, so that
opening a session required proof the application could not forge. PostgreSQL
has no scrypt, so that is not a small change, and it is recorded as an accepted
risk below rather than implied away.

## HTTP protections

Set in `next.config.ts` and **verified** against the running server:

| Header                      | Value                                       |
| --------------------------- | ------------------------------------------- |
| `Content-Security-Policy`   | `default-src 'self'` and friends; see below |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains`       |
| `X-Frame-Options`           | `DENY`                                      |
| `X-Content-Type-Options`    | `nosniff`                                   |
| `Referrer-Policy`           | `no-referrer`                               |
| `Permissions-Policy`        | camera, microphone, geolocation all denied  |

`X-Powered-By` is suppressed. Cross-origin form posts are rejected by an
explicit `Origin` check in addition to `SameSite=Lax`. Server action bodies are
capped at 25MB, and the upload action rejects anything larger with an
explanation rather than a failure.

## Updating from Settings

The app can ask for an update and nothing more. It holds no Docker socket and
no way to run a command on the host. The Update button adds one row to
`update_requests`, and the app role can neither change nor delete it.

`ops/updater`, a root service on the host, reads that row. What limits it:

- The database takes a request only from an active owner in their own name
  (SC095), and only for the newest release the machine itself found, newer than
  the one running (SC096). Someone who took over the app could at worst start
  the update the owner is being offered anyway: not an older release, nor
  one of their own.
- The tag is checked against `v1.2.3` before it is used anywhere, and the
  release must pass `ops/verify-release`, the same signature check as an update
  by hand.
- Root is used to start the backup. The download, the checks and the install
  run as the user who owns `/opt/statcat`.
- It listens on nothing. Every request, and how it ended, is in the audit log.

An install that should not have this leaves `statcat-updater.service` off, and
Settings then shows no button.

## Auditing

| Action                                                                                                                                                                                                                                                 | Recorded in     | How                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ---------------------- |
| Sign in, failure, lockout, password change                                                                                                                                                                                                             | `auth_events`   | Written by the service |
| Every business record: counter revenue and its lines, product sales and charges, returns, expenses, delivery checks, stock movements and stocktakes, credit, loans, invoices, supplier and repeating bills, money in, till checks, staff and pay terms | `revenue_audit` | Database trigger       |
| Lists and settings: shops, counter lines, products, types, sizes, variants, prices, brands, categories, payees, buyers, tax rates, business settings and logo                                                                                          | `revenue_audit` | Database trigger       |
| Period close and reopen                                                                                                                                                                                                                                | `revenue_audit` | Database trigger       |
| Accounts: role, status, creation, shops assigned, two-step sign-in and recovery codes                                                                                                                                                                  | `revenue_audit` | Database trigger       |
| Bank links and balances, AI access keys and drafts                                                                                                                                                                                                     | `revenue_audit` | Database trigger       |
| Report, invoice, statement and pay summary downloads                                                                                                                                                                                                   | `activity_log`  | Written by the route   |
| Import staged, committed, cancelled (each imported row is audited as the entry it makes)                                                                                                                                                               | `activity_log`  | Written by the action  |
| Each call an AI assistant makes                                                                                                                                                                                                                        | `activity_log`  | Written by the service |

Triggers mean a change made directly in `psql` is captured too, with a null
actor — which is the signal that it did not come through the dashboard.

Both histories are append-only, enforced twice: a trigger rejects `UPDATE` and
`DELETE`, and the application role has neither privilege.

**Credentials are redacted from the audit trail.** `password_hash`,
`setup_token_hash`, `token_hash` (which also holds an AI access key's hash),
`code_hash` (recovery codes) and `secret` (two-step sign-in) are stripped
before a row is written, so the
audit records that a credential changed and never what it changed to.
**Verified**: a planted hash does not appear anywhere in `revenue_audit`.
The sealed bank access (`access_sealed`, below) is stripped the same way.

**Bank balances (migration 0035).** The access URL SimpleFIN Bridge issues
reads every account the business connected there, so it is treated as a
credential. It is encrypted with AES-256-GCM under `BANK_LINK_KEY`, a key
generated on the install machine into `.env` (`ops/bank-key`), never in the
database or a backup. The application role holds no `SELECT` on the column;
`bank_link_access` returns it only when the acting account is the owner
(SC074), and it never changes once stored (SC075). Statcat asks only for
balances, never transactions, over HTTPS to a named host (not an address, a
`.local` or tailnet name, or a non-default port), follows no redirect, and
caps the answer's size, because the setup token it claims is pasted in.
**Verified** in `tests/integration/bank-balances.test.ts` and
`tests/unit/simplefin.test.ts`. What this protects against is a copy
of the database or a backup getting out. The running app holds the key, so
someone who controls the app process can read the bank access, as they could
read the books.

## Secrets

- `.gitignore` excludes `.env`, `*.xlsx`, `*.xls`, `*.csv`, `*.pem`, and
  `ops/secrets/`. A customer's spreadsheet is never committed.
- No server environment name is `NEXT_PUBLIC_` prefixed, so nothing in
  `lib/env.ts` can reach the browser.
- `npm run check:bundle` scans the built client bundle for server-only names and
  live secret values, and runs in CI after every build. **Verified** to fail
  when a leak is planted, not merely to pass when there is none.
- The runtime database password is set by the compose init script at database
  creation, never in a migration file, because migrations are committed.

## Container posture

The application container runs as the unprivileged `node` user, with a
`read_only` root filesystem, `no-new-privileges` and a tmpfs at `/tmp`, with
no writable volume. Logs are capped and rotated.

## Accepted risks

Stated rather than buried, so they can be revisited.

1. **`script-src` allows `'unsafe-inline'`.** Next's hydration bootstrap is an
   inline script, and tightening this needs per-request nonces, which needs
   middleware. The application renders no user-supplied HTML anywhere — there is
   no `dangerouslySetInnerHTML` in the codebase — so the injection surface this
   would close is currently empty. Worth revisiting if that changes.
2. **Four moderate advisories in `esbuild`**, reached through `drizzle-kit`.
   **Verified** not present in the shipped image: the standalone output contains
   no `drizzle-kit`, `esbuild` or `@esbuild-kit`. CI fails on high and critical
   and reports the rest without blocking.
3. **Two-step sign-in is an authenticator code, not a hardware key.** TOTP
   (migration 0020) stops a stolen password on its own, but a convincing fake
   sign-in page could still relay a code. Tailscale keeps the sign-in page off
   the public internet, which is what makes that unlikely here.
4. **Lockout state is reported to the user.** Telling someone they are locked
   out reveals that the address has an account. With a handful of staff accounts on a
   private tailnet that is not a secret worth keeping, and being told to wait is
   more useful than a vague refusal.
5. **The runtime role is the authentication authority.** See "What the database
   guarantees" above: a compromised `statcat_app` can take over any account.
   Mitigated by everything that keeps it from being compromised — no public
   ingress, parameterised SQL throughout, a least-privilege role with no
   `DELETE` — not by the database refusing it.
6. **Server actions accept Next's default body size (1MB).** The sign-in and
   password actions refuse oversized fields before hashing or recording
   anything, and `auth_events` and `sessions` refuse long values at the
   database, so a large body cannot fill the disk.
   Moving uploads to a route handler with its own limit would allow a small
   global one.

## Checks that run on every push

- `npm run check:bundle` — nothing server-only in the client bundle
- `npm audit --audit-level=high` — dependency advisories
- Authorization, session and audit behaviour across the unit, integration and
  end-to-end suites
