The owner can let an AI assistant read the books and answer questions about
them: "How did Elm Street do last week?", "What is still owed to us?". It works
with Claude Code, Codex, Claude Desktop and any other app that speaks MCP, an
open standard for giving an assistant tools, whichever model it runs. It is
off until whoever installed Statcat switches it on
([AI access](ai-access.html)).

![The AI access page: what the assistant reads goes where, and making a key](shots/ai-access.png 'AI access, seen by the owner.')

## What it can and cannot do

- **It only reads, unless a key may draft.** Nothing an assistant does
  through it records, corrects or voids an entry. A key that may draft can
  propose one, and a person saves it in Statcat ([Drafts](#drafts)).
- **Only from the shop's own network.** It answers only computers in the
  business's tailnet that have been allowed to use it. Claude or ChatGPT on
  the web or a phone cannot reach it, because they would connect from the
  internet and an install has no public address.
- **What it reads leaves the building.** The assistant sends what it reads to
  whoever runs its model (Anthropic for Claude, OpenAI for Codex, and so on)
  to answer the question, unless the model runs on the computer itself, such
  as a local model through Ollama.

## Keys

Each computer gets its own key, made on the **AI access** page (Admin menu,
owner only), so one computer can be cut off without the others.

| Choice | What it means                                                                                            |
| ------ | -------------------------------------------------------------------------------------------------------- |
| Name   | The computer, such as "Office laptop". Shown in the list and beside each call.                           |
| Shops  | The shops the key reads, or every shop. Nothing is chosen for you.                                       |
| Reads  | Books, stock and what is owed, ticked to begin with. Pay and bank balances only if the owner ticks them. |
| Drafts | Lets the assistant propose entries for a person to confirm. Never ticked to begin with.                  |
| Lasts  | 30, 90, 180 or 366 days. 90 unless you choose otherwise.                                                 |

A day's read gives the counter takings by line, with what is held for
others, such as tips, kept apart from revenue as on the day's page, and the
till check if the till was counted. A range's read adds the held takings and
the till checks over it.

Pay is read one shop at a time. Bank balances are the figures Statcat last
stored, never a fresh check, and accounts every shop shares are only read by a
key for every shop.

## Connecting an app

The key is shown **once**, with the settings for each kind of app beside it.
Copy it straight into that computer's settings. It is never shown again, and
it should never go in chat or email; a lost key is revoked and made again.

![A new key, shown once, with the settings for each kind of app](shots/ai-key.png 'A new key, with the settings for Claude Code open.')

| App                                  | How it connects                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Claude Code, with the plugin         | Download the Statcat plugin (`statcat-plugin.zip`), unzip it and install it with two commands.       |
| Claude Code                          | Settings to paste into `~/.claude.json`. The key stays in the environment as `STATCAT_AI_KEY`.       |
| Codex                                | Settings to paste into `~/.codex/config.toml`, reading the same `STATCAT_AI_KEY`.                    |
| Claude Desktop                       | Download the Statcat extension (`statcat.mcpb`) and open it; it asks for the address and the key.    |
| Any other MCP app                    | The address and the header to send the key in, for apps that connect over HTTP.                      |
| Apps that only start a local command | Download the bridge (`statcat-bridge.mjs`, needs Node 20 or later) and add it as a local MCP server. |

The extension and the bridge are the same small program. It runs on the
computer, passes each question on to Statcat with the key and keeps nothing;
what the key may read is still decided by Statcat.

To check it works, ask the assistant "Which shops can you see in Statcat?". It
should name the key's shops and nothing else.

## What the assistant is told

Statcat tells every assistant a few rules as soon as it connects, whichever
app it runs in: start with the overview of shops, currency and today's date;
amounts are in cents; every entry belongs to one shop, so never guess one or
add shops together without saying so; and a draft is not saved until a person
confirms it, so it must never say it recorded something.

For a fuller guide there is the **Statcat skill**: which questions each tool
answers ("How did last month go?", "Who owes us money?"), how to read profit
and loss, and how to propose an entry step by step. It is optional, and it
gives the assistant no more access than its key.

| App            | How to add the skill                                                                |
| -------------- | ----------------------------------------------------------------------------------- |
| Claude Code    | Install the Statcat plugin: it has the skill and the connection in one.             |
| Claude Desktop | Download `statcat-skill.zip` from the slip with a new key and upload it as a skill. |
| Codex          | Unzip `statcat-skill.zip` into `~/.agents/skills/` and restart Codex.               |

Both downloads are on the slip shown with a new key, beside the settings.

## Drafts

With **Drafts** ticked, an assistant can propose a new expense, a correction or
a void, such as "Draft the shelf brackets I bought today, 48.50 from
Harbourside Supplies". Nothing is saved. It answers with a link to the draft in
Statcat, where a person signed in to Statcat checks it:

- **A new expense** shows every figure, with **Record this expense** and
  **Discard the draft**.
- **A correction or a void** shows what would change and the assistant's
  reason. **Check and confirm** opens the usual correction screen, filled in;
  change anything that is wrong, then check and confirm it there.

![A drafted expense, waiting for a person to save it](shots/ai-draft.png 'A drafted expense, seen by the owner.')

The entry is saved as the person who confirms it, as if they had typed it, and
the draft keeps which key proposed it. A draft waits 48 hours, then expires; a
key can have at most 50 waiting. Pay is never drafted: record it on the Pay
page. If the assistant proposes something Statcat would refuse anyway, such as
a date too far ahead or an amount that is not a figure, it is told so there
and then, and no draft is made. A draft can be opened only by people who work
in its shop. Every draft, waiting or done, is listed on the AI access page.

## Revoking a key and seeing what was asked

**Revoke** beside a key, with a reason, when a computer is replaced, lost or
no longer used. It stops at its next question. Revoked and expired keys stay
in the list.

**Recent calls** lists what each assistant asked: when, which key, what it
asked for, the shop, how many rows went back and how it ended. Statcat never
keeps the figures it sent.
