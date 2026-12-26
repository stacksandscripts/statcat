> **In short:** when Settings says a newer release is out, the owner chooses
> **Update now**. It backs up first, and puts the old release back by itself
> if the new one fails before changing the database.

## Update from Settings

Only the owner can do this, from any device, a phone included. The owner also
gets one email the first time a newer release appears. Nothing updates by
itself.

1. Open **Settings**. When a newer release is out, the top of the page says so.

   ![Settings, with a newer release available and the Update now button](shots/update-available.png 'A newer release is out.')

2. Choose **Update now**, read what will happen, and confirm. Pick a quiet moment: nobody can save anything for a minute or two
   while Statcat restarts.

   ![The question asked before an update starts](shots/update-confirm.png 'It asks once before starting.')

3. The page shows each step: download and check, back up, install and restart.
   You can leave the page. The update carries on without it.

   ![An update under way, with its three steps](shots/update-progress.png 'An update under way.')

When it is done, Settings says which release it was updated to. If it does not
go through, Settings says why and what to do.

**No button?** If Settings says a newer release is out but shows no button,
updating from the app is not switched on for this install. Whoever looks after
the machine can switch it on with the commands under **0055** in
[Notes for each release](release-notes.html), or update by hand as below.

The rest of this page is for whoever looks after the install machine: how the
update works, how to run it by hand, and what to do when one fails. Before
updating by hand, open [Notes for each release](release-notes.html) and read
the entry for the release you are moving to, if it has one.
