# Security policy

Statcat holds a shop's financial records, so security reports are welcome and
are handled before other work.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab,
choose **Report a vulnerability**. Include:

- what the problem is and what an attacker could do with it,
- the steps to reproduce it, on a development install with invented data,
- the version or commit you tested.

Never include real shop data, passwords, keys or the contents of an
install's `.env` in a report.

You can expect an acknowledgement within 7 days. Once a fix is ready it ships
as a new release, and the report is credited in the release notes unless you
ask otherwise. Please give us a reasonable time to release a fix before
publishing details.

## Supported versions

Only the newest release receives security fixes. Installs update with
`ops/update`, as described in the [runbook](docs/RUNBOOK.md).

## Scope

In scope: the application, its database schema and migrations, the release
workflow, and the install, update and backup scripts under `ops/`.

Out of scope: a particular install's own configuration (its tailnet access
rules, host hardening and backup storage), and problems that need access the
attacker would already have to hold, such as a shell on the install machine.

## How an install is protected

[ops/SECURITY.md](ops/SECURITY.md) describes the security posture in detail:
access over Tailscale only, a database with no published port, separate
database roles, the audit trail, and the risks that are deliberately
accepted.

## Verifying a release

Release images and the release bundle are signed in CI. `ops/verify-release`
checks a bundle's signature before anything from it is used, and `ops/update`
refuses a release that does not verify.
