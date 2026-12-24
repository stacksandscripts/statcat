Everyone signs in with the email address and password of the account the
owner made for them. Accounts live on the install itself: there is no outside
sign-in service, and no "sign in with" button.

![The sign-in page](shots/sign-in.png 'The sign-in page.')

## Your first sign-in

A new account has no password yet. The owner gives you a **setup link**, which
works once. Open it, choose a password of at least 12 characters, and sign in.
A long phrase you can remember is better than a short password with symbols in
it. The business's name and its shops' names are refused as passwords.

![Choosing a password from a setup link](shots/setup-link.png 'What a setup link opens.')

If someone else typed your password for you, you are asked to choose your own
before anything else opens.

## Choosing a shop

If you work at more than one shop, you are asked **which shop you are at**
after your password. There is no default, and only your own shops are listed.
If you work at one shop you go straight in.

![Choosing a shop after signing in](shots/choose-shop.png 'An account that works at two shops chooses one.')

The shop belongs to that sign-in, not to your account. Your phone can be in
one shop while a computer in the back office is in another.

- The current shop is named beside the business name at the top of the menu,
  with a dot in its own colour, and on the buttons that add an entry ("Record
  revenue at Elm Street"). On a phone it sits in the header, next to the Menu
  button.
- To change shop, select the shop's name at the top of the menu. You are asked
  for your password again and signed in afresh to the other shop.
- A page left open on another shop cannot save. The entry is refused and
  nothing is written, so a forgotten browser tab cannot put a figure in the
  wrong shop.

![Changing shop, with the password asked for again](shots/change-shop.png 'Changing shop.')

## Two-step sign-in

With two-step sign-in, a password alone is not enough: you also type a
six-digit code from an authenticator app on your phone.

- **The owner and administrators must use it.** They set it up at their first
  sign-in.
- **Other staff may turn it on** under their name in the menu, at **Sign-in
  security**.
- When you set it up you get **ten recovery codes**. Each signs you in once if
  you lose your phone. Keep them somewhere safe that is not the phone.

![Turning on two-step sign-in, under Sign-in security](shots/security.png 'Sign-in security, before two-step sign-in is on.')

![The second step of a sign-in, asking for the code](shots/two-step.png 'The second step of a sign-in.')

If you lose both your phone and your recovery codes, ask whoever looks after
the install machine. They can reset it there, after checking it is really you:

```sh
cd /opt/statcat
ops/statcat-tool npm run user -- reset-two-step you@example.com
```

## Forgotten password

Choose **Forgot your password?** on the sign-in page.

- If the install has mail set up, enter your email address and a link arrives
  within a minute. It works once and lasts 30 minutes.
- If it has not, the page tells you to ask the owner or an administrator. They
  make a one-time reset link on the Accounts page and pass it to you.

![Asking for a reset link by email](shots/forgot.png 'Forgotten password, on an install with mail set up.')

A reset link does not get past two-step sign-in: you still need your code.

## Changing your password and signing out

- **Change your password** under **Sign-in security**. Changing it ends every
  session for your account, including the one you are in, so you sign in
  again afterwards.
- **Sign out** at the foot of the menu.
- Repeated wrong passwords lock sign-in for a while, both for the account and
  for the device's address. Wait and try again, or ask the owner.

![Changing your password](shots/password.png 'Changing your password.')

An administrator can see which devices an account is signed in on and end any
of those sessions from the Accounts page. Suspending an account ends all of
them at once.
