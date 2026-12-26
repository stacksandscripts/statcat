# Backup and recovery runbook

**Objectives.** At most **15 minutes** of committed data lost, and useful
service restored within **two hours** of confirmed hardware loss.

**If you read only one thing:** nothing here ever deletes a backup until a newer
one has been stored successfully. pgBackRest expires only as the final step of a
backup that worked, never on a timer, and nothing on the backup drive is ever
deleted at all.

**On the install machine, every command below targets production.** `/opt/statcat/.env`
must contain `COMPOSE_FILE=compose.prod.yaml`. Without it, `docker compose` in
that directory reads
`compose.yaml` — the development stack — and anything that recreates a
container would rebuild production's database from the development definition.
The systemd units set `COMPOSE_FILE` themselves, so the automated jobs are safe
either way; this line is for the commands you type.

---

## 1. What exists

| Copy             | Where                                                     | Holds                                                 | Proven by                                                  |
| ---------------- | --------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| **Backblaze**    | Backblaze B2, Object Lock enabled                         | Weekly full backups + every change within 15 minutes  | Weekly automated restore test; quarterly replacement drill |
| **Backup drive** | A removable drive, kept **away from the install machine** | A snapshot each time it is plugged in (at most daily) | Every snapshot is restored and reconciled before it counts |

**Backblaze is the copy that restores to within 15 minutes.** It is pgBackRest's
only repository: every WAL segment is pushed to it as it closes, and a segment
is closed every 15 minutes regardless of traffic. That is where the 15-minute
objective comes from. The weekly full backup gives those segments something to
apply to; a repository with archive segments and no base backup restores
nothing.

**The backup drive is the copy that needs no internet**, and it is meant to be
unplugged. Theft of the install machine, a fire or a power surge takes whatever is
attached to it, so the drive lives elsewhere and comes back once a week. Each
snapshot is a custom-format `pg_dump`: self-contained, and loadable onto any
PostgreSQL version, not only the one the install machine runs. If Backblaze and the
install machine are both lost, the drive restores the books as of its last snapshot.

The drive is deliberately **not** a pgBackRest repository. pgBackRest pushes
every WAL segment to every repository it knows, so a drive that is away most
of the week would make archiving fail most of the week.

**Every copy is encrypted with the same passphrase** (`repo1-cipher-pass`), so
either restores with one secret: Backblaze with pgBackRest's AES-256-CBC, and
each snapshot with `openssl` (AES-256-CBC, PBKDF2). A stolen drive reveals
nothing without the passphrase, and the passphrase never touches the drive.

Snapshots were not always encrypted. Until 2026-09-24 the weekly dumps were
written in plaintext beside an encrypted repository. Any `statcat-*.dump` file
(no `.enc`) found on a drive is plaintext and should be treated as such.

---

## 2. Secrets

Two files, both ignored by Git, in **separate** directories:

| File                           | Holds                                 | Example                                   |
| ------------------------------ | ------------------------------------- | ----------------------------------------- |
| `ops/secrets/credentials.conf` | Repository passphrase, Backblaze key  | `ops/pgbackrest/credentials.conf.example` |
| `ops/mail/msmtp.conf`          | Gmail App Password for failure alerts | `ops/pgbackrest/msmtp.conf.example`       |
| `ops/mail/alert-email`         | This install owner's email address    | One line: the address, nothing else       |

They are kept apart deliberately. The database container mounts
`ops/secrets/`, and its entrypoint stages `credentials.conf` — by name, and
nothing else — into pgBackRest's configuration. The mail password has no
business inside the database container, so it lives where that container never
looks. (It used to sit beside `credentials.conf`, where the entrypoint would
have fed it to pgBackRest and broken WAL archiving.)

> **The passphrase must live somewhere that is not this machine.** Backups
> encrypted with a passphrase that died with the install machine are not backups.
> Password manager, and on paper.

The container reads `credentials.conf` through its entrypoint, which copies it
to a `postgres`-owned location at startup. A bind mount alone does not work: it
carries the host's ownership through, and the file is deliberately not readable
by the container's `postgres` user.

**Consequence:** editing the credentials requires `docker compose restart db`
to take effect.

### Setting up production's credentials

Do this yourself, in your own terminal. None of these values should pass
through a chat, a ticket or a commit.

1. **A Backblaze application key** for the backup bucket only, with read and
   write, and **without** `bypassGovernance`. Object Lock is what stops a
   compromised install machine destroying recent backups, and that capability would let
   it.
2. **A passphrase**: `openssl rand -base64 48`. Store it in the password manager
   and on paper before using it. Never reuse the development passphrase.
