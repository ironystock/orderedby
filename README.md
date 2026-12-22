# GuildForge

Declarative Discord server scaffolder, reconciler, and management bot.

> **Project status & live-testing handoff:** See [`STATUS.md`](./STATUS.md).

Built first for **Rectangl Games** (`configs/rectangl-games/blueprint.json`), with a strict separation between the generic engine (`src/`) and per-server blueprints (`configs/`) so it can be spun out cleanly as a standalone generic project.

## Architecture

- **`src/schema/`** — Zod schema + offline referential/asset validator for `blueprint.json`.
- **`src/state/`** — Atomic per-guild state persistence (`state/<guildId>.json`) mapping symbolic blueprint keys (`founder`, `indelible-chat`, `rules-card`, ...) to live Discord snowflake IDs and panel content hashes.
- **`src/panels/`** — Branded embed + interactive component renderer with template interpolation (`{{#channelKey}}`, `{{@roleKey}}`, `{{brand.*}}`).
- **`src/reconciler/`** — Idempotent Terraform-style `plan` / `apply` / `export` engine for roles, role hierarchy, categories, text/announcement/forum/voice channels, permission overwrites, server profile, AutoMod rules, custom emojis, and managed messages.
- **`src/bot/`** — Live Discord gateway bot handling role pickers, rules acceptance, support thread modals, welcome/join-leave logs, moderation slash commands, feedback routing, and in-Discord `/server plan` & `/server sync`.
- **`configs/rectangl-games/`** — Self-contained Rectangl Games blueprint and brand PNG assets.
- **`configs/example/`** — Minimal generic starter template for spinning out new servers.

## Discord Setup (One-Time)

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an application (e.g. **Rectangl Bot**).
2. Under **Bot**:
   - Click **Reset Token** to get `DISCORD_TOKEN`.
   - Enable **Server Members Intent** (required for welcome messages, auto-roles, and join/leave logs).
   - Optionally enable **Message Content Intent** only if you turn on `bot.logging.messageDelete`.
3. Under **OAuth2 → URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Permissions: **Administrator** (simplest for full server scaffolding, AutoMod, and role management).
   - Open the generated URL to invite the bot to your target server.
4. **Important:** In your Discord server's **Server Settings → Roles**, drag the bot's own role near the top of the list (above any roles you want it to create/reorder/assign).
5. **Recommended:** Enable **Community** in **Server Settings → Enable Community** before running `apply` so Discord allows **Announcement** (`#announcements`, `#devlogs`) and **Forum** (`#indelible-feedback`, `#mazecore-feedback`, `#playtest-bugs`) channels. If Community is not enabled yet, GuildForge automatically falls back to standard text channels with a clear warning.
6. Copy `.env.example` to `.env` and fill in:
   - `DISCORD_TOKEN`
   - `DISCORD_CLIENT_ID` (Application ID from **General Information**)
   - `DISCORD_GUILD_ID` (Right-click your server icon with Developer Mode enabled → **Copy Server ID**)

## Quickstart

```bash
# 1. Validate the blueprint offline (no Discord credentials required)
npm run validate

# 2. Preview what will be created/updated on your live server
npm run plan

# 3. Scaffold & configure the server idempotently
npm run apply

# 4. Register guild slash commands
npm run register-commands

# 5. Start the live management bot
npm run bot
```

### Useful CLI options

```bash
# Use a different blueprint (e.g. the generic starter)
npm run validate -- configs/example/blueprint.json

# Show unchanged resources in plan output
npm run plan -- --all

# Preview or apply deletion of tracked resources removed from blueprint
npm run plan -- --prune
npm run apply -- --prune

# Export an existing Discord server into a blueprint JSON file
npm run export -- --out configs/snapshot.json

# Start bot and auto-sync slash commands on boot
npm run bot -- --sync-commands
```

## Live Bot Features

| Feature | How it works |
|---|---|
| **Rules Gate** | Clicking the button on `#rules` grants any role with `assignOnRulesAccept: true` (`Player`), unlocking chat. |
| **Role Picker** | Buttons or select menus on `#roles` toggle any `selfAssignable: true` role (`Indelible`, `Mazecore`, `Playtester`, `Announcements`, `Devlogs`). |
| **Support Threads** | Clicking **Open Support Thread** in `#help-and-support` opens a modal, spins up a private thread (with public-thread fallback) pinging staff, and includes a **Close Support Thread** button. |
| **`/games` (configurable)** | Driven by `brand.projects` and `bot.catalogCommand.name` — zero hardcoded studio text in `src/`. |
| **`/links`** | Lists `brand.links` and `brand.contactEmail`. |
| **`/feedback`** | Routes structured bug/idea posts straight into the project's Forum channel with matching tags. |
| **`/announce`** | Staff-only branded announcement publisher with optional role ping and CTA link button. |
| **`/mod`** | `timeout`, `kick`, `ban`, `purge`, `slowmode` — all automatically logged to `#mod-log`. |
| **`/server`** | Admin-only `status`, `plan`, and `sync` right inside Discord. |

## Deploying the Bot (Fly.io)

Because the bot maintains a persistent Discord Gateway WebSocket, deploy it as a **single** always-on worker machine (`--ha=false` prevents duplicate gateway listeners) with a small persistent volume for `state.json`:

```bash
# 1. Create app + volume
flyctl apps create <app-name>
flyctl volumes create guildforge_state --region sjc --size 1 --app <app-name>

# 2. Set Discord secrets
flyctl secrets set DISCORD_TOKEN=... DISCORD_CLIENT_ID=... DISCORD_GUILD_ID=... --app <app-name>

# 3. Deploy a single worker instance
flyctl deploy --ha=false
```

See [Dockerfile](./Dockerfile) and [fly.toml](./fly.toml) for the production worker configuration (`GUILD_STATE_FILE=/data/state.json`).

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Public Spin-Out Prep

The generic engine (`src/`) has zero coupling to any studio or server:
- Before making this repo public, relocate `configs/rectangl-games/` and the Rectangl-specific `fly.toml` into a separate private config/deploy repo (keeping `configs/example/` and a generic `fly.example.toml`).
- `bin.guildforge` is already configured in `package.json` for publishing as a standalone CLI/bot package.
