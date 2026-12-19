# Statcat for AI assistants

Statcat's plugin for Claude Code, and the skill inside it. Download both from
the **AI access** page of your own Statcat install (Admin menu, owner only),
which packs them for that install's version:

- `statcat-plugin.zip`: this folder. It connects Claude Code to the install's
  AI access service and adds the skill. Unzip it somewhere it can stay, then:

  ```sh
  claude plugin marketplace add ./statcat
  claude plugin install statcat@statcat
  ```

  Claude Code asks for the address and the key shown on the AI access page.
  The key is kept in Claude Code's credential store. Remove any `statcat`
  server added by hand to `~/.claude.json`, so there is only one.

- `statcat-skill.zip`: the skill alone (`skills/statcat/SKILL.md`), for
  Claude Desktop (upload it under Skills in Settings) and Codex (unzip it into
  `~/.agents/skills/`).

The service sends the core rules to every assistant that connects, so the
skill is optional; it adds the longer workflows. Nothing here holds a key or
an address.
