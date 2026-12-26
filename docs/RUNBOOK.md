# Runbook

The single source for installing Statcat, deploying a release, setting up a
new machine and restoring. The owner (the installer) runs these on a
customer's install machine, in `/opt/statcat`. Agents write and correct these
steps; they never run them, and never connect to a customer's machine.

Each install runs a **release**: the signed images and bundle that CI
publishes for a tag (see "Publish a release"), never a branch and never a
build on the machine itself. Its `.env` sets `COMPOSE_FILE=compose.prod.yaml`,
so a plain `docker compose` there means the production stack.

Restore procedures are in [ops/BACKUP.md](../ops/BACKUP.md).

## A client install, start to finish

Every install follows the same path, whatever the hardware. Each line links to
the section that has the commands.

1. **Once ever, not per client:** at least one release is published
   ("Before the first install", "Publish a release").
2. **Pick the machine** with enough memory and disk ("Choose the machine").
   Order the backup drive with it.
3. **Prepare the machine:** a 64-bit Linux with systemd, Docker with
   Compose v2, openssl, curl, msmtp and Tailscale, the right timezone, and
   power settings that bring it back on its own ("Prepare the machine", the
   common steps plus the part for that hardware).
4. **Set up the client's accounts outside Statcat:** their Backblaze B2
   bucket and key, a mailbox for alerts, and their tailnet ("Prepare the
   machine", step 7).
5. **Install** ("New install", steps 1 to 7): download and check the
   release, run `ops/install`, write the backup and mail settings, turn on
   Tailscale Serve, set up the business at `/welcome`, then enable the backup
   timers and prove the first backup and restore test.
6. **Hand over** ("New install", step 8): the checks before you leave, what
   you keep off the machine, and what the owner does each week.

Plan on two to three hours on site for a first install, most of it steps 3
and 5. Updates later are one command ("Deploy a release").

## Choose the machine

### What every install needs

| Need             | Minimum                                               | Recommended                           |
| ---------------- | ----------------------------------------------------- | ------------------------------------- |
| Processor        | 64-bit, amd64 (x86-64) or arm64, 4 cores              | 4 or more cores                       |
| Operating system | 64-bit Linux with systemd, supported by Docker Engine | Ubuntu Server 24.04 LTS or Debian 13  |
| Memory           | 4 GB                                                  | 8 GB                                  |
| System disk      | 64 GB SSD                                             | 128 GB or more, SSD or NVMe           |
| Backup drive     | 128 GB USB drive                                      | 256 GB USB SSD, used for nothing else |
| Network          | Wired Ethernet, with internet                         | Wired Ethernet                        |
| Power            | Comes back on by itself after a power cut             | And a small UPS                       |

Releases are built for **amd64 and arm64 only**. A 32-bit system (32-bit
Raspberry Pi OS, ARMv7, ARMv6) cannot run them, whatever the hardware.

Why Linux with systemd: `ops/install`, `ops/update` and the backup jobs are
Linux scripts (the update check hands itself over with `runuser`, the drive is found with
`/dev/disk/by-label`), and the weekly backup, restore test, drive snapshot,
drive reminder and update check are systemd timers and units. macOS and
Windows have neither, so on a Mac the install runs in a Linux VM (see "Mac
mini").

**Never use a microSD card or a USB stick as the system disk.** The database
writes all day, and these cards wear out and corrupt without warning. On a
Raspberry Pi or a Jetson, boot from an SSD (USB 3 or NVMe).

### Space requirements

Measured with invented data for a busy business with **2 to 3 busy shops**
(daily takings, around 150 bulk sales per shop per day, credit sales and
payments, expenses and stock). About 70% of the database is the audit trail,
which grows with every entry and is never trimmed.

| What                        | Year 1          | Year 5          | Notes                                                                                                                   |
| --------------------------- | --------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Database                    | 0.3–0.5 GB      | 1.5–2.5 GB      | Grows about 0.3–0.5 GB a year. A quiet single shop is a small fraction of this.                                         |
| Release images              | about 3 GB      | about 6–9 GB    | Estimate. App, tool and database images; old releases' images stay until removed.                                       |
| Operating system and Docker | 8–15 GB         | 8–15 GB         |                                                                                                                         |
| Working room                | 5 GB            | 10 GB           | Write-ahead log kept for 256 MB plus any waiting for Backblaze during an outage, the restore test's scratch copy, logs. |
| **System disk in total**    | **under 25 GB** | **under 40 GB** | Hence 64 GB minimum and 128 GB recommended: room for growth, and SSDs slow down when full.                              |
| Backblaze B2 (off-site)     | 5–10 GB         | 45–65 GB        | A full backup every week, each kept 10 years (`repo1-retention-full=520`), plus the changes between them.               |
| Backup drive                | 10–20 GB        | 100–150 GB      | One encrypted snapshot each time it is plugged in (at most daily); nothing on it is deleted.                            |

**Cost of Backblaze:** B2 is $6.95 per TB per month with the first 10 GB free
(Backblaze's price list, December 2026), so year 5 is well under $1 a month.

**Memory, by what runs:** PostgreSQL and the app together normally use well
under 1 GB. The weekly restore test and each drive snapshot start one more
database container for a few minutes. With 4 GB the machine runs Statcat and
nothing else; with 8 GB there is room to spare.

To see the real figures on an install later, open the **Backups** page:
under Storage it shows the database's size and monthly growth, the disk's free
space and roughly how long it lasts at that rate, what Backblaze holds, and how
full the backup drive is. The owner is emailed when the disk is nearly full
(ops/BACKUP.md, "When the disk is nearly full"). On the machine itself:

```sh
df -h /                           # the system disk
docker system df                  # images and volumes
docker compose exec -T -u postgres db pgbackrest --stanza=statcat info   # the Backblaze repository
```

### Which hardware

| Hardware                                 | Fit                | Notes                                                                                                                                                                                   |
| ---------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| x86 mini PC (Intel N100 class or better) | **Best fit**       | Ubuntu Server 24.04, 8–16 GB, 256 GB SSD. Cheap, quiet, and the same amd64 path CI tests on every release.                                                                              |
| Raspberry Pi 5 (8 GB), or Pi 4 (8 GB)    | Good               | 64-bit Raspberry Pi OS Lite. Boot from an SSD (NVMe HAT on a Pi 5, USB 3 on a Pi 4), never the microSD card. Official power supply.                                                     |
| NVIDIA Jetson Orin Nano (8 GB)           | Works              | JetPack 6 (Ubuntu 22.04), NVMe SSD. The GPU is not used, so it costs more than a Pi or mini PC for the same result.                                                                     |
| NVIDIA Jetson Nano (original, 2019)      | **Do not use**     | Stuck on JetPack 4 (Ubuntu 18.04), which NVIDIA no longer updates; Docker no longer supports Ubuntu 18.04. Not safe for a client's books.                                               |
| Apple Mac mini (Apple silicon)           | Works, with limits | Only inside an Ubuntu VM. Needs automatic login, and the backup drive must be passed into the VM. See "Mac mini" below; prefer a Linux machine.                                         |
| A VM you run for the client              | Good               | Any hypervisor or cloud VM with Ubuntu Server 24.04, 2 vCPU, 4–8 GB, 64 GB+ disk. The removable drive needs USB passthrough or a different off-site second copy agreed with the client. |

## Prepare the machine

Do the common steps on every machine, with the part for its hardware where
the common steps say so. Everything here is on the install machine, as a user
who can `sudo`; none of it holds a secret.

### Common steps (Ubuntu Server or Debian)

**1. Install the operating system and update it.** Use the 64-bit server
edition (no desktop needed), set a hostname that names the client (it becomes
the Tailscale name, for example `acme-statcat`), and create the admin user who
will run the install.

```sh
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades
```

**2. Set the clock and timezone.** The weekly backup runs at Monday 12:00am
in the machine's own timezone, so set it to the business's. Two-step sign-in
codes need the clock right, so keep time sync on.

```sh
sudo timedatectl set-timezone America/New_York   # the business's timezone
timedatectl                                      # "System clock synchronized: yes"
```

**3. Install Docker Engine with Compose v2**, from Docker's own repository
(the distribution's `docker.io` package may lack the Compose plugin). These
are Docker's published steps for Ubuntu and Debian, including 64-bit Raspberry
Pi OS, which is Debian:

```sh
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
distro=$(. /etc/os-release && echo "$ID")        # ubuntu, or debian on Raspberry Pi OS
sudo curl -fsSL "https://download.docker.com/linux/$distro/gpg" -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/$distro
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

If these steps ever stop working, Docker's current ones are at
<https://docs.docker.com/engine/install/>.

**4. Let the admin user run Docker without `sudo`**, then sign out and back
in so the group takes effect:

```sh
sudo usermod -aG docker "$USER"
```

**5. Install the other tools** the install and the backup alerts use:

```sh
sudo apt install -y openssl msmtp parted
```

**6. Install Tailscale.** Join it to the tailnet in "New install", step 5,
not now.

```sh
curl -fsSL https://tailscale.com/install.sh | sh
```

**7. Accounts the client needs, outside Statcat.** Have these ready before
install day; their secrets are typed on the machine in step 4 of "New
install", never sent through chat or email.

- A **Backblaze B2** bucket with Object Lock on, in the client's own
  Backblaze account, and an application key for that bucket only
  ([ops/BACKUP.md](../ops/BACKUP.md), section 2).
- A **mailbox for alerts** (a Gmail account with an App Password works) and
  the owner's address that alerts go to.
- A **tailnet** with the ACL in [ops/SECURITY.md](../ops/SECURITY.md), and
  the client's staff devices in `group:statcat-staff`.
- A **backup drive**, the size in "Space requirements".

**8. Make it come back on its own.** Turn off sleep, and set the firmware
(BIOS or UEFI) to power on after a power cut, usually called "Restore on AC
power loss: Power on". Docker starts at boot, and the stack restarts with it.

```sh
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

A small UPS rides out short cuts. Statcat does not yet shut the machine down
cleanly when a UPS runs low, so a long outage ends in a hard power-off; the
database recovers from that, and the backups cover the rest.

**9. Check the machine is ready.** Every line must succeed:

```sh
uname -m                         # x86_64 or aarch64, nothing else
docker compose version           # v2.x
docker run --rm hello-world      # works without sudo
openssl version                  # 1.1.1 or newer
command -v curl msmtp tailscale  # prints all three paths
df -h /                          # free space as in "Space requirements"
free -h                          # 4 GB or more
```

### Raspberry Pi

- **Model:** Pi 5 or Pi 4 with **8 GB** (4 GB is the floor), the official
  power supply, and a case with cooling.
- **System disk:** an SSD. On a Pi 5, an NVMe drive on an M.2 HAT; on a
  Pi 4, a USB 3 SSD in a blue port. Write **Raspberry Pi OS Lite (64-bit)**
  straight to the SSD with Raspberry Pi Imager (set the hostname, user and SSH
  there), and boot from it with no microSD card in. Check that `uname -m`
  prints `aarch64`.
- **Docker:** Raspberry Pi OS 64-bit is Debian, so the common step 3 works
  as written (`$ID` is `debian`). Docker's separate "Raspberry Pi OS" page is
  for 32-bit only, which cannot run Statcat.
- **Clock:** a Pi has no battery-backed clock unless one is fitted (the Pi 5
  takes an RTC battery). Without one the time is wrong at boot until the
  network is up; keep time sync on and the network wired.
- **Power:** a Pi turns itself on whenever power returns, so firmware
  settings are not needed. A UPS HAT or small UPS protects the SSD.
- **Backup drive:** plug it into a USB port the SSD is not using. Two USB
  drives on a Pi 4 can need a powered hub.

### NVIDIA Jetson

- **Jetson Orin Nano:** flash **JetPack 6** (Ubuntu 22.04) onto an NVMe
  SSD with NVIDIA's SDK Manager or the SD card image, then boot from the
  SSD. JetPack's components may already include Docker: if `docker compose
version` prints v2, skip the common step 3; if it fails, do step 3 as
  written (`$ID` is `ubuntu`). Use the highest power mode
  (`sudo nvpmodel -m 0`) so the machine is not throttled.
- **The original Jetson Nano (2019, 4 GB): do not use it for a client.** It
  cannot run anything newer than JetPack 4 (Ubuntu 18.04), which NVIDIA has
  stopped updating, and Docker's own packages no longer support Ubuntu 18.04,
  so Compose v2 would be a hand-installed binary on an unpatched system.
  Statcat has not been tested on it. Use an Orin Nano, a Pi 5 or a mini PC.

### Mac mini

A Mac cannot run Statcat directly: the scripts and timers need Linux and
systemd (see "What every install needs"). Run an **Ubuntu Server 24.04
(arm64) VM** on the Mac, and treat the VM as the install machine: every
other step in this runbook happens inside the VM. Prefer a Linux machine for
a new client; use a Mac mini when the client already has one.

1. **The Mac:** Apple silicon, 16 GB memory, 256 GB disk or more, on wired
   Ethernet. In System Settings: turn on **Start up automatically after a
   power failure** (Energy), set the display to sleep but the Mac to
   **never sleep**, turn off automatic macOS updates that restart the Mac,
   and create a standard user that **logs in automatically**. macOS allows
   automatic login only with FileVault off, so the Mac's own disk is not
   encrypted. The VM's disk can be encrypted inside the VM instead
   (choose encrypted LVM when installing Ubuntu), which then needs its
   passphrase typed after every restart; decide which the client prefers.
2. **The VM:** install UTM (from the Mac App Store or utmapp's site) and
   create a VM with the **QEMU** backend (not Apple Virtualization, which
   cannot pass a USB drive through): 4 cores, 6 GB memory, a 128 GB disk,
   shared network. Install Ubuntu Server 24.04 arm64 in it, then do every
   common step inside the VM. Tailscale runs in the VM, not on the Mac.
3. **Start the VM at login:** in the automatic-login user, make a Login
   Item that opens UTM and starts the VM (for example an Automator
   application that runs
   `/Applications/UTM.app/Contents/MacOS/utmctl start "<VM name>"`). Then
   restart the Mac and check that the app answers without anyone touching it.
4. **The backup drive:** it must be passed through to the VM (UTM's USB
   sharing for that VM) so the VM sees it as `/dev/disk/by-label/STATCAT_BACKUP`.
   USB passthrough on Apple silicon is unreliable for some devices; test it
   during the install, with a snapshot ([ops/BACKUP.md](../ops/BACKUP.md),
   section 4). If the VM cannot see the drive reliably, the client has only
   the Backblaze copy: tell them, and use a Linux machine instead.

Docker Desktop or Colima on the Mac itself is for development only
([LOCAL_DEV_MACOS.md](LOCAL_DEV_MACOS.md)), never for a client's install.

## Before the first install

Done once by the owner, not per install. Statcat is open source and every
feature is free, so an install needs no licence, account or enrolment. A
release is a set of signed images on GitHub's container registry
(`ghcr.io/stacksandscripts/statcat-*`), and an install trusts a release only
because [`ops/verify-release`](../ops/verify-release) proves the release
workflow signed it.

1. Publish at least one release ("Publish a release").
2. Make the four packages public, once, after the first release: on GitHub,
   under the owner's Packages, open each of `statcat-app`, `statcat-tool`,
   `statcat-postgres` and `statcat-bundle`, then Package settings, Change
   visibility, Public. An install then downloads releases with no login.

**While the packages are private** (before the repository is opened), each
install machine needs a read-only login instead. Use a separate GitHub
account that can see nothing but those four packages, with a classic token
holding only `read:packages`, one token per install. Never use your own
account: a classic token reads every package its account can see. On the
install machine, before step 2 of "New install":

```sh
docker login ghcr.io -u <pull account>
```

Docker asks for the password; paste the token there, never on the command
line, and never into chat, a ticket or a commit. Leave Docker's default
store in place: the daily update check reads the login from
`~/.docker/config.json`, and a credential helper (`credsStore` in that file)
hides it.

### The repository releases come from

Releases are built, signed and published only by
[`stacksandscripts/statcat`](https://github.com/stacksandscripts/statcat).
`ops/verify-release` accepts a signature only from that repository's release
workflow, and `ops/update` and the daily update check pull from
`ghcr.io/stacksandscripts/statcat-bundle`. Any other copy of the source, a
fork or the private archive of older history included, cannot publish a
release an install accepts. Set the repository up once, before its first
release:

1. Branches: `development` (the default, where pull requests go) and `main`
   (releases). Protect both: changes by pull request only, no force-push or
   deletion. Required checks into `development`: "Format, lint, types,
   tests, build", "Dependency scan" and "Migrations and schema tests". Into
   `main`, those plus "End-to-end tests", "Build ARM64 image", "Upgrade from
   the latest release", "Backup and restore drill", "Install script on an
   empty machine", "Update an install, with rollback" and the release dry
   run's images. A required check appears in the list only after it has run
   once on the repository.
   Tags: add a tag ruleset (Settings, Rules, Rulesets, "New tag ruleset")
   targeting `v*`, restricting creation, update and deletion to the owner
   alone. An install trusts a release because the release workflow signed it
   for a `v*` tag on `main`, so only the owner may create one, and a published
   tag is never moved.
2. Actions: allowed for the organisation (Organisation settings, Actions,
   General, "Allow all actions") and for the repository (Settings, Actions,
   General), with workflow permissions set to "Read and write" so a run's
   token can write packages (the Release workflow asks for `packages: write`
   and `id-token: write` itself). Pushes made while Actions was off never
   run afterwards: the first runs come from the next push or pull request.
3. Packages: the organisation must allow public packages. After the first
   release, make the four packages public as in step 2 above; they appear
   under the organisation's Packages, not a personal account's.
4. Security: turn on private vulnerability reporting (Settings, Security), which
   [SECURITY.md](../SECURITY.md) tells reporters to use.
5. Pages: once the repository is public, Settings, Pages, Source, "GitHub
   Actions". The "Documentation site" workflow then publishes the site from
   `main` whenever a merge into `main` changes the docs, or straight away
   from the Actions tab (open "Documentation site", then "Run workflow" on
   `main`; the GitHub mobile app does not offer this, so use a browser). The
   site is then at <https://stacksandscripts.github.io/statcat/>, and the
   run's "Publish to GitHub Pages" job links to it.
6. Your own clones: point them at the new home with
   `git remote set-url origin https://github.com/stacksandscripts/statcat.git`.

No install predates this move (there was no release before it), so no install
machine needs changing. An install made from a test build of an older
`ops/update` would still pull from the old registry path: reinstall it from a
release as in "New install".

## New install

[`ops/install`](../ops/install) does the install itself. Steps 1 and 2 come
before it, and steps 4 to 7 are left to do by hand; the script prints them
when it finishes.

### 1. Prerequisites

The machine is prepared as in "Prepare the machine", and its check (common
step 9) passes: 64-bit Linux with systemd, Docker with Compose v2, openssl,
curl, msmtp and Tailscale. No Node, PostgreSQL or Git on the host, and no copy
of the source: everything runs from the release's images. The user running the
install must be able to run `docker` without `sudo`.

Bring to site: the client's Backblaze bucket name, key and region, the alert
mailbox's details, the owner's alert address, the backup drive, and a way to
keep the new `.env` and repository passphrase off the machine (your password
manager).

### 2. Download the release

Copy [`ops/verify-release`](../ops/verify-release) to the machine from your
own checkout of the release tag (for example with `scp` over Tailscale), so
the check itself does not come from what it checks. With no checkout, download
it from the repository at that tag instead:
`curl -fsSLO https://raw.githubusercontent.com/stacksandscripts/statcat/<release tag>/ops/verify-release`,
then `chmod +x verify-release`. Then unpack the release
into an empty `/opt/statcat`, owned by the user who runs the install:

```sh
sudo mkdir -p /opt/statcat && sudo chown "$USER" /opt/statcat
./verify-release ghcr.io/stacksandscripts/statcat-bundle:<release tag> /opt/statcat
rm ./verify-release
cd /opt/statcat
```

It ends with `Release <tag> (...) is signed and complete.` Anything else means
the release must not be used. It refuses a signature made anywhere but the
release workflow for a `vX.Y.Z` tag.

### 3. Run the install script

```sh
ops/install
```

It asks for the business timezone (for example `America/New_York`), and then:

- checks the prerequisites, and that `/opt/statcat` holds a release bundle;
- writes `.env` (mode 600) with `COMPOSE_FILE=compose.prod.yaml` and two
  database passwords it generates on the machine. They are never shown, and
  must never be pasted into chat, a ticket or a commit. Keep a copy of `.env`
  somewhere safe that is not this machine: a restore onto new hardware needs
  the same passwords;
- adds `BANK_LINK_KEY` to `.env` with [`ops/bank-key`](../ops/bank-key),
  generated on the machine and never shown. It seals the connection behind
  the optional Bank page;
- creates `ops/secrets/` (mode 700) for the backup credentials;
- pulls the release's images, starts the database and runs the migrations
  with the release's tool image through
  [`ops/statcat-tool`](../ops/statcat-tool);
- starts the app, and waits until `/api/health` answers and `/welcome`
  renders, which needs the database;
- prints the one-time setup code for step 5.

The first run takes a few minutes, most of it pulling images. If it stops,
it says why; fix that and run it again. On a machine that also runs a
development stack from before `compose.yaml` was renamed `statcat-dev`, it stops
at once: that stack's database volume, `statcat_db_data`, is the one the
install would use. Stop the old stack and remove the volume first, as the
message says. A re-run keeps the existing `.env`, applies only
migrations not yet applied, and issues a new setup code only while the install
has no accounts. For an unattended run, `--timezone <Area/City>` answers the
question. `ops/install --help` lists the options.

The database starts empty: no shops, accounts or categories.

### 4. Write the backup and mail settings

Follow [ops/BACKUP.md](../ops/BACKUP.md), section 2. The customer's own
off-site bucket and passphrase go in `ops/secrets/credentials.conf`, the mail
settings in `ops/mail/msmtp.conf`, and the owner's alert address in
`ops/mail/alert-email`. All three are ignored by Git and written on the machine. Then restart the
database so it picks up the credentials, create the backup stanza, check it,
and send a test email:

```sh
chmod 600 ops/secrets/credentials.conf ops/mail/msmtp.conf
docker compose restart db
docker compose exec -T -u postgres db pgbackrest --stanza=statcat stanza-create
docker compose exec -T -u postgres db pgbackrest --stanza=statcat check
echo "Test from $(hostname)" | sudo ops/backup/notify.sh "Test alert"
```

`check` ends with `completed successfully`, and the test email reaches the
address in `ops/mail/alert-email`. Until the stanza exists, the database log
shows an `archive-push` error every time a WAL segment closes. That is expected
between steps 3 and 4: PostgreSQL keeps those segments and pushes them once
`check` passes.

**Mail for password reset (optional).** The dashboard can email a one-time
reset link from **Forgot your password?** on the sign-in page. It does not use
msmtp, which only the host can reach; it has its own keys in `.env` (the same
mailbox can serve both). Edit `.env` on the machine and set `SMTP_HOST`,
`SMTP_PORT` (587, or 465 with `SMTP_SECURE=tls`), `SMTP_USER`, `SMTP_PASSWORD`,
`SMTP_FROM` if it differs from `SMTP_USER`, and `APP_BASE_URL`, the dashboard's
Tailscale Serve address (`https://<machine>.<tailnet>.ts.net`, no path). Then
rebuild the app so it reads them:

```sh
docker compose up -d app
```

Open the sign-in page, choose **Forgot your password?**, and enter the owner's
address: the link arrives within a minute and lasts 30 minutes. If a setting is
wrong, the page shows the "ask the owner" text instead of the form, and the app
log names the key, never its value (`docker compose logs app`). A mail server
that refuses the message is logged the same way. Leave `SMTP_HOST` empty to skip mail: the page
then tells people to ask the owner or an administrator, who give a reset link
from the Accounts page or with `ops/statcat-tool npm run user -- reset-link
<email>`. Each address may ask ten times an hour, and one account gets at most
three links an hour. A reset link does not get past two-step sign-in.

**Bank balances (optional).** The owner can see what each of the business's
bank accounts holds on the **Bank** page, read through SimpleFIN Bridge. There
is nothing to set on the machine beyond `BANK_LINK_KEY`, which step 3 wrote.
The owner does the rest in the app: **Settings → Bank balances → Connect a
bank**, then follows the steps there (a SimpleFIN Bridge account, which the
business pays for itself, and a setup token pasted once). Check first that
SimpleFIN Bridge supports the business's banks. The app reaches SimpleFIN over
the stack's `frontend` network, as it does mail; no port opens and nothing
reaches the machine from outside. Statcat only reads balances, never
transactions, and asks at most once an hour.

The connection is stored encrypted under `BANK_LINK_KEY`, so the key lives in
`.env` and nowhere else. Keep it with the copy of `.env`. If it is lost or
changed, nothing in the books is affected: the Bank page says the connection
cannot be read, and the owner disconnects and connects again with a new setup
token. If the owner disconnects, they also remove Statcat from their SimpleFIN
Bridge account.

### 5. Tailscale

Join the machine to the tailnet with the tag `tag:statcat`, then serve the app:

```sh
sudo tailscale serve --bg 3000
```

Never enable Funnel, and never publish a port. The ACL that limits who can
reach the machine is in [ops/SECURITY.md](../ops/SECURITY.md).

Tailscale Serve is the one proxy in front of the app, which is what
`TRUSTED_PROXY_HOPS=1` in `.env` (the default) says. Sign-in limits and the
audit trail read the client's address from the entry it adds. Change the value
only if another proxy is put in front of Serve, and never set it higher than the
number of proxies actually there.

### 6. Set up the business

The install script printed the one-time setup code. To issue a new one, for
example because the owner sets up later than 24 hours from now, run on the
install machine:

```sh
ops/statcat-tool npm run setup -- code
```

It prints a code like `XXXX-XXXX-XXXX` on this terminal only; only its hash is
stored. The code lasts 24 hours and works once.

Open the app over Tailscale. With no accounts yet, every page goes to
`/welcome`. Type the code there, then fill in the business (name, currency,
timezone), the owner's account, the shops with any counter lines, and the
starting expense categories. Everything is saved at once and the owner is
signed in.

- Five wrong codes lock setup for 15 minutes. Running the command again gives
  a new code and clears the lock.
- Setup closes for good once any account exists. After that, accounts are
  added on the Accounts page (or `npm run user`), shops on the Shops page.
- Hand the code to the owner in person, never through chat or email. If the
  owner sets up later, issue the code when they are ready.

The command-line route still works, for example on an install set up before
this page existed: `npm run user -- create <owner email> owner "<owner name>"`,
then `npm run shop -- add "<shop name>"` and `npm run category -- add
"<category>"` (add `--pays-staff` to the one staff pay is filed under; the
owner can also set that later, on the category's page under Lists). If accounts exist but no shop does, the owner is sent to the
Shops page on sign-in to add one.

Accounts made at the command line work in every shop. To keep someone to
some shops, name each one: `npm run user -- create <email> member "<name>"
--shop "<shop name>" --shop "<another shop>"`, or later `npm run user --
set-shops <email> --shop "<shop name>"` (`set-shops <email> all` gives every
shop back). The owner always works in every shop. The same choice is on the
Accounts page, where a new account must be given its shops.

A password typed at the command line (`create`, `set-password`) is known to
whoever typed it, so that account is asked to choose its own password at its
next sign-in, before anything else opens. Add `--keep` only when the account's
holder typed it themselves. `reset-link` needs neither: the person sets their
own password from the link.

**Two-step sign-in.** The owner and administrators must set up an
authenticator app (any app that makes six-digit codes) the first time they sign
in, before anything else opens; staff may turn it on from **Sign-in security**
under their name. Each person gets ten one-time recovery codes when they set it
up. Someone who has lost both their phone and their codes is reset on the
install machine, after you have confirmed who is asking:

```sh
ops/statcat-tool npm run user -- reset-two-step <email>
```

That ends their authenticator and every session; a role that must use it sets
up a new app at its next sign-in. `TWO_STEP_REQUIRED_ROLES` in `.env` lists the
roles that must use it (default `owner,admin`; empty requires it of nobody).

Entries can be dated up to seven days ahead of today, so a mistyped year is
refused rather than filed where no report shows it. A customer who enters
further in advance can have the limit raised, on their install, by the owner:
`ALTER DATABASE statcat SET statcat.entry_days_ahead = '30';` run as the
database owner with `psql` in the `db` container, then restart the app so its
connections pick it up.

Entries also cannot be dated before 1 January 2000, so a year typed as `0202`
is refused. A customer bringing in older records can have the earliest date
moved back the same way:
`ALTER DATABASE statcat SET statcat.entry_earliest_date = '1990-01-01';`
(the date is written `YYYY-MM-DD`), then restart the app.

### 7. Backups

Install and enable the systemd units ([ops/BACKUP.md](../ops/BACKUP.md),
section 3), then run the first backup and the first restore test. Each command
returns when the job ends:

```sh
sudo cp ops/systemd/*.service ops/systemd/*.timer ops/systemd/*.mount /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now statcat-backup.timer statcat-restore-test.timer statcat-drive-reminder.timer statcat-storage.timer statcat-update-check.timer
sudo systemctl enable --now statcat-updater.service
sudo systemctl enable mnt-statcat.mount statcat-snapshot.service
sudo systemctl start statcat-backup.service
journalctl -u statcat-backup.service -n 20 --no-pager        # ends "succeeded: <label>"
sudo systemctl start statcat-restore-test.service
journalctl -u statcat-restore-test.service -n 20 --no-pager  # ends "PASS: ..."
sudo systemctl start statcat-storage.service
journalctl -u statcat-storage.service -n 5 --no-pager        # ends "the disk has room"
```

Then prepare the backup drive and take its first snapshot
([ops/BACKUP.md](../ops/BACKUP.md), section 4), and check that the Backups page
shows both copies and, under Storage, the database and this machine's disk.
Backups run weekly on Monday at 12:00am. A failed backup emails the install's
owner, and so does a disk that is nearly full (checked daily at 6:00am).

The same units include the daily check for a newer release
(`statcat-update-check.timer`, every morning around 4:00am). It asks the registry for
the newest release tag, sends nothing about the install, and records what it
finds, which the owner sees in Settings under "Statcat version". It emails
the owner the first time a newer release appears, and never updates anything.

`statcat-updater.service` is what lets the owner update from Settings, with no
terminal. It looks in the database every 20 seconds for an update the owner
asked for, and carries it out ("Deploy a release"). It listens on nothing and
starts nothing by itself. The check records whether it is running, and Settings
shows the **Update now** button only when it is, so start it before the check.
To keep updates in your own hands instead, leave it out: the owner is then told
to ask you.

Run the check once now, and it should end with `is the newest release.`:

```sh
sudo systemctl start statcat-update-check.service
journalctl -u statcat-update-check.service -n 5 --no-pager
```

A failed check changes nothing the install can do: Settings says the checks
are failing, and the install runs on as it is.

### 8. Hand over

Before you leave the site, check each of these:

- [ ] `docker compose ps` shows `app` and `db` both healthy, and
      `curl -fsS http://127.0.0.1:3000/api/health` exits 0.
- [ ] Restart the machine (`sudo reboot`; on a Mac mini, restart the Mac
      itself). Without anyone signing in to it, the app answers over
      Tailscale again within a few minutes.
- [ ] From one of the client's own devices on the tailnet, the dashboard
      opens at `https://<machine>.<tailnet>.ts.net`, and a device that is not
      in `group:statcat-staff` cannot reach it.
- [ ] In the Tailscale admin console, **key expiry is disabled** for this
      machine. Otherwise it drops off the tailnet when its key expires,
      typically after 180 days.
- [ ] `systemctl list-timers 'statcat-*'` lists the backup, restore-test,
      drive-reminder, storage and update-check timers, each with a next run.
- [ ] `systemctl is-active statcat-updater.service` says `active`, unless you
      are keeping updates to yourself.
- [ ] The first backup ended `succeeded`, the restore test `PASS`, the
      drive snapshot email said it was safe to unplug, and the Backups page
      shows both copies.
- [ ] A copy of `.env` and the backup repository passphrase is stored
      somewhere that is not this machine (your password manager). Without
      them no backup can be restored onto new hardware.
- [ ] The owner has signed in, set up two-step sign-in and saved their
      recovery codes, and has each staff account they need.

Tell the owner what is theirs to do:

- **Every week:** plug in the backup drive, wait for the "safe to unplug"
  email, and keep the drive away from the shop. A daily email says when it is
  overdue.
- **Any alert email** about a failed backup: forward it to you.
- **When an email says a newer release is out:** open Settings and choose
  **Update now**, at a quiet moment. If Settings says to ask whoever looks
  after the machine, that is you.
- **Leave the machine on and plugged in**, on its UPS if there is one.

## AI access (optional)

The owner can let an AI assistant read the books: Claude Code, Codex (the
command line tool or editor extension) or Claude Desktop, on a computer in
the business's tailnet. The service speaks MCP, an open standard, so either
assistant can use the same key. It is off until the owner asks for it, and it
only reads; nothing an assistant does through it changes an entry. A key that
may draft can propose an entry, but a person saves it in Statcat (see
**Drafts** below). Claude or
ChatGPT on the web or a phone, and the desktop apps' own "connectors", cannot
use it: they connect from Anthropic's or OpenAI's servers, which would need a
public address, and an install has none. Never enable Funnel or publish a port
for it.

What the assistant reads is sent to whoever runs its model (Anthropic for
Claude, OpenAI for Codex, and so on) to answer the question, unless the model
runs on the computer itself. Tell the owner this before
switching it on, and keep pay and bank figures off a key unless they want the
assistant to see them.

**Switch it on.** On the install machine, add the profile to `.env` and start
the AI access service, then offer it to the tailnet on its own port:

```sh
cd /opt/statcat
echo 'COMPOSE_PROFILES=claude' >> .env
docker compose -f compose.prod.yaml up -d --wait mcp
sudo tailscale serve --bg --https=8443 http://127.0.0.1:3001
```

Set `APP_BASE_URL` in `.env` to the dashboard's https address with no path
(`https://<machine>.<tailnet>.ts.net`), if mail did not already need it
(step 4). The AI access page builds the address to give an assistant from it,
and the service builds the link it hands back for a draft from it; without it
the page says to ask whoever installed Statcat, and a draft's link is only
`/drafts/<number>`. After changing it, `docker compose up -d app mcp`.

`COMPOSE_PROFILES` in `.env` keeps the service running through every update
(`ops/update` starts it with the rest). The service is the app's own image
started as the AI access service (`STATCAT_SURFACE=claude`; the name
predates Codex): it answers only `/mcp` (and `/api/health`),
reads as the least-privilege database role, and the dashboard on port 443
does not answer `/mcp` at all.

**Allow only chosen computers.** In the Tailscale ACL, tag each computer that
may use an assistant `tag:statcat-claude` and allow that tag port 8443; staff keep
port 443 only. The rule is in [ops/SECURITY.md](../ops/SECURITY.md). A tagged
computer acts as the tag on the tailnet, not as its user, so tag only
computers that are there for this.

**Make a key.** The owner makes keys on the **AI access** page (Admin
menu, owner only): a name for the computer, the shops it reads (or every
shop), what it reads, and how long it lasts. Books, stock and what is owed
are ticked; pay and bank only if the owner ticks them (pay is read one shop
at a time; bank balances are the figures Statcat last stored, never a fresh
check, and accounts every shop shares need a key for every shop). A key lasts 90 days
unless they choose otherwise, at most 366. The key is shown once on that
page, with the settings for each kind of app beside it (Claude Code, Codex,
Claude Desktop, any other MCP app); put it straight into the computer's
settings. Never send it in chat or email.

Keys can also be made on the install machine:

```sh
ops/statcat-tool npm run claude-key -- create "Office laptop" --owner <owner email> --shop "<shop name>"
```

Name each shop with `--shop`, or give `--all-shops`; `--scope` and `--days`
work as on the page (`--scope books --scope pay` and so on). The key is
printed once on this terminal.

**Connect the assistant.** On the computer, keep the key in the environment
(for example in the shell profile, readable only by its user) as
`STATCAT_AI_KEY`. For Claude Code, add the server to `~/.claude.json` or a
project's `.mcp.json`:

```json
{
  "mcpServers": {
    "statcat": {
      "type": "http",
      "url": "https://<machine>.<tailnet>.ts.net:8443/mcp",
      "headers": { "Authorization": "Bearer ${STATCAT_AI_KEY}" }
    }
  }
}
```

For Codex, add it to `~/.codex/config.toml`:

```toml
[mcp_servers.statcat]
url = "https://<machine>.<tailnet>.ts.net:8443/mcp"
bearer_token_env_var = "STATCAT_AI_KEY"
```

Any other app that speaks MCP works the same way, whichever model it runs
(Cline, Continue, Cursor, OpenCode, Goose and others, with DeepSeek, a local
model through Ollama, and so on): add an MCP server over HTTP (streamable
HTTP) at the address above, sending the header
`Authorization: Bearer <the key>`. A model that runs on the computer itself
sends nothing outside the tailnet.

For Claude Desktop, and any app that can only start a local program rather
than connect to an address, the AI access page offers the **bridge**: a small
program that runs on the computer, needs Node 20 or later, and passes each
call on to the address above with the key. It keeps nothing, and what the key
may read is still decided by the install. Download it from the slip shown
with a new key:

- **Claude Desktop:** download `statcat.mcpb` (the Statcat extension) and
  open it. Claude Desktop installs it and asks for the address and the key,
  and keeps the key in the computer's keychain.
- **Other apps:** download `statcat-bridge.mjs` and add it as a local (stdio)
  MCP server: command `node`, argument the file's path, with `STATCAT_URL` set
  to the address above and `STATCAT_AI_KEY` to the key in its environment.

To check the bridge by hand, run it with both set; it waits silently for an
app on its input, and prints a plain reason and stops if the address or key is
wrong:

```sh
STATCAT_URL=https://<machine>.<tailnet>.ts.net:8443/mcp STATCAT_AI_KEY=<the key> node statcat-bridge.mjs
```

Each update brings a new bridge; one already installed keeps working, since
it only passes calls on.

**Claude Code plugin (optional).** Instead of the settings above, Claude
Code can take Statcat's plugin, which sets up the connection and adds the
Statcat skill in one. Download `statcat-plugin.zip` from the slip shown with
a new key, unzip it in a folder where it can stay (it is loaded from there),
and run in that folder:

```sh
claude plugin marketplace add ./statcat
claude plugin install statcat@statcat
```

Claude Code asks for the address above and the key, and keeps the key in its
own credential store, so no file or environment variable holds it. Use the
plugin or the hand-written settings, not both. Each update brings a new
plugin; to take it, unzip the new one over the old folder and run
`claude plugin update statcat@statcat`.

**The Statcat skill (optional).** The service sends every assistant short
core rules when it connects (start with the overview, amounts are cents,
never guess a shop, a draft is not saved until a person confirms it), so
nothing more is needed. The skill adds a longer guide: which tools answer
common questions and how to propose drafts. The plugin has it; for others,
download `statcat-skill.zip` from the same slip:

- **Claude Desktop:** upload the zip in Claude Desktop's skills settings.
- **Codex:** unzip it into `~/.agents/skills/`, so the skill is at
  `~/.agents/skills/statcat/SKILL.md`, and restart Codex.

Ask the assistant "Which shops can you see in Statcat?". It should name the
key's shops and nothing else.

**Drafts.** Tick **Drafts** on a key (or add `--scope drafts`) and the
assistant may propose a new expense, a correction or a void. Nothing is saved:
it hands back a link to `/drafts/<number>` on Statcat, where a person signed in
to Statcat checks it. An expense is saved with **Record this expense**; a
correction or void opens the usual correction screen, filled in, and is saved
only when confirmed there. The entry is saved as that person, and the draft
records which key proposed it. A draft lasts 48 hours, a key may have at most
50 waiting, and pay is never drafted (record it on the Pay page), nor may a
correction move an expense into a pay category. A proposal the form itself
would refuse (an amount that is not a figure, a day past the latest an entry
may take, a payee not listed for the category) is refused to the assistant
when it proposes it, so nobody opens a draft that cannot be saved. Only
people who work in the draft's shop can open it. Drafts are
listed on the AI access page, and a person can discard one with a note. Drafts
is never ticked to begin with.

**Revoke a key** when a computer is replaced, lost or no longer used: Revoke
beside it on the AI access page, with a reason. It stops at its next
call. The page also lists the assistant's recent calls (which key, what it asked
for, the shop, how it ended; never a figure). From the install machine:

```sh
ops/statcat-tool npm run claude-key -- list
ops/statcat-tool npm run claude-key -- revoke <id> --reason "Laptop replaced"
```

**Switch it off** entirely:

```sh
sudo tailscale serve --https=8443 off
docker compose -f compose.prod.yaml stop mcp
```

Then take `COMPOSE_PROFILES=claude` out of `.env`. Keys stay in the database
(as hashes) and still work if it is switched on again; revoke them if not.

Backups and restores need nothing new: keys are rows in the database.

## Publish a release

The owner publishes; CI builds. First pin the migrations the release ships
(`npm run migrations:pin -- v1.2.3` on `development`, through its own pull
request, as "Cutting a release" in `docs/PROJECT_CONTEXT.md` describes), so
none of them can change afterwards. The same pull request adds the release's
notes, `docs/releases/v1.2.3.md`. Then open a pull request from
`development` into `main` and wait for every check to pass. Pull requests into `development` run
only the light checks; this one is the first to run the heavy ones (end-to-end
tests, the ARM64 build, the install, update and backup-drill jobs, and the
release dry run). Merge it, then tag the merge commit and push the tag:

```sh
git switch main && git pull
git tag -a v1.2.3 -m "Statcat v1.2.3"
git push origin v1.2.3
```

The Release workflow refuses a tag that is not `v<major>.<minor>.<patch>`,
whose commit is not on `main`, or that has no notes in `docs/releases/`. It runs every CI check again on that commit,
then builds the app, tool and database images for amd64 and arm64, pushes them
to `ghcr.io/stacksandscripts/statcat-{app,tool,postgres}`, signs them, and
publishes `ghcr.io/stacksandscripts/statcat-bundle:<tag>`:
`compose.prod.yaml` pinned to those images by digest, `ops/` and this runbook.
It then verifies the bundle with [`ops/verify-release`](../ops/verify-release),
the check an install runs, and last adds the release to GitHub's
[Releases page](https://github.com/stacksandscripts/statcat/releases) with its
notes. An entry already there is left alone. The run's summary lists every image digest.

The workflow publishes with the run's own GitHub token, so there are no
stored registry keys and nothing to set up beforehand. Every release is for
every install, security fixes included: there is one line of releases, and a
fix ships as the next patch version. Pull-request dry runs (Release dry run)
publish under `statcat-ci-*`, which no install accepts.

**A release that needs a hand on the machine** (a systemd unit to copy, a value
to add to `.env`, a command to run) goes in
[`ops/manual-steps`](../ops/manual-steps), one tag a line, in the pull request
that brings the step, with the step itself under "Release notes for
migrations". An update started from Settings stops at such a release with
nothing changed and tells the owner to ask you. Leave it out and the button
installs the release without the step.

A published tag is never moved or reused. To fix a bad release, publish the
next patch version.

## Deploy a release

There are two ways to start one, and both do the same work.

**From Settings**, by the owner, with no terminal. When the daily check has
found a newer release, the top of Settings says so. **Update now** says what
will happen and asks once, and the page then shows each step. Nobody can save
anything for a minute or two while Statcat restarts. The app cannot touch the
machine: the button only records the request, which the database takes from the
owner alone and only for the newest release this machine found. The machine's
own service, [`ops/updater`](../ops/updater), picks it up within 20 seconds. A
request it does not reach within ten minutes is dropped, so an update never
starts by surprise after the machine comes back on.

The button needs `statcat-updater.service` ("New install", step 7). To follow
one from the machine: `journalctl -u statcat-updater.service -f`.

**By hand**, with [`ops/update`](../ops/update), on the install machine:

```sh
cd /opt/statcat
ops/update <release tag>
```

It asks once before changing anything, and for your password when it starts
the backup. Only one update runs at a time, so it refuses while one started
from Settings is under way. In order, either way:

1. it checks the app is healthy now;
2. it downloads the release into `releases/<release tag>` and checks it with
   [`ops/verify-release`](../ops/verify-release): the bundle and every image
   must be signed by the release workflow for that tag. Then it pulls the
   images. Until here nothing on the machine has changed, so a failure only
   means trying again later. From Settings, it also stops here if the release
   is listed in `ops/manual-steps`;
3. it runs a backup (`statcat-backup.service`) and stops if it fails;
4. it keeps the current release's files in `releases/.previous`, then puts the
   new release's files in place. `.env`, `ops/secrets/` and `ops/mail/` are
   never touched;
5. it runs `ops/statcat-tool npx drizzle-kit migrate` with the new release's tool
   image, restarts the stack on the new images, and checks `/api/health` and
   that the database has every migration in the release;
6. it logs the result in `releases/update.log` and emails the install's owner.

Read the release's notes under "Release notes for migrations" (in
`releases/<release tag>/docs/RUNBOOK.md`) when it asks. Afterwards, sign in,
open a page the release changed, and save one entry.

If the release changed a systemd unit, copy the units again as in "New
install", step 7.

### When an update fails

Started from Settings, the page says what happened, and the owner is emailed
unless the update never started.
What each message means for you:

| Settings says                                          | What to do                                                                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| It could not be downloaded, or did not pass its checks | Nothing changed. Check the internet connection and try again. If it keeps failing, `journalctl -u statcat-updater.service -n 50` says why. |
| It needs a step done on the install machine itself     | Nothing changed. Follow the release's note below, and update by hand.                                                                      |
| The backup that runs first failed                      | Nothing changed. Fix the backup ([ops/BACKUP.md](../ops/BACKUP.md)), then try again.                                                       |
| It stopped before anything changed                     | Try again. The journal says why it stopped.                                                                                                |
| The install machine did not pick it up in time         | Nothing changed. Check `systemctl status statcat-updater.service`, then try again.                                                         |
| The version before was put back                        | See "Before any migration ran" below.                                                                                                      |
| It stopped part of the way through                     | See "After a migration ran" and "When it could not tell" below.                                                                            |
| It was cut off while it was being installed            | See "When the machine went down part of the way through" below.                                                                            |

After the last two, and after a step on the machine itself, Settings offers no button until the machine runs that
release, or a newer one comes out. By hand, `ops/update` prints the same, and
exits 0 when it updated, 1 when nothing changed, 10 when it put the previous
release back, and 11 when someone has to look.

- **Before any migration ran** (the new app never came up healthy, say),
  `ops/update` puts the previous release back, restarts it and checks it. It
  ends with `was rolled back`, and the install runs the old release as before.
- **After a migration ran**, the previous app may not work on the new schema,
  so it rolls nothing back and says so. Either publish a fixed release and run
  `ops/update` again, or restore the database to the time it printed
  ([ops/BACKUP.md](../ops/BACKUP.md), section 8), then put the old release
  back with the command it printed:
  `ops/update --from-dir /opt/statcat/releases/.previous --allow-downgrade --no-backup`.
- **When it could not tell** (the database did not answer after the failure),
  it rolls nothing back and says the applied migrations could not be counted,
  with the number there were before the update. Bring the database up
  (`docker compose -f compose.prod.yaml ps`, then `logs db`), and count them:

  ```sh
  docker compose -f compose.prod.yaml exec -T db sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from drizzle.__drizzle_migrations"'
  ```

  The same number as before means no migration ran: put the old release back
  with the `--from-dir` command above. A higher number means one did: follow
  "After a migration ran".

- **When the machine went down part of the way through** (a power cut while
  the release was going in), the files may be a mix of both releases. Finish
  the update by putting all of the new release's files in place and running the
  steps that were left. Each is safe to run twice:

  ```sh
  cd /opt/statcat
  cp -a releases/<release tag>/. .
  ops/bank-key
  ops/statcat-tool npx drizzle-kit migrate
  docker compose -f compose.prod.yaml up -d --wait
  curl -fsS http://127.0.0.1:3000/api/health
  ```

To look at the stack yourself:

```sh
docker compose ps                          # app and db both "healthy"
curl -fsS http://127.0.0.1:3000/api/health # exits 0
docker compose logs --tail 50 app          # no errors since the restart
tail releases/update.log
```

`ops/update --help` lists the options. `--no-backup` is only for a release with
no migration; `--from-dir` takes a release already checked with
`ops/verify-release`, for example one brought on a drive.

## Release notes for migrations

Extra checks for releases that carry a migration go here, newest first.

### 0055 update requests

Adds the **Update now** button to Settings, so the owner can install a release
without a terminal ("Deploy a release"). New table `update_requests`: only the
owner may ask, in their own name (SC095), and only for the newest release this
machine found, one at a time (SC096). The migration changes no business record.

An install made before this release needs one step, once, after updating to it.
Until then Settings shows no button and says to ask you:

```sh
cd /opt/statcat
sudo cp ops/systemd/*.service ops/systemd/*.timer ops/systemd/*.mount /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now statcat-updater.service
sudo systemctl start statcat-update-check.service
```

### 0054 other income

Adds the kind "Other income" to Other money in, for money that is revenue but
not a sale, such as rent received, a fee or a commission. The day, Reports and
profit and loss now show "Other income" where they showed loan interest
alone, and count both (view `other_income`). Money in already recorded keeps
its kind, so none of it becomes revenue. The migration changes no business
record and needs no step of its own.

### 0053 tips held

Lets the owner mark a counter line as held for others, such as card tips
(Shops page). Its takings are counted with the day but are not revenue, and
carry no sales tax. Each day's entry keeps whether its line was held when it
was recorded, so days recorded before the owner marks a line stay revenue.
The migration changes no business record and needs no step of its own.

### 0052 volume units

Lets a product type be measured by volume (ml, L or US fl oz), with stock kept
in millilitres, alongside weight and count. Existing types keep their
measure. The database refuses a sale or saved price per a unit of the other
measure (SC094). The migration changes no business record and needs no step
of its own.

### 0051 day charges

Lets a service or an item the shop does not stock be sold on the day's page
as a charge (a label, a quantity and a price), as on an invoice, with the
sales tax chosen on the form. A charge takes no stock, so it can be sold with
Products & stock switched off. A charge rung up with a tax that is no longer
charged is refused (SC093). The migration changes no business record and
needs no step of its own.

### 0050 product sale tax

Lets the owner set the sales tax a product type's sales charge off an invoice
(Products & stock, Manage type), and say on Settings whether typed prices
already include the tax (VAT, GST) or have it added on top (US sales tax, the
default). Each sale keeps the tax it was recorded under. Sales already
recorded carry no tax, and nothing changes until the owner chooses a tax. The
migration changes no business record and needs no step of its own.

### 0049 sales from a count

Adds "Sales from a count" (Products & stock, and "From a count" on a day's
product sales): for a shop that writes nothing down while it trades, the
count of what is left at the end records the rest as product sales at the
price typed or saved, with what was given away as $0 sales and what was
damaged as a "Damaged" adjustment. Adds `stocktakes.kind` ('count' or
'sales', every existing count stays 'count'), the sold, given and damaged
amounts on `stocktake_lines`, and `bulk_sales.stocktake_id`. The database
refuses a count whose entries do not bring the books to it (SC092). The
migration changes no business record and needs no step of its own.

### 0048 day ends at

Lets the owner say what hour the business's day ends (Settings, "The day ends
at"), for a business open past midnight. Every install starts at Midnight, so
nothing changes until the owner picks a later hour. The latest date an entry
can take, a product's cost history and the assistant's drafts now read
"today" from the database function `business_today()`. The migration changes
no business record and needs no step of its own.

### 0047 till check

Adds the optional daily till check (table `till_checks`): the cash a till
started with, took, paid out and was counted with, and how far the count is
over or short. It adds an empty table, changes no business record and needs
no step of its own.

### 0046 counter tax

Lets the owner say which sales tax is in a counter line's takings (Shops
page). Each day's entry keeps the rate it was recorded under, and reports
count counter revenue after that tax (view `counter_revenue`). The migration
changes no business record and needs no step of its own: no line has a tax
until the owner chooses one, and days recorded before then carry none.

### 0045 cost on date

Keeps each product's cost from the day it was set (table `product_costs`), so
profit and loss values stock at the cost in force on the day. The migration
fills the history in from the audit trail: a product's first cost counts from
the start, and each later change from the day it was made. It changes no
business record and needs no step of its own. After updating, the profit
shown for a past period can differ from before for a product whose cost has
changed since; from then on a past period keeps its figures.

### 0044 money in

Adds the **Other money in** page (table `money_in`) for money that comes in
but is not a sale: what the owner puts in, money borrowed, a supplier's
refund, or anything else. None of it is revenue; a supplier's refund is taken
off the cost of the category it was spent under in profit and loss. An entry
is fixed once recorded and only voided, with a reason (SC090). It adds an
empty table and needs no step of its own.

### 0043 wording

Rewords the refusals for AI access keys and splits the bill and repeating-bill
refusals into one code per rule (SC086 to SC089). It changes only database
functions, touches no business records and needs no step of its own.

### 0042 outside profit

Lets the owner mark an expense category as not a business cost, such as owner
drawings or tax paid over (the category's page under Lists). Its expenses stay
money out on the day and in Reports; profit and loss lists them under the
result instead of taking them off it. Only the owner sets it, and a category
that buys stock or pays staff cannot be one (SC085). No category is marked
until the owner chooses, so the migration needs no step of its own.

### 0041 review fixes

Fixes from a review of returns, bills, credit and stocktakes (SC081 to SC084):
a sale line with a return keeps what it sold and its price, a bill's payment
stays under the bill's category and supplier, a credit sale's payments cannot
drop below the cash refunded on it, and a skipped period of a repeating bill
is only voided by an administrator or the owner. A stocktake now compares
with the stock at the end of the day counted. Each credit payment's tax is
worked out as it stood on the day it was paid, so a later return no longer
moves the tax of earlier days: where a return followed a payment, an earlier
day's tax can read differently after the update. It needs no step of its own.

### 0040 storage samples

Adds the Storage panel on the Backups page (table `storage_samples`, function
`storage_low`). It touches no business records. An install made before this
release does not have the daily storage check yet: after the update, copy and
enable the units again as in "New install", step 7, then run it once:

```sh
cd /opt/statcat
sudo cp ops/systemd/*.service ops/systemd/*.timer ops/systemd/*.mount /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now statcat-storage.timer
sudo systemctl start statcat-storage.service
```

Until then the page shows the database's size and says the disk is not
measured. Backblaze is measured from the next weekly backup, and the drive
from its next snapshot.

### 0039 input limits

Holds every typed text to the length its form allows, caps every amount at
1,000,000,000.00, and refuses an entry dated before 1 January 2000 (SC080),
so a year typed as `0202` is not saved. The length and amount checks apply
to rows already stored too; the forms already held text to these lengths.
Rows already stored keep their dates. To allow older entries on one install,
see "6. Set up the business". It changes no business record and needs no step
of its own.

### 0038 draft checks

Tightens what an assistant may draft (a day too far ahead, or a correction
into a pay category, is refused when proposed) and adds an index to the
activity log for the AI access page. It touches no business records and needs
no step of its own.

### 0037 AI drafts

Adds the table for drafts an assistant proposes (`claude_drafts`) and the
`drafts` scope on a key. It touches no business records; no key drafts until
the owner ticks Drafts on a new one.

### 0036 Claude keys

Adds the tables for Claude keys (`claude_keys`, `claude_key_shops`). It touches
no business records, and AI access stays off until the owner switches it
on ("AI access" above).

### 0035 bank balances

Adds the optional Bank page (tables `bank_links`, `bank_accounts`,
`bank_balances`). It touches no business records. An install made before this
release has no `BANK_LINK_KEY`, and the `ops/update` that runs this update is
the previous release's, which does not add one. After the update, once:

```sh
cd /opt/statcat
ops/bank-key
docker compose up -d app
```

`ops/bank-key` prints only whether it added a key; it never replaces one.
Later updates run it themselves. Until then the Bank page says bank balances
are not set up, and everything else works as before.

### 0034 free features

Removes the paid-feature locks (SC048) and the licence tables. It touches no
business records. An install made before this release may still have
`ops/identity/` and the `statcat-licence-check` units on the machine; they do
nothing now. Remove them after the update:

```sh
sudo systemctl disable --now statcat-licence-check.timer
sudo rm -f /etc/systemd/system/statcat-licence-check.service /etc/systemd/system/statcat-licence-check.timer
sudo systemctl daemon-reload
rm -rf /opt/statcat/ops/identity
```

Then copy and enable the units again as in "New install", step 7, which adds
the daily update check.

### v0.1.0: 0000 baseline

The starting schema for every install, in one migration. Nothing to check
beyond step 6.

Before this release the development migrations 0000 to 0006 were squashed into
this one file, which builds the same schema. A development database migrated
before the squash needs nothing: the baseline carries the timestamp of the
last migration it replaces, so drizzle-kit sees nothing new to run there. Its
`drizzle.__drizzle_migrations` still counts 7 rows against 1 file, so step 6's
count check only holds on a database migrated after the squash.

## New machine for an existing install

Moving an install to new hardware: prepare the new machine as in "Prepare the
machine", do steps 1 and 2 of "New install" (with the
release the old machine runs), then put
the old install's `.env` in `/opt/statcat` (mode 600) instead of running
`ops/install`: a restore needs the **same** two database passwords, and the
same `BANK_LINK_KEY` keeps the bank connection readable (without it, the owner
connects the bank again). Write the
backup and mail settings (step 4), then restore instead of migrating an empty
database, as [ops/BACKUP.md](../ops/BACKUP.md) describes for "the machine is
gone". Retire the old machine before the new one archives: only one machine
may archive into a backup repository at a time.

## Backups

```sh
sudo systemctl start statcat-backup.service           # run a backup now
journalctl -u statcat-backup.service -n 20 --no-pager # check how it went
```

The timers, the restore test and recovery are covered in
[ops/BACKUP.md](../ops/BACKUP.md).