3. **`/opt/statcat/ops/secrets/credentials.conf`**, laid out exactly as
   `ops/pgbackrest/credentials.conf.example`: one `repo1-cipher-pass`, and the
   Backblaze block as `repo1-…`. Use a repository path no other machine writes
   to, such as `repo1-path=/statcat-prod`; development must never share it.
4. Protect the file, restart the database so it stages the file, then create
   the stanza and check it:

   ```sh
   chmod 600 ops/secrets/credentials.conf
   docker compose restart db
   docker compose exec -T -u postgres db pgbackrest --stanza=statcat stanza-create
   docker compose exec -T -u postgres db pgbackrest --stanza=statcat check
   ```

   `check` ends with `completed successfully`. Until the stanza exists, the
   database log shows an `archive-push` error each time a WAL segment closes
   (at least every 15 minutes). On a new install that is expected: PostgreSQL
   keeps every segment that failed and pushes it once `check` passes.

Do not set `repo1-cipher-type` or `repo1-retention-*` there. They are in the
committed `pgbackrest.conf`, and pgBackRest refuses an option set in both.

---

## 3. Schedule

| Unit                           | When                                | What                                                     |
| ------------------------------ | ----------------------------------- | -------------------------------------------------------- |
| `statcat-backup.timer`         | Monday 00:00                        | Full backup to Backblaze                                 |
| `statcat-restore-test.timer`   | Wednesday 03:00                     | Restore Backblaze to a scratch cluster and reconcile     |
| `mnt-statcat.mount`            | When the backup drive is plugged in | Mounts it at `/mnt/statcat`, which starts the snapshot   |
| `statcat-snapshot.service`     | Started by the mount                | Snapshot, restore check, unmount, "safe to unplug" email |
| `statcat-drive-reminder.timer` | Daily 10:00                         | Emails if the drive has no verified snapshot for 8 days  |
| `statcat-storage.timer`        | Daily 06:00                         | Records database and disk size; emails if nearly full    |

Install on the install machine, with the repository checked out at `/opt/statcat`:

```sh
sudo cp ops/systemd/*.service ops/systemd/*.timer ops/systemd/*.mount /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now statcat-backup.timer statcat-restore-test.timer statcat-drive-reminder.timer statcat-storage.timer statcat-update-check.timer
sudo systemctl enable --now statcat-updater.service
sudo systemctl enable mnt-statcat.mount statcat-snapshot.service
systemctl list-timers 'statcat-*'
```

`statcat-updater.service` has no schedule: it carries out an update the owner
asks for in Settings, and starts `statcat-backup.service` before it does
([docs/RUNBOOK.md](../docs/RUNBOOK.md), "Deploy a release").

`mnt-statcat.mount` is enabled but not started: enabling it ties it to the
drive, so it starts when the drive appears. The timers are `Persistent=true`,
so a run missed because the machine was off happens as soon as it is back.

At this size the weekly restore test downloads a few megabytes from Backblaze,
so proving the offsite copy every week costs nothing.

---

## 4. The backup drive

### Every week

1. Plug the drive into the install machine, any USB port.
2. Wait for the email **"Backup drive snapshot done"**, usually within a
   minute. It says the drive has been unmounted and is safe to unplug.
3. Unplug it and put it back somewhere away from the install machine.

Plugging it in again the same day does nothing; the next snapshot is taken on a
later day. If the snapshot fails, the failure email arrives instead, the drive
is unmounted all the same, and the snapshot is left on the drive as `.partial`,
never under a name that looks like a backup.

If no verified snapshot has happened for eight days, a daily **"Plug in the
backup drive"** email says so. Backblaze keeps backing up meanwhile.

### What a snapshot is checked against

Each one is decrypted and restored into a throwaway database container with no
network, and the counts and sums of every table that holds the books — the same
figures the weekly restore test uses (`ops/backup/figures.sh`) — must match the
live database exactly. Only then is it renamed to `statcat-<time>.dump.enc` and
recorded as succeeded. If entries are recorded while the snapshot is taken, it
is simply taken again.

### Preparing a backup drive

Once per drive, including a replacement. **This erases the drive.** Run these
yourself; find the drive's device name first and be certain of it, because
formatting the wrong device erases the install machine's own disk.

```sh
lsblk -o NAME,SIZE,MODEL,MOUNTPOINTS          # find the drive, e.g. sda
sudo mkfs.ext4 -L STATCAT_BACKUP /dev/sdX1     # the label is what the mount looks for
sudo mkdir -p /mnt/statcat
```

If the drive has no partition yet, create one first:
`sudo parted /dev/sdX --script mklabel gpt mkpart primary ext4 0% 100%`.

