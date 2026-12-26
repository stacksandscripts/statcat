This guide takes you from an empty computer to a working install with backups.
You do not need to be a programmer. You do need to be comfortable typing
commands into a terminal and reading what comes back.

Plan on **two to three hours** for a first install. Every command is written
out, and each page says what you should see when a step has worked.

## What you will end up with

- Statcat running on a small computer in the shop or office.
- A private web address, such as `https://acme-statcat.your-tailnet.ts.net`,
  that only the business's own phones and computers can open.
- A backup that runs by itself every week, proved by a restore test, with a
  second copy on a removable drive.

## What you need

**Hardware**

- A 64-bit computer for the install: an x86 mini PC or a Raspberry Pi 5 is a
  good fit. At least 4 GB of memory and a 64 GB SSD.
  [Choose the machine](install-machine.html) has the details.
- A USB drive of 128 GB or more, used only for backups.
- A wired network connection with internet.

**Accounts**, all in the business's own name:

| Account                                   | Used for                                            | Cost                                                    |
| ----------------------------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| [Tailscale](https://tailscale.com)        | The private network staff use to reach the app.     | Free for a small team; check Tailscale's current plans. |
| [Backblaze B2](https://www.backblaze.com) | Off-site storage for the encrypted backups.         | Usually well under $1 a month.                          |
| A mailbox that can send mail              | Alerts when a backup fails or a new release is out. | A Gmail account with an App Password works.             |

**Skills**

- Installing Linux on a computer from a USB stick.
- Connecting to it with SSH, or typing at its keyboard.
- Copying a command, running it, and comparing the output with what the page
  says.

## The steps

1. **[Choose the machine.](install-machine.html)** Pick hardware with enough
   memory and disk, and order the backup drive with it.
2. **[Prepare the machine.](install-prepare.html)** Install Linux, Docker and
   Tailscale, set the timezone, and create the accounts above. About an hour.
3. **[Install Statcat.](install-statcat.html)** Download a signed release, run
   one script, then set up backups and the private address. About an hour.
4. **[Open the books.](first-run.html)** The owner types a one-time code and
   sets up the business, their account and the shops. A few minutes.

After that, [updating](update.html) is a button in Settings, and
[Backups and restoring](backups.html) covers the weekly routine.

## How to read the commands

Commands appear in dark blocks like this one. Type them on the install
machine, one line at a time unless the page says otherwise.

```sh
docker compose version           # v2.x
```

- Text after a `#` is a comment telling you what to expect. You do not need to
  type it.
- Words in angle brackets, such as `<release tag>`, are placeholders. Replace
  the whole thing, brackets included, with your own value: `v1.2.3`.
- `sudo` runs a command as the administrator and may ask for your password.
- If a command prints an error, stop and read it. The scripts say what went
  wrong and are safe to run again once it is fixed.

## Which release to install

Every release is a tag on the project's
[tags page](https://github.com/stacksandscripts/statcat/tags). Use the newest one,
which looks like `v1.2.3`. Each release is signed, and the install
checks the signature before it uses anything, so a tampered or incomplete
download is refused.

## Keeping secrets safe

The install creates passwords on the machine and never shows them. Three rules
keep them safe:

- Never paste a password, key or the contents of `.env` into chat, email or a
  support ticket.
- Keep a copy of `.env` and the backup passphrase in a password manager, away
  from the install machine. Without them a backup cannot be restored onto a
  new machine.
- Hand the one-time setup code to the owner in person.
