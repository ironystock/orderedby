# OrderedBy

Declarative Discord server scaffolder, idempotent reconciler, and live management bot — built for **agent-led** and builder-centric workflows.

Define your entire Discord server in a single version-controlled `blueprint.json` (roles, hierarchy, categories, text/announcement/forum/voice channels, permission overwrites, server profile, AutoMod rules, custom emojis, interactive panels, and bot commands), validate it offline, preview diffs with `plan`, apply idempotently with `apply`, and run the matching management bot as a single lightweight worker.

> **Using a coding agent?** Point your agent at [`AGENTS.md`](./AGENTS.md), install the modular skills in [`skills/`](./skills/README.md) (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`), or connect via the built-in local stdio MCP server (`npx orderedby mcp`). See [`ROADMAP.md`](./ROADMAP.md) for version history and future plans.

---

## Architecture

- **`src/schema/`** — Zod schema, JSON Schema generator (`blueprint.schema.json`), and offline referential/asset validator.
- **`src/state/`** — Atomic per-guild state store (`state/<guildId>.json` or `ORDEREDBY_STATE_FILE`) mapping symbolic keys to live Discord snowflakes and SHA-256 panel hashes.
- **`src/panels/`** — Branded embed + interactive component renderer with template interpolation (`{{#channelKey}}`, `{{@roleKey}}`, `{{brand.*}}`, `{{server.name}}`).
- **`src/reconciler/`** — Idempotent Terraform-style `plan` / `apply` / `export` / `inspect` engine with graceful fallbacks when Community Mode or Boost Level 2 aren't enabled yet.
- **`src/bot/`** — Live Discord gateway bot handling rules acceptance, self-assignable role pickers, support thread modals, welcome & join/leave logs, moderation slash commands, feedback routing, and in-Discord `/server status|plan|sync`.
- **`src/cli/`** — Scaffolding (`init`) and preflight diagnostics (`doctor`) CLI modules.
- **`src/fleet/`** — Multi-guild workspace manifest (`orderedby.fleet.json`) runner for fleet-wide `validate`, `doctor`, and `plan`.
- **`src/mcp/`** — Zero-extra-dependency local stdio MCP server (`orderedby mcp`) exposing read-only and explicit mutating tools with secret redaction and `--read-only` mode.
- **`deploy/`** — Single-worker deploy templates for [Fly.io, Docker Compose, Railway, Render, and Linux `systemd`](./deploy/README.md).
- **`skills/`** — Portable [`SKILL.md`](./skills/README.md) agent skills (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`).
- **`configs/`** — Generic starter templates (`minimal`, `studio`, `oss`, `saas`, `creator`) + `fleet.example.json`:
  - [`configs/example/blueprint.json`](./configs/example/blueprint.json) — minimal starter.
  - [`configs/studio-example/blueprint.json`](./configs/studio-example/blueprint.json) — full-featured studio/product template (announcements, forums, gated playtesting, support threads, AutoMod).
  - [`configs/oss-example/blueprint.json`](./configs/oss-example/blueprint.json) — open-source project template (help & RFC forums, triage roles, maintainer office hours stage).
  - [`configs/saas-example/blueprint.json`](./configs/saas-example/blueprint.json) — SaaS product template (changelog, support desk, beta application intake form, office hours stage).
  - [`configs/creator-example/blueprint.json`](./configs/creator-example/blueprint.json) — creator/streamer community template (exclusive color roles, stream alerts, stage).

---

## Quickstart (Local / Agent-Led)

### 1. One-Time Discord App Setup
1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and copy its **Application ID** (`DISCORD_CLIENT_ID`). Leave **Interactions Endpoint URL** blank.
2. Under **Bot**:
   - Click **Reset Token** → `DISCORD_TOKEN`.
   - Set **Public Bot** to **OFF**.
   - Enable **Server Members Intent** *(required for welcome messages, auto-roles, and join/leave logs)*.
   - Leave **Message Content Intent** OFF unless you enable `bot.logging.messageDelete` or `messageEdit`.
3. Under **OAuth2 → URL Generator**: select `bot` + `applications.commands` scopes and **Administrator** permission, then invite the bot to your target server.
4. In Discord **Server Settings → Roles**: drag the bot's role **above** any roles it will create, reorder, or assign.
5. *(Recommended)* Enable **Community** in **Server Settings → Enable Community** so Announcement and Forum channels create natively.
6. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID`.

### 2. Scaffold, Validate, Diagnose, Plan, Apply, and Run
```bash
# 0. Scaffold a project-local discord/ folder (or run via npx orderedby init)
npm run init -- ./discord --template studio --target fly --name "My Project"

# 1. Validate a blueprint offline (no Discord token required; supports --json)
npm run validate -- configs/studio-example/blueprint.json

# 2. Preflight diagnostics (checks token, Server Members Intent, role hierarchy, Community, Boost, state)
npm run doctor -- configs/studio-example/blueprint.json

# 3. Preview what will be created or updated on the live server (supports --json, --all)
npm run plan -- configs/studio-example/blueprint.json

# 4. Reconcile the server idempotently (non-destructive by default; opt-in --prune)
npm run apply -- configs/studio-example/blueprint.json

# 5. Register guild slash commands
npm run register-commands -- configs/studio-example/blueprint.json

# 6. Start the live management bot
npm run bot -- configs/studio-example/blueprint.json
```

### Other CLI Commands
```bash
# Scaffold for another deployment target (fly | compose | railway | render | systemd | none)
# and template preset (minimal | studio | oss | saas | creator)
npm run init -- ./discord --target compose --template saas --name "My Product"

# Run offline preflight checks in CI (blueprint + env + state readability)
npm run doctor -- configs/example/blueprint.json --offline --json

# Check for live drift with Terraform-style exit codes (0 = clean, 2 = drift, 1 = error)
npm run plan -- configs/studio-example/blueprint.json --exit-code

# Post a branded release announcement from CI/CD
npm run announce -- configs/studio-example/blueprint.json --title "v1.0 Released" --message "Download now!" --url https://example.com --publish

# Inspect live Discord server roles, channels, AutoMod, emojis, and tracked panels
npm run inspect -- --json

# Export an existing Discord server into a schema-valid blueprint JSON (+ adoption state)
npm run export -- --out configs/snapshot.json --write-state

# Validate, doctor, or plan across multiple servers from an orderedby.fleet.json manifest
npm run fleet -- validate configs/fleet.example.json
npm run fleet -- doctor configs/fleet.example.json --offline
npm run fleet -- plan orderedby.fleet.json --only studio-main --exit-code

# Run one lightweight multi-guild bot process across a fleet manifest
npm run bot -- --fleet orderedby.fleet.json --sync-commands

# Use S3 / Cloudflare R2 / Fly Tigris as a shared state backend (native SigV4, zero extra deps)
ORDEREDBY_STATE_URI=s3://my-bucket/orderedby/state.json npm run apply -- configs/studio-example/blueprint.json

# Start the local stdio MCP server (pass --read-only to disable mutating tools)
npm run mcp -- --blueprint configs/studio-example/blueprint.json

# Preview or apply deletion of tracked resources removed from blueprint
npm run plan -- configs/my-server/blueprint.json --prune
npm run apply -- configs/my-server/blueprint.json --prune

# Regenerate blueprint.schema.json after schema changes
npm run schema
```

---

## Live Bot Features

| Feature | How it works |
|---|---|
| **Rules Gate** | Clicking the button on a `rules_accept` panel grants every role with `assignOnRulesAccept: true`. |
| **Role Picker** | `role_buttons` or `role_select` components toggle any `selfAssignable: true` role. |
| **Support Threads** | Clicking a `support_ticket` button opens a modal, spins up a private thread (with public-thread fallback) pinging staff, logs to `modLogChannelKey`, and attaches a **Close Support Thread** button. |
| **`/<catalog>`** | Configurable project showcase driven by `brand.projects` and `bot.catalogCommand`. |
| **`/links`** | Lists `brand.links` and `brand.contactEmail`. |
| **`/feedback`** | Routes structured bug/idea posts into the project's Forum (or text) channel with matching tags. |
| **`/announce`** | Staff-only branded announcement embed with optional role ping and CTA link button. |
| **`/mod`** | `timeout`, `kick`, `ban`, `purge`, `slowmode` — logged automatically to `modLogChannelKey`. |
| **`/server`** | Admin-only `status`, `plan`, and `sync` inside Discord. |

---

## Local MCP Server (`orderedby mcp`)

OrderedBy includes a local stdio MCP server so non-shell clients (Claude Desktop, Cursor, T3 Code, etc.) and secret-isolated agent setups can validate, inspect, plan, and reconcile Discord servers without reading `.env` directly:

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

---

## Deploying Per-Project Bots (Multi-Target + GHCR)

Recommended pattern when managing one or more Discord servers across your projects: keep a tiny self-contained `discord/` folder inside each project repo without forking OrderedBy. Generate it for **Fly.io**, **Docker Compose**, **Railway**, **Render**, or bare Linux **`systemd`** via `orderedby init --target <target>` (see [`deploy/README.md`](./deploy/README.md)):

```text
my-project/discord/
  blueprint.json
  assets/
  fly.toml        # adapted from fly.example.toml
  Dockerfile
```

```dockerfile
FROM ghcr.io/ironystock/orderedby:latest
COPY blueprint.json /config/blueprint.json
COPY assets /config/assets
```

Deploy as a **single** always-on worker (`--ha=false` prevents duplicate gateway listeners) with a 1 GB volume for `/data/state.json`:

```bash
flyctl apps create my-orderedby-bot
flyctl volumes create orderedby_state --region sjc --size 1 --app my-orderedby-bot --yes
flyctl secrets set DISCORD_TOKEN=... DISCORD_CLIENT_ID=... DISCORD_GUILD_ID=... --app my-orderedby-bot
flyctl deploy --app my-orderedby-bot --ha=false
```

See [`AGENTS.md`](./AGENTS.md) for seeding `/data/state.json` from local state after initial `apply`.

---

## Development

```bash
npm run typecheck
npm test
npm run build
npm run schema
```

## License

[MIT](./LICENSE)
