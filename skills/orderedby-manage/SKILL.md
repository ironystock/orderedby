---
name: orderedby-manage
description: Perform day-2 Discord server maintenance with OrderedBy — update roles, channels, permissions, managed panels, and AutoMod rules, safely prune removed resources, export live server snapshots, and debug drift or bot interactions.
---

# OrderedBy Manage — Day-2 Discord Operations

Use this skill when making ongoing changes to an existing OrderedBy-managed Discord server, auditing drift, exporting a live server snapshot, or troubleshooting bot/reconciler issues.

## 1. Standard Change Loop

Always follow **edit -> validate -> doctor (if needed) -> plan -> apply -> verify**:

```bash
# 1. Validate offline first
npx orderedby validate ./discord/blueprint.json --json

# 2. Preview exact diff against the live server
npx orderedby plan ./discord/blueprint.json --json

# 3. Apply changes
npx orderedby apply ./discord/blueprint.json

# 4. Confirm idempotency (+0 create, ~0 update, -0 delete)
npx orderedby plan ./discord/blueprint.json
```

If you changed slash-command metadata (`bot.catalogCommand`, `brand.projects`, or `bot.feedback.enabled`), re-register guild commands:

```bash
npx orderedby register-commands ./discord/blueprint.json
```

## 2. Common Day-2 Edits

- **Managed panels (rules, role picker, support button)**: Edit copy, embeds, or buttons in `panels[]`. OrderedBy hashes rendered payloads and edits existing messages **in-place** without reposting duplicates, provided the state file tracks the panel's `messageId`.
- **Roles & hierarchy**: Roles are ordered top-to-bottom as listed in `roles[]`. If reordering fails or skips a role, run `npx orderedby doctor ./discord/blueprint.json` to confirm the bot's managed role is above all blueprint roles.
- **Channel permissions**: Channels inherit their parent category's `permissions` unless they define their own `permissions` array or set `"syncWithCategory": false`.
- **AutoMod rules**: Keyword lists, presets, exempt roles/channels, and alert actions diff and update in-place.
- **Selective apply flags**: Use `--no-panels`, `--no-profile`, `--no-automod`, or `--no-emojis` when making a targeted reconciliation.

## 3. Deleting Removed Resources (`--prune`)

Deletion is **opt-in** and **only** removes resources previously tracked in the state file (untracked manual channels/roles are never touched):

```bash
# Always preview deletions first
npx orderedby plan ./discord/blueprint.json --prune

# Confirm the `-` delete list with the user before applying
npx orderedby apply ./discord/blueprint.json --prune
```

## 4. Exporting a Live Server Snapshot

To capture manual Discord changes or onboard an existing server into a schema-valid blueprint:

```bash
npx orderedby export --out ./discord/snapshot.json
npx orderedby validate ./discord/snapshot.json --json
```

Review and merge desired changes from `snapshot.json` back into `blueprint.json`.

## 5. Inspecting Live State & Multi-Guild Fleets

To inspect live roles, hierarchy, channels, AutoMod rules, emojis, and tracked panel status without mutating anything:

```bash
npx orderedby inspect --json
```

When managing multiple project servers from a workspace manifest (`orderedby.fleet.json`):

```bash
npx orderedby fleet validate orderedby.fleet.json --json
npx orderedby fleet doctor orderedby.fleet.json --json
npx orderedby fleet plan orderedby.fleet.json --json
```

## 6. Debugging Drift & Bot Interactions

Run diagnostics first:

```bash
npx orderedby doctor ./discord/blueprint.json --json
```

Common failure modes:
- **Duplicate panel messages**: The remote worker or local CLI ran without the shared `state/<guildId>.json`. Sync the state file before running `apply` or `/server sync`.
- **Double replies or "Interaction failed"**: More than 1 bot replica is connected to the Discord Gateway. Scale strictly to 1 worker instance.
- **Announcement/Forum created as text channels**: Community Mode is not enabled in Discord Server Settings. Enable Community and re-run `plan` / `apply`.
- **Banner skipped / public support threads instead of private**: Server is below Boost Level 2 (`BANNER` feature). Expected graceful fallback.
- **Slash command not appearing**: Run `npx orderedby register-commands ./discord/blueprint.json` and ensure `DISCORD_CLIENT_ID` matches the bot application.

## 7. Guardrails

- **Never commit or echo** `.env` or `state/*.json`.
- **Always run `plan` before `apply`**, especially before any `--prune` run or server profile/permission change.
- If a production worker is deployed (Fly.io, Compose, Railway, Render, `systemd`), remember to sync any updated `blueprint.json` (redeploy image) and `state.json` (if applied locally) so `/server plan` and `/server sync` stay consistent.