Then unplug it and plug it back in. The mount finds it by its label,
`STATCAT_BACKUP`, so any port works and a replacement needs nothing but the same
label.

The snapshot refuses to write anywhere that is not a mounted drive. An
unplugged drive leaves `/mnt/statcat` as an empty folder on the install machine's own
disk, and a snapshot written there would sit beside the database it is meant to
outlive.

---

## 5. Alerting, and what it cannot tell you

A failed unit triggers `statcat-alert@.service`, which emails the journal and the
recent `backup_runs` rows through msmtp, to the address in `ops/mail/alert-email`
(each install names its own owner; with no address, nothing is sent and the
journal says so). The backup drive also emails when a
snapshot is done, and when it has not been connected for eight days.

**A run that never happened sends nothing**, because nothing failed. A stopped
timer, a machine left off, a unit disabled during debugging: all silent.

That gap is closed in the application, not in systemd. The **Backups** page
(administrators only) measures the age of the newest _successful_ backup against
the clock, so "no backup for sixteen days" is as visible as a failure, and
"never" is a state it can report.

Check it after any maintenance that touched the database, Docker or the drive.

**A full disk also sends nothing until it is too late**: PostgreSQL stops, and
the backups and archiving with it. So the Backups page also shows **Storage**:
the database's size and how fast it grows, how much room the disk Docker keeps
its data on has left, what Backblaze holds, and how full the backup drive was
at its last snapshot. `statcat-storage.timer` measures the database and the
disk daily, and emails the owner every day the disk is nearly full; each
Backblaze backup measures the repository, and each snapshot measures the drive
(its email says when the drive is nearly full). "Nearly full" means under 15%
free, or under 5 GiB beyond the room the next job needs: a whole copy of the
database for the restore test, or one more snapshot for the drive. If the page
says the disk was "not measured lately", the timer has stopped:
`systemctl status statcat-storage.timer`.

---

## 6. Routine checks

```sh
# What exists in Backblaze
docker compose exec -T -u postgres db pgbackrest --stanza=statcat info

# Configuration, and that archiving to Backblaze works
docker compose exec -T -u postgres db pgbackrest --stanza=statcat check

# Changes waiting to reach Backblaze (should be 0 or close to it)
docker compose exec -T db psql -U statcat_owner -d statcat -tAc \
  "SELECT count(*) FROM pg_ls_dir('pg_wal/archive_status') f WHERE f LIKE '%.ready'"
```

Run a backup to Backblaze by hand: `ops/backup/backup.sh full`. A snapshot to
the drive happens by plugging it in; the email includes how full it is.

---

## 7. When a backup fails

1. **Do not delete anything.** The previous backup is still there and still
   valid; that is the whole retention design.
2. Read the email, or `journalctl -u statcat-backup.service -n 100`.
3. Check whether the other copy is current — the Backups page shows both. One
   failing is a problem; both failing is an emergency.

| Symptom                                    | Likely cause                                           | Fix                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `unable to load info file ... FormatError` | The repository was written with a different passphrase | The old backups are unreadable. Confirm the passphrase is the intended one before clearing anything.                       |
| `unable to acquire lock`                   | An async archive process is still running              | Wait, or `docker compose restart db`                                                                                       |
| `Backblaze is not configured`              | No `repo1-type=s3` block in `credentials.conf`         | See section 2. Nothing was backed up; archiving is going to a directory inside the container, which is lost with it.       |
| Snapshot: `is not a mounted drive`         | The drive was not mounted when the snapshot ran        | Unplug and replug it. If it persists: `systemctl status mnt-statcat.mount`, and check the label is `STATCAT_BACKUP`.       |
| Snapshot: `does not match`                 | The restored snapshot is not the live database         | Serious. Keep the `.partial` file, plug in again for a new snapshot, and compare the two figure lines in the journal.      |
| `unable to find primary cluster`           | Database still in recovery after a restart             | Wait for `pg_isready`, retry                                                                                               |
| S3 `AccessDenied` / signature errors       | Wrong `repo1-s3-region`                                | The region is the middle label of the endpoint: `s3.us-east-005.backblazeb2.com` → `us-east-005`, **not** `s3.us-east-005` |
| Archive falling behind                     | Network down, or B2 unreachable                        | WAL waits on the install machine's disk (see section 6); check `df -h`. It resumes on its own once Backblaze is reachable. |

### When the disk is nearly full

Nothing is lost yet, and nothing needs deleting from the books or the backups.
**Never delete anything under Docker's data directory by hand, and never a
backup or snapshot.** Work through these in order, and check the Backups page
(or run `sudo systemctl start statcat-storage.service`) after each:

