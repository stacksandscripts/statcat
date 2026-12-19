Every account has one of three roles. Each role can do everything the one
before it can.

| Role          | In one line                                                                          |
| ------------- | ------------------------------------------------------------------------------------ |
| Member        | Records the day's work.                                                              |
| Administrator | Also corrects and voids entries, closes periods, and looks after the install's data. |
| Owner         | Also manages accounts, shops and settings, and sees pay, costs and profit.           |

There is usually one owner. The owner works in every shop. Everyone else,
administrators included, works in the shops the owner gives them.

## What each role can do

| Task                                                              | Member | Administrator | Owner |
| ----------------------------------------------------------------- | :----: | :-----------: | :---: |
| Record revenue, sales, expenses, credit sales, bills and payments |  Yes   |      Yes      |  Yes  |
| Receive, move, adjust and count stock                             |  Yes   |      Yes      |  Yes  |
| Read reports, search and the list of corrections                  |  Yes   |      Yes      |  Yes  |
| Add and rename buyers, payees and other list entries              |  Yes   |      Yes      |  Yes  |
| Correct or void a recorded entry                                  |        |      Yes      |  Yes  |
| Write off a credit sale                                           |        |      Yes      |  Yes  |
| Lend cash, take repayments and write off a loan                   |        |      Yes      |  Yes  |
| Close and reopen periods                                          |        |      Yes      |  Yes  |
| Import entries from a CSV file                                    |        |      Yes      |  Yes  |
| Download every entry as CSV files for the accountant              |        |      Yes      |  Yes  |
| Record money in that is not revenue, and void it                  |        |      Yes      |  Yes  |
| Void a till check so the till can be counted again                |        |      Yes      |  Yes  |
| Set selling prices and set up repeating bills                     |        |      Yes      |  Yes  |
| Merge two list entries into one                                   |        |      Yes      |  Yes  |
| See accounts, suspend one, end a session                          |        |      Yes      |  Yes  |
| See the Backups page                                              |        |      Yes      |  Yes  |
| Add accounts, change roles, restore a suspended account           |        |               |  Yes  |
| Add, rename and retire shops and counter lines                    |        |               |  Yes  |
| Change business settings and switch features on or off            |        |               |  Yes  |
| See who was paid what, and set pay                                |        |               |  Yes  |
| See product costs, and profit and loss                            |        |               |  Yes  |
| See bank balances                                                 |        |               |  Yes  |

## Why it is split this way

- **Members record; they do not rewrite.** A recorded entry is shown, not
  offered for editing. Changing one is a separate, reviewed step for an
  administrator or the owner. See
  [Corrections and closed periods](corrections.html).
- **Pay is the owner's.** Anyone can record a salary payment and choose who it
  paid. After that, only the owner sees whose pay it was.
- **Adding an account is the owner's alone**, because it is the one action
  that hands out access to everything else.

The database enforces these as well as the app. An account that tries
something its role may not do is refused there too.

## Your role and shops

Your role is shown at the foot of the menu, under your name. The menu lists
only the pages your role can open and only the features the business has
switched on.
