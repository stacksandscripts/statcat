> **In short:** the app is reachable only over the business's private
> Tailscale network, the database has no network port at all, and the app's
> own database role cannot delete records or edit the audit trail.

This page is the full account, written for whoever looks after the install.
Its Tailscale access rules are the ones to paste into the Tailscale admin
console during [Prepare the machine](install-prepare.html), step 7.
