# OrderedBy — Agent Playbook

OrderedBy is a declarative Discord server scaffolder, reconciler, and management bot designed for **agent-led setup and ongoing maintenance**.

If you are a coding agent asked to set up, customize, reconcile, or deploy a Discord server with OrderedBy, follow this playbook.

---

## 1. Key Concepts & Files

- **Blueprint (`blueprint.json`)**: Declarative JSON spec for roles (including Boost Level 2 icons/emojis), categories, channels (text, announcement, forum, voice, stage), permission overwrites, server profile, Community Welcome Screen & Onboarding, AutoMod rules, custom emojis & stickers, interactive panels (rules, role pickers, exclusive groups, support threads, application forms), and bot behavior — with optional `extends` inheritance from a shared base blueprint.
- **JSON Schema (`blueprint.schema.json`)**: Auto-generated from `src/schema/blueprint.ts` (`npm run schema`). Reference `"$schema": "<relative-path>/blueprint.schema.json"` and inspect it for exact field names, enums, and Discord length limits.
- **Starter templates (`minimal`, `studio`, `oss`, `saas`, `creator`)**:
  - `configs/example/blueprint.json` — minimal starter (4 roles, 3 categories, rules + role panels).
  - `configs/studio-example/blueprint.json` — full-featured studio template (announcements, forums, gated playtesting, support threads, AutoMod, `/games`).
  - `configs/oss-example/blueprint.json` — open-source project template (help & RFC forums, triage roles, maintainer office hours stage).
  - `configs/saas-example/blueprint.json` — SaaS product template (changelog, support desk, beta application intake form, office hours stage).
  - `configs/creator-example/blueprint.json` — creator community template (exclusive color roles, stream alerts, stage).
