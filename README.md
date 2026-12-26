# [![OrderedBy — Discord as code. Run by your agent.](.github/brand/repo-header-2560x680.png)](https://orderedby.dev/)

[![CI](https://github.com/ironystock/orderedby/actions/workflows/ci.yml/badge.svg)](https://github.com/ironystock/orderedby/actions/workflows/ci.yml)
[![Container](https://github.com/ironystock/orderedby/actions/workflows/docker.yml/badge.svg)](https://github.com/ironystock/orderedby/pkgs/container/orderedby)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![M8ven Score](https://m8ven.ai/badge/mcp/ironystock-orderedby-dxp4aa?v=58f31856fde6b49ea7a62e2b311c3c8e)](https://m8ven.ai/mcp/ironystock-orderedby-dxp4aa?s=readme)

Keep roles, channels, and permissions in one file. Review the diff before your agent applies it to Discord.

[Quickstart](https://orderedby.dev/docs/) · [Agent skills and MCP](https://orderedby.dev/docs/agents/) · [CLI reference](https://orderedby.dev/docs/cli/) · [Brand kit](https://orderedby.dev/brand/)

Define your entire Discord server in a version-controlled `blueprint.json` (roles & Boost role icons, hierarchy, categories, text/announcement/forum/voice/stage channels, permission overwrites, server profile, Community Welcome Screen & Onboarding, AutoMod rules, custom emojis & stickers, interactive panels, and bot commands — with `extends` inheritance), validate it offline, preview diffs with `plan`, apply idempotently with `apply`, and run the matching management bot as a single lightweight worker.

> **Using a coding agent?** Point your agent at [`AGENTS.md`](./AGENTS.md), install the modular skills in [`skills/`](./skills/README.md) (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`), or connect via the built-in local stdio MCP server (`npx orderedby mcp`). See [`CHANGELOG.md`](./CHANGELOG.md) and [`ROADMAP.md`](./ROADMAP.md) for release history.

---

## Architecture

- **`src/schema/`** — Zod v4 schema, native JSON Schema generator (`blueprint.schema.json`), `extends` blueprint composition with asset rebasing, and offline referential/asset validator.
- **`src/state/`** — Atomic per-guild state store (`state/<guildId>.json` or `ORDEREDBY_STATE_FILE`) plus native SigV4 S3-compatible remote state backend (`ORDEREDBY_STATE_URI=s3://...` for AWS S3, Cloudflare R2, Fly Tigris) with ETag optimistic concurrency and SHA-256 asset/panel hashing.
- **`src/panels/`** — Branded embed + interactive component renderer with template interpolation (`{{#channelKey}}`, `{{@roleKey}}`, `{{brand.*}}`, `{{server.name}}`).
- **`src/reconciler/`** — Idempotent Terraform-style `plan` / `apply` / `export` / `inspect` engine with category/channel ordering, panel self-healing, full opt-in `--prune`, and graceful fallbacks when Community Mode or Boost Level 2 aren't enabled yet.
- **`src/bot/`** — Live Discord gateway bot (single-guild or multi-guild `--fleet`) handling rules gates, self-assignable & exclusive role pickers, support thread modals with transcript logs, application intake forms with Approve/Deny review, welcome & join/leave/edit/delete logs, moderation slash commands, feedback routing, and in-Discord `/server status|doctor|inspect|plan|sync`.
- **`src/cli/`** — Scaffolding (`init`), preflight diagnostics (`doctor`), and CI release announcements (`announce`).
- **`src/fleet/`** — Multi-guild workspace manifest (`orderedby.fleet.json`) runner for fleet-wide `validate`, `doctor`, `plan`, and single-process `bot --fleet`.
- **`src/mcp/`** — Zero-extra-dependency local stdio MCP server (`orderedby mcp`) exposing 7 read-only and 2 explicit mutating tools with secret redaction and `--read-only` mode.
- **`deploy/`** — Single-worker deploy templates for [Fly.io, Docker Compose, Railway, Render, Linux `systemd`, and GitHub Actions GitOps](./deploy/README.md).
- **`skills/`** — Portable [`SKILL.md`](./skills/README.md) agent skills (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`).
- **`configs/`** — Curated starter templates (`minimal`, `studio`, `oss`, `saas`, `creator`) + [`fleet.example.json`](./configs/fleet.example.json):
  - [`configs/example/blueprint.json`](./configs/example/blueprint.json) — minimal starter.
  - [`configs/studio-example/blueprint.json`](./configs/studio-example/blueprint.json) — full-featured studio/product template (announcements, forums, gated playtesting, support threads, AutoMod).
  - [`configs/oss-example/blueprint.json`](./configs/oss-example/blueprint.json) — open-source project template (help & RFC forums, triage roles, maintainer office hours stage).
  - [`configs/saas-example/blueprint.json`](./configs/saas-example/blueprint.json) — SaaS product template (changelog, support desk, beta application intake form, office hours stage).
  - [`configs/creator-example/blueprint.json`](./configs/creator-example/blueprint.json) — creator/streamer community template (exclusive color roles, stream alerts, stage).

---

## Quickstart

### 1. One-Time Discord App Setup
1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and copy its **Application ID** (`DISCORD_CLIENT_ID`). Leave **Interactions Endpoint URL** blank.
2. Under **Bot**:
   - Click **Reset Token** → `DISCORD_TOKEN`.
   - Set **Public Bot** to **OFF**.
   - Enable **Server Members Intent** *(required for welcome messages, auto-roles, and join/leave logs)*.
   - Leave **Message Content Intent** OFF unless you enable `bot.logging.messageDelete` or `messageEdit`.
3. Under **OAuth2 → URL Generator**: select `bot` + `applications.commands` scopes and **Administrator** permission, then invite the bot to your target server.
4. In Discord **Server Settings → Roles**: drag the bot's role **above** any roles it will create, reorder, or assign.
5. *(Recommended)* Enable **Community** in **Server Settings → Enable Community** so Announcement, Forum, Stage, Welcome Screen, and Onboarding features create natively.
6. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID`.

### 2. Scaffold, Validate, Diagnose, Plan, Apply, and Run

Using the CLI directly in any project repo via `npx orderedby` *(inside a local clone of this repo, substitute `npm run <cmd> --`)*:

```bash
# 0. Scaffold a project-local discord/ folder
#    Templates: minimal | studio | oss | saas | creator
#    Targets:   fly | compose | railway | render | systemd | none
npx orderedby init ./discord --template studio --target fly --name "My Project"

# 1. Validate a blueprint offline (no Discord token required; supports --json)
npx orderedby validate ./discord/blueprint.json

# 2. Preflight diagnostics (token, Server Members Intent, hierarchy, Community, Boost, state)
npx orderedby doctor ./discord/blueprint.json

# 3. Preview what will be created or updated on the live server (supports --json, --all, --exit-code)
npx orderedby plan ./discord/blueprint.json

# 4. Reconcile the server idempotently (non-destructive by default; opt-in --prune)
npx orderedby apply ./discord/blueprint.json

# 5. Register guild slash commands
npx orderedby register-commands ./discord/blueprint.json

# 6. Start the live management bot
npx orderedby bot ./discord/blueprint.json
```

### Day-2, GitOps & Fleet Commands

```bash
# Run offline preflight checks in CI (blueprint + env + state readability)
npx orderedby doctor ./discord/blueprint.json --offline --json

# Check for live drift with Terraform-style exit codes (0 = clean, 2 = drift, 1 = error)
npx orderedby plan ./discord/blueprint.json --exit-code

# Post a branded release announcement from CI/CD (e.g. GitHub Releases)
npx orderedby announce ./discord/blueprint.json \
  --title "v1.0 Released" --message "Download now!" --url https://example.com --publish

# Inspect live Discord server roles, hierarchy, channels, AutoMod, emojis, and tracked panels
npx orderedby inspect --json

# Export an existing Discord server into a schema-valid blueprint JSON (+ adoption state)
npx orderedby export --out ./discord/blueprint.json --write-state

# Preview or apply deletion of tracked resources removed from blueprint
npx orderedby plan ./discord/blueprint.json --prune
npx orderedby apply ./discord/blueprint.json --prune

# Validate, doctor, or plan across multiple servers from an orderedby.fleet.json manifest
npx orderedby fleet validate orderedby.fleet.json
npx orderedby fleet doctor orderedby.fleet.json --offline
npx orderedby fleet plan orderedby.fleet.json --only studio-main --exit-code

# Run one lightweight multi-guild bot process across a fleet manifest
npx orderedby bot --fleet orderedby.fleet.json --sync-commands

# Use S3 / Cloudflare R2 / Fly Tigris as a shared state backend (native SigV4, zero extra deps)
ORDEREDBY_STATE_URI=s3://my-bucket/orderedby/state.json \
  npx orderedby apply ./discord/blueprint.json
```

---

## Live Bot Features

| Feature | How it works |
|---|---|
| **Rules Gate** | Clicking a `rules_accept` panel button grants every role with `assignOnRulesAccept: true`. |
| **Role Pickers** | `role_buttons` or `role_select` components toggle any `selfAssignable: true` role; set `"exclusive": true` for mutually exclusive groups (e.g. colors, regions). |
| **Support Threads** | Clicking a `support_ticket` button opens a modal, creates a private thread (with public-thread fallback) pinging staff, attaches a **Close Support Thread** button, and posts a `.txt` transcript to `modLogChannelKey` on close. |
| **Application Forms** | Clicking an `application_form` button opens a custom modal, posts the submission to `reviewChannelKey` with staff-only **Approve / Deny** buttons that automatically grant `grantRoleKey`, DM the applicant, and log to `modLogChannelKey`. |
| **`/<catalog>`** | Configurable project showcase driven by `brand.projects` and `bot.catalogCommand`. |
| **`/links`** | Lists `brand.links` and `brand.contactEmail`. |
| **`/feedback`** | Routes structured bug/idea posts into the project's Forum (or text) channel with matching tags. |
| **`/announce`** | Staff-only branded announcement embed with optional role ping and CTA link button. |
| **`/mod`** | `timeout`, `kick`, `ban`, `purge`, `slowmode` — logged automatically to `modLogChannelKey`. |
| **`/server`** | Admin-only `status`, `doctor`, `inspect`, `plan`, and `sync` inside Discord (attaches `.txt` files for large diffs). |
| **Audit Logging** | Optional join/leave, moderation actions, message delete, and message edit logs routed to `modLogChannelKey`. |

---

## Blueprint Composition (`extends`)

Share a studio-wide base blueprint (brand palette, staff roles, AutoMod rules, mod-log) across multiple servers without copy-pasting:

```json
{
  "extends": "../../shared/base.blueprint.json",
  "schemaVersion": "1",
  "id": "game-alpha",
  "brand": { "name": "Game Alpha" },
  "server": { "name": "Game Alpha Official" },
  "roles": [
    { "key": "playtester", "name": "Playtester", "color": "#FEE75C", "selfAssignable": true }
  ]
}
```

Keyed arrays (`roles`, `categories`, `channels`, `panels`, `autoMod`, `emojis`, `stickers`, `brand.projects`) merge cleanly by `key`, parent asset paths are automatically rebased, and circular `extends` chains fail validation cleanly.

---

## Local MCP Server (`orderedby mcp`)

OrderedBy ships a zero-extra-dependency stdio JSON-RPC 2.0 MCP server so non-shell clients (Claude Desktop, Cursor, T3 Code, etc.) and secret-isolated agent setups can validate, inspect, plan, and reconcile Discord servers without reading `.env` directly:

```json
{
  "mcpServers": {
    "orderedby": {
      "command": "npx",
      "args": ["-y", "orderedby", "mcp", "--blueprint", "./discord/blueprint.json"],
      "env": {
        "DISCORD_TOKEN": "<bot-token>",
        "DISCORD_CLIENT_ID": "<client-id>",
        "DISCORD_GUILD_ID": "<guild-id>"
      }
    }
  }
}
```

- **Read-only tools**: `blueprint_validate`, `guild_doctor`, `guild_plan`, `guild_inspect`, `guild_export`, `fleet_validate`, `fleet_plan`
- **Explicit mutating tools**: `guild_apply`, `commands_register` *(omitted and blocked when started with `--read-only`)*
- Automatically redacts `DISCORD_TOKEN` from all outputs and error messages.

---

## Deploying Per-Project Bots (Multi-Target + GitOps + GHCR)

Keep a tiny self-contained `discord/` folder inside each project repo without forking OrderedBy. Generate it for **Fly.io**, **Docker Compose**, **Railway**, **Render**, or bare Linux **`systemd`** via `orderedby init --target <target>` — and optionally add GitHub Actions PR plan & daily drift-check workflows from [`deploy/github/`](./deploy/github) (see [`deploy/README.md`](./deploy/README.md)):

```text
my-project/discord/
  blueprint.json
  assets/
  fly.toml        # or docker-compose.yml / railway.toml / render.yaml / orderedby.service
  Dockerfile
```

```dockerfile
FROM ghcr.io/ironystock/orderedby:latest
COPY blueprint.json /config/blueprint.json
COPY assets /config/assets
```

Deploy as a **single** always-on worker (`--ha=false` prevents duplicate gateway listeners) with a 1 GB volume for `/data/state.json` (or `ORDEREDBY_STATE_URI=s3://...` for shared remote state):

```bash
flyctl apps create my-orderedby-bot
flyctl volumes create orderedby_state --region sjc --size 1 --app my-orderedby-bot --yes
flyctl secrets set DISCORD_TOKEN=... DISCORD_CLIENT_ID=... DISCORD_GUILD_ID=... --app my-orderedby-bot
flyctl deploy ./discord --app my-orderedby-bot --ha=false
```

See [`AGENTS.md`](./AGENTS.md) and [`skills/orderedby-deploy/SKILL.md`](./skills/orderedby-deploy/SKILL.md) for seeding `/data/state.json` from local state after initial `apply`.

---

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run schema    # regenerate blueprint.schema.json after editing src/schema/blueprint.ts
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`SECURITY.md`](./SECURITY.md) for contribution guidelines and security reporting.

## License

[MIT](./LICENSE)
