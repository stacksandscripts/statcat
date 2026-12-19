A new install is empty: no accounts, no shops, no categories. Until the first
account exists, every address in the app opens the setup page, `/welcome`.
The owner fills it in once.

![The setup page asking for the one-time code](shots/welcome.png 'The setup page on a new install.')

## Get the setup code

The install script printed a one-time code that looks like `XXXX-XXXX-XXXX`.
The owner types it first, which proves they were given it by whoever installed
the machine.

- The code lasts **24 hours** and works **once**.
- Five wrong codes lock setup for 15 minutes.
- If it has expired or been lost, print a new one on the install machine. This
  also clears a lock:

```sh
cd /opt/statcat
ops/statcat-tool npm run setup -- code
```

Hand the code over in person, not by chat or email.

## What the owner fills in

Open the install's address in a browser on a device that is on the tailnet,
for example `https://acme-statcat.your-tailnet.ts.net`. The setup page walks
through these steps:

1. **The code.**
2. **The business.** Its name, currency and timezone. The currency is fixed
   once any money is recorded, so choose carefully. The timezone decides which
   day "today" is.
3. **Your account.** The owner's name, email address and a password of at
   least 12 characters. The email is only a sign-in name: nothing is sent to
   it during setup.
4. **Shops.** One or more shops, each with optional counter lines. A business
   with a single shop needs only one.
5. **Track.** The features to use: Products & stock, Delivery checks, Credit and Loans, all on
   to begin with. Switch off what the business does not use. They can be
   changed later in Settings.
6. **Spending.** The starting expense categories. Pick a starter set (General
   retail, Food & drink or Services) to fill the box, edit it, or start empty.
   Choose which category staff pay is filed under, if any, and which
   categories stock bought is filed under. Profit and loss counts what is
   spent in those as the cost of the goods sold, not as a running cost. The
   General retail and Food & drink sets fill both in.

Everything is saved together at the end, and the owner is signed in. Nothing
is saved if a step is abandoned, so it is safe to go back and change an answer.

## Straight after setup

The owner is asked to set up **two-step sign-in** before anything else opens:

1. Install an authenticator app on a phone (any app that shows six-digit
   codes).
2. Scan the code on the screen, then type the six digits the app shows.
3. Save the ten recovery codes somewhere safe and away from the phone. Each
   one signs you in once if the phone is lost. They are shown only this once.

Then:

- Add an account for each member of staff on the **Accounts** page. See
  [Settings and administration](settings.html#accounts).
- Add products on the **Stock** page if the business uses Products & stock.
  See [Products and stock](stock.html).
- Finish the business details (logo, invoice details, sales tax) in
  **Settings**.

Setup closes for good once any account exists. After that, accounts are added
on the Accounts page and shops on the Shops page.

## If setup has to be done from the terminal

The same things can be created on the install machine, which is useful if the
browser route is not possible:

```sh
cd /opt/statcat
ops/statcat-tool npm run user -- create owner@example.com owner "Owner Name"
ops/statcat-tool npm run shop -- add "Elm Street"
ops/statcat-tool npm run category -- add Rent
```

The password is asked for on the terminal and is never part of the command.
An account whose password was typed by someone else is asked to choose its own
at its first sign-in.