- **Modular Skills (`skills/`)**: Portable `SKILL.md` skills (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`) for Claude Code, Codex, Antigravity, Cursor, and other agent harnesses.
- **Deploy & GitOps templates (`deploy/`)**: Single-worker configs for Fly.io, Docker Compose, Railway, Render, Linux `systemd`, plus GitHub Actions PR plan & drift-check workflows (`deploy/github/`).
- **Local MCP server (`orderedby mcp`)**: Stdio JSON-RPC 2.0 MCP server exposing `blueprint_validate`, `guild_doctor`, `guild_plan`, `guild_inspect`, `guild_export`, `fleet_validate`, `fleet_plan`, plus explicit mutating tools `guild_apply` and `commands_register` (supports `--read-only`).
- **Multi-guild fleet manifest (`orderedby.fleet.json` / `configs/fleet.example.json`)**: Run `fleet validate|doctor|plan` or single-process `bot --fleet` across multiple project `discord/` folders from one command.
- **State storage (`state/<guildId>.json`, `ORDEREDBY_STATE_FILE`, or `ORDEREDBY_STATE_URI`)**: Atomic local JSON or S3/R2/Tigris remote state (`s3://bucket/key` with ETag locking) mapping symbolic keys to live Discord snowflakes and SHA-256 panel/asset hashes. Never commit `state/*.json` or `.env`.

---

## 2. Standard Agent Workflow

### Step A — Scaffold, Draft & Validate Offline (No Discord Token Needed)
1. Scaffold a self-contained `discord/` folder in the user's project repo (or copy a starter template):
   ```bash
   npx orderedby init ./discord --template studio --target fly --name "<Project Name>"
   ```
   *(Supported templates: `minimal`, `studio`, `oss`, `saas`, `creator`. Supported targets: `fly`, `compose`, `railway`, `render`, `systemd`, `none`. Inside a local clone of OrderedBy, use `npm run init -- ...`.)*
2. Adapt `brand`, `server`, `roles`, `categories`, `panels`, `autoMod`, `emojis`, `stickers`, and `bot` to the user's project/community (or use `extends` to inherit from a shared base blueprint).
   - Use template tokens in copy: `{{#channelKey}}`, `{{@roleKey}}`, `{{brand.name}}`, `{{brand.tagline}}`, `{{brand.website}}`, `{{brand.contactEmail}}`, `{{server.name}}`.
   - Asset paths (`server.iconPath`, `server.bannerPath`, `roles[].iconPath`, `emojis[].imagePath`, `stickers[].imagePath`) resolve relative to the directory containing `blueprint.json`.
3. Validate offline (use `--json` for structured output):
   ```bash
   npm run validate -- <path/to/blueprint.json> --json
   ```
   Fix all errors and warnings before touching Discord.

### Step B — Minimal Human Handoff (Discord Developer Portal)
Never ask the user to paste bot tokens in chat. Create `.env` from `.env.example` (gitignored) so the user can populate `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID`, and give them this exact 5-step checklist:
1. Create an application at `https://discord.com/developers/applications` → copy **Application ID** (`DISCORD_CLIENT_ID`). Leave **Interactions Endpoint URL** blank.
2. Under **Bot**:
   - Reset/copy token (`DISCORD_TOKEN`).
   - Turn **Public Bot** OFF.
   - Turn **Server Members Intent** ON *(required — bot login fails without it)*.
   - Keep **Presence Intent** OFF. Keep **Message Content Intent** OFF unless `bot.logging.messageDelete` or `messageEdit` is `true`.
3. Under **OAuth2 → URL Generator**: select `bot` + `applications.commands` scopes and `Administrator` permission, then invite the bot to the target server.
4. In Discord **Server Settings → Roles**: drag the bot's managed role **above** every role it will manage/reorder/assign.
5. *(Recommended)* Enable **Community** in **Server Settings → Enable Community** so Announcement and Forum channels create natively (otherwise OrderedBy falls back to standard text channels with warnings). Copy the Server ID (`DISCORD_GUILD_ID`).

### Step C — Diagnose, Plan, Review, Apply, Verify Idempotency
Always run preflight checks and preview before applying:
```bash
# 0. Preflight check (token, Server Members Intent, bot permissions, role hierarchy, Community, Boost, state)
npm run doctor -- <path/to/blueprint.json> --json

# 0b. Optional live inspection of current roles, channels, AutoMod, emojis & tracked panels
npm run inspect -- --json

# 1. Dry-run diff (supports --json and --all)
npm run plan -- <path/to/blueprint.json>

# 2. Apply changes (non-destructive by default; --prune is opt-in and only deletes state-tracked items)
npm run apply -- <path/to/blueprint.json>

# 3. Verify idempotency (should report +0 create, ~0 update, -0 delete, !0 warnings)
npm run plan -- <path/to/blueprint.json>

# 4. Register guild slash commands
npm run register-commands -- <path/to/blueprint.json>
```

### Step D — Deploy the Bot Durably (Always-On Single Worker)
The bot maintains a persistent Discord Gateway WebSocket (~60 MB RAM, no inbound HTTP ports). **Never run the bot as a short-lived background process inside an agent session for production**, and **never run more than 1 replica without sharding** (duplicate instances cause double replies and failed interactions).

#### Recommended: Thin Project `discord/` Folder + Base Image (`deploy/`)
Put a self-contained `discord/` folder in the user's project repo via `orderedby init --target fly|compose|railway|render|systemd` (templates live in `deploy/`):
- `blueprint.json` + `assets/`
- `Dockerfile`:
  ```dockerfile
  FROM ghcr.io/ironystock/orderedby:latest
  COPY blueprint.json /config/blueprint.json
  COPY assets /config/assets
  ```
- `fly.toml` (adapt `fly.example.toml`): worker-only (no `[http_service]`), 256 MB shared VM, 1 GB volume mounted at `/data`, `ORDEREDBY_BLUEPRINT=/config/blueprint.json`, `ORDEREDBY_STATE_FILE=/data/state.json`.

Deploy steps:
1. `flyctl apps create <app-name>`
2. `flyctl volumes create orderedby_state --region sjc --size 1 --app <app-name> --yes`
3. Import `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID` as Fly secrets (on Windows PowerShell, strip any UTF-8 BOM before piping to `flyctl secrets import`).
4. `flyctl deploy --app <app-name> --ha=false` *(critical: `--ha=false` enforces strictly 1 machine)*.
5. **Seed `/data/state.json`** from your local `state/<guildId>.json` (so `/server plan` and `/server sync` know existing panel message IDs and never post duplicates), then restart the machine and verify `[bot] Online as ...` in `flyctl logs --no-tail`.

---

## 3. Guardrails & Lessons Learned

- **Never leak secrets:** Do not read, echo, or commit `.env` or `state/*.json`.
- **Always `plan` before `apply`:** Review updates to server name, permissions, or `--prune` deletions before running `apply`.
- **Community & Boost graceful fallbacks:**
  - Without Community Mode, announcement/forum channels fall back to text channels with a warning.
  - Without Boost Level 2 (`BANNER` feature), server banner upload is skipped with a warning and private support threads automatically fall back to public threads.
- **Discord rate/interaction limits:** Always `deferReply` before multi-step API calls in interactions (e.g. thread creation, `/server sync`) to stay inside Discord's 3-second ack window.
- **Verification before committing code changes:**
  ```bash
  npm run typecheck && npm test && npm run build
  ```
  If `src/schema/blueprint.ts` changed, also run `npm run schema` and commit the updated `blueprint.schema.json`.
