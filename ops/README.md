# Operations assets

Deployment, backup, and recovery material lives here.

What is here now:

| Path                                     | What it is                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| [BACKUP.md](BACKUP.md)                   | The restore runbook. Read section 9 before you need it, not during.     |
| [SECURITY.md](SECURITY.md)               | Security posture, including the Tailscale access-control policy.        |
| [install](install)                       | Sets up a new install from a release checked out in /opt/statcat.       |
| [statcat-tool](statcat-tool)             | Runs one command (e.g. migrations) in a container on prod's DB network. |
| [verify-release](verify-release)         | Checks a release's signatures before anything on the machine uses it.   |
| [update](update)                         | Updates the install to a release: verify, back up, migrate, restart.    |
| [update-check](update-check)             | The daily look for a newer release. It records; it never updates.       |
| [updater](updater)                       | Carries out an update the owner asked for in Settings.                  |
| [manual-steps](manual-steps)             | Releases the button must not install, because they need a hand step.    |
| [../docs/RUNBOOK.md](../docs/RUNBOOK.md) | New install, deploying a release, a new machine, backups.               |
| `backup/`                                | `backup.sh`, `restore-test.sh`, and the alert hook systemd calls.       |
| `pgbackrest/`                            | Repository configuration, and examples for the two secret files.        |
| `postgres/`                              | The database image, its entrypoint, and the least-privilege role setup. |
| `systemd/`                               | Backup timer (Monday 00:00), weekly restore test, and the alert unit.   |

What is **not** here yet: a readiness check of
archive health, disk-health monitoring, UPS and clean shutdown, a patch
cadence, and procedures for startup, shutdown, rollback, member administration
and period close. They are listed here rather than left implied.

Nothing here should ever contain a credential or an encryption key; those are
stored outside the install machine. `secrets/` and `mail/` are ignored by Git, and the repository
passphrase must also live somewhere that is not this machine — backups encrypted
with a passphrase that died with the install machine are not backups.