1. **See what is using it:** `df -h /` and `docker system df`.
2. **Changes waiting for Backblaze** (section 6, the `.ready` count) fill the
   disk while Backblaze is unreachable. Fix the connection and they go on their
   own.
3. **Old release images.** Each update leaves the previous release's images.
   Keep the current release and the one before it, for a rollback; remove
   older ones by tag (`docker image ls`, then `docker image rm <image>:<tag>`),
   and dangling layers with `docker image prune`.
4. **Logs:** `sudo journalctl --vacuum-size=500M`.
5. **Still nearly full:** the business has outgrown the disk. Move the install
   to a machine with a larger one, as `docs/RUNBOOK.md`, "New machine for an
   existing install", describes, or give the VM a larger disk.

**The backup drive nearly full:** prepare a larger drive as in section 4,
"Preparing a backup drive", and use it from the next week. Keep the full one,
stored as carefully as the new one: its snapshots are the only copy of those
weeks that needs no internet.

---

## 8. Restore: recent mistake, same machine

Someone voided the wrong thing, or a bad import landed.

**Prefer the application.** Every table is append-only with an audit trail, and
nothing is hard-deleted — the entry is almost certainly still there, voided.
Check the day's History panel first. A restore is a much bigger hammer.

If a restore really is needed, restore to the moment _before_ the mistake. The
target is in UTC (`+00`); the app shows times in the business timezone, so
convert first.

```sh
docker compose stop app db
docker compose run --rm db gosu postgres pgbackrest --stanza=statcat --delta \
  --type=time --target='2026-09-11 14:30:00+00' --target-action=promote restore
docker compose up -d --wait db app
sudo systemctl start statcat-backup.service
```

- `docker compose run` goes through the image's entrypoint, which stages
  `credentials.conf` as root, and `gosu` then runs pgBackRest as `postgres`.
  Running the container with `-u postgres` instead stops at the entrypoint
  (`mkdir: can't create directory '/etc/pgbackrest/conf.d'`).
- `--delta` is required: the data directory is not empty, and pgBackRest
  refuses to restore into it without that option.
- The database starts on a new timeline. The full backup straight after gives
  the restore test and the next restore a base on that timeline.

---

## 9. Restore: this machine is gone

**Target: two hours.** Print this section.

**Retire the old machine first** if it still runs: only one machine may archive
into a backup repository at a time.

1. **Get any machine with Docker.** Architecture does not matter; the image
   builds on arm64 and amd64 alike. Install the prerequisites and check out the
   **same release tag** the lost install ran, as in
   [docs/RUNBOOK.md](../docs/RUNBOOK.md), "New install", steps 1 and 2. Do not
   run `ops/install`: it would write a new `.env` with new passwords.
2. **Recreate the secrets** from the password manager, in `/opt/statcat`:
   - `.env` — database passwords and `COMPOSE_FILE=compose.prod.yaml`, then
     `chmod 600 .env`
   - `ops/secrets/credentials.conf` — repository passphrase and Backblaze key:
     `mkdir -m 700 ops/secrets`, write the file, `chmod 600` it
   - `ops/mail/msmtp.conf` and `ops/mail/alert-email` — only if alerts are
     wanted straight away
3. **Restore from Backblaze**, which is the copy that survives the building. The
   data directory does not exist on a new volume, and pgBackRest will not
   create it, so the restore makes it first:

```sh
docker compose build db
docker compose run --rm db gosu postgres sh -c \
  'mkdir -p -m 700 "$PGDATA" && pgbackrest --stanza=statcat --delta restore'
docker compose up -d --wait db
```

4. **Reconcile before trusting it.** Compare against the last figures you know:

```sh
docker compose exec -T db psql -U statcat_owner -d statcat -c "
  SELECT (SELECT count(*) FROM daily_revenue) AS revenue_rows,
         (SELECT sum(amount_cents) FROM daily_revenue WHERE voided_at IS NULL) AS revenue_cents,
         (SELECT count(*) FROM expenses) AS expense_rows,
         (SELECT max(business_date) FROM daily_revenue) AS latest_day"
```

5. **Bring the application up**, as a deploy does from step 3
   ([docs/RUNBOOK.md](../docs/RUNBOOK.md), "Deploy a release"): install
   dependencies, run the migrations (none should be pending), build and start
   the app, and check it. Then join the tailnet and serve the app (RUNBOOK
   "New install", step 5), install the systemd units (section 3), and take a
   full backup: `sudo systemctl start statcat-backup.service`. Check the Backups
   page reports it.

### From the backup drive: no internet, or Backblaze is gone

