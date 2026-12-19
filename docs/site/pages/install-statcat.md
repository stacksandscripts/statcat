> **In short:** download and check a release, run `ops/install`, write the
> backup and mail settings, turn on the private address, let the owner set up
> the business, then switch on the backup timers and prove the first backup.

Have these beside you before you start: the Backblaze bucket name, key and
region; the alert mailbox's details and the owner's email address; the backup
drive; and your password manager.

Step 2 needs the release checker, `verify-release`. If you have no copy of the
source on another computer, download it from the project at the release's tag,
on the install machine:

```sh
curl -fsSLO https://raw.githubusercontent.com/stacksandscripts/statcat/<release tag>/ops/verify-release
chmod +x verify-release
```

When step 3 finishes, the script prints a one-time setup code. Keep that
terminal open or write the code down: the owner needs it in step 6.