Use the newest `statcat/statcat-<time>.dump.enc` on the drive. It restores the
books as of that snapshot, not the last fifteen minutes. The snapshot is a
plain `pg_dump`, so it also loads onto a different PostgreSQL version or a
managed provider if the install machine's own stack will not run.

Do steps 1 and 2 above. Then, because a database loaded from a dump is a new
cluster to pgBackRest, give it a repository path no backup has used yet: in
`ops/secrets/credentials.conf`, change `repo1-path` (for example from
`/statcat-prod` to `/statcat-prod-2`). Otherwise every WAL push is refused for
not matching the old backups.

Mount the drive (`sudo mkdir -p /mnt/statcat && sudo mount
/dev/disk/by-label/STATCAT_BACKUP /mnt/statcat`), start a new, empty database
(the init script creates both roles), and load the snapshot into it. The dump
is encrypted with the repository passphrase, read from the environment so it
never appears in the process list or your shell history:

```sh
docker compose up -d --wait db
read -rs STATCAT_DUMP_PASS && export STATCAT_DUMP_PASS   # paste the passphrase
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:STATCAT_DUMP_PASS \
    -in /mnt/statcat/statcat/statcat-<time>.dump.enc \
  | docker compose exec -T db pg_restore -U statcat_owner -d statcat --exit-on-error
unset STATCAT_DUMP_PASS
docker compose exec -T -u postgres db pgbackrest --stanza=statcat stanza-create
```

A wrong passphrase fails immediately with `bad decrypt`; it cannot produce a
silently wrong database. Load into an empty database only: on a database that
already holds the books, `pg_restore` stops at the first table that exists.

Then reconcile (step 4) and bring the application up (step 5).

---

## 10. Quarterly drill

Weekly automation proves Backblaze and every drive snapshot on the install machine. This
proves them on other hardware, deliberately by hand, because that is the path
used on the worst day.

The copy must never archive. A restored database started the normal way pushes
its own WAL into the install's Backblaze repository, on a new timeline, and a
later restore that follows the latest timeline would follow the drill's instead
of the shop's. Object Lock means those files cannot be removed. So the drill
restores with archiving off, runs under its own compose project name
(`statcat-drill`), and never starts the stack with `docker compose up`.

1. On a machine that is **not** the install machine, check out the release tag
   anywhere except `/opt/statcat`. Put the install's `.env` and
   `ops/secrets/credentials.conf` there from the password manager, as in
   section 9, step 2.
2. Restore Backblaze into a throwaway copy and read its figures:

```sh
export COMPOSE_FILE=compose.prod.yaml COMPOSE_PROJECT_NAME=statcat-drill
docker compose build db
docker compose run --rm db gosu postgres sh -c \
  'mkdir -p -m 700 "$PGDATA" && pgbackrest --stanza=statcat --delta --archive-mode=off restore'
docker compose run -d --name statcat-drill db postgres -c archive_mode=off
until docker exec statcat-drill pg_isready -q -U statcat_owner -d statcat; do sleep 2; done
docker exec statcat-drill psql -U statcat_owner -d statcat -c "
  SELECT (SELECT count(*) FROM daily_revenue) AS revenue_rows,
         (SELECT sum(amount_cents) FROM daily_revenue WHERE voided_at IS NULL) AS revenue_cents,
         (SELECT count(*) FROM expenses) AS expense_rows,
         (SELECT max(business_date) FROM daily_revenue) AS latest_day"
```

3. Load the newest snapshot from the backup drive into a second database in the
   same copy, and read the same figures from it:

```sh
docker exec statcat-drill createdb -U statcat_owner drive_check
read -rs STATCAT_DUMP_PASS && export STATCAT_DUMP_PASS   # paste the passphrase
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:STATCAT_DUMP_PASS \
    -in /mnt/statcat/statcat/statcat-<time>.dump.enc \
  | docker exec -i statcat-drill pg_restore -U statcat_owner -d drive_check --exit-on-error
unset STATCAT_DUMP_PASS
```

4. Reconcile both against the live install's figures (the same query, run
   there with `docker compose exec -T db psql …`). Backblaze matches up to the
   last 15 minutes; the drive matches as of its snapshot.
5. Confirm the passphrase came out of the password manager and not off the
   install machine. If you could only do this because you had the install
   machine, the drill failed.
6. Record the date and the reconciled totals below.
7. Destroy the copy: `docker rm -f statcat-drill && docker compose down -v`,
   with the two variables from step 2 still set. It removes only the
   `statcat-drill` project's volume.

| Date                    | Performed by | Totals reconciled | Notes |
| ----------------------- | ------------ | ----------------- | ----- |
| _(first drill pending)_ |              |                   |       |
