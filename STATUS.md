# GuildForge — Project Status & Handoff

**Last updated:** 2026-12-22  
**Milestone:** v0.1 live-verified on Discord and deployed 24/7 on Fly.io (`guildforge-rectangl`).

---

## Where We Got To

GuildForge is a standalone TypeScript/Node 22+ project (`discord.js` v14 + `zod`), strictly separating the generic Discord IaC/bot engine (`src/`) from server-specific configs (`configs/`).

### Implemented & Verified
- **Blueprint schema & offline validator** (`src/schema/blueprint.ts`, `src/schema/validate.ts`)
  - Validates roles, permissions, categories, text/announcement/forum/voice channels, forum tags, panels, AutoMod rules, custom emojis, bot settings, Discord length/row limits, cross-references, and asset file existence.
- **Atomic state store** (`src/state/store.ts`)
  - Persists `state/<guildId>.json` (or `GUILD_STATE_FILE`) mapping blueprint keys to Discord snowflake IDs and SHA-256 panel content hashes.
- **Managed panel renderer** (`src/panels/render.ts`)
  - Branded embeds + interactive widgets (`rules_accept`, `role_buttons`, `role_select`, `support_ticket`, `link_buttons`) with `{{#channelKey}}`, `{{@roleKey}}`, and `{{brand.*}}` template interpolation.
- **Idempotent reconciler & exporter** (`src/reconciler/engine.ts`, `src/reconciler/helpers.ts`, `src/reconciler/exporter.ts`)
  - `plan` (dry-run diff), `apply` (non-destructive by default; opt-in `--prune` only removes state-tracked items deleted from the blueprint), and `export` (snapshot a live guild to JSON).
  - Shared diff logic between `plan` and `apply` for roles, channels, server profile, AutoMod rules, emojis, and panels — zero spurious writes when in sync.
  - Uses discord.js v14 `colors.primaryColor` API and skips role-position updates when editable roles are already ordered.
- **Live management bot** (`src/bot/client.ts`, `src/bot/commands.ts`, `src/bot/interactions.ts`, `src/bot/events.ts`, `src/bot/context.ts`)
  - Rules acceptance button, self-assignable role toggles/select menus, deferred support thread modal + opener-aware close button, welcome & join/leave logging, and slash commands: `/<catalog>` (`/games` for Rectangl Games), `/links`, `/feedback`, `/announce`, `/mod`, `/server status|plan|sync`.
- **Unified CLI & Fly.io worker deployment** (`src/cli.ts`, `Dockerfile`, `.dockerignore`, `fly.toml`)
  - Deployed as a single always-on Fly.io worker (`guildforge-rectangl` in `sjc`, 256 MB RAM, 1 GB `guildforge_state` volume mounted at `/data/state.json`).

### Verified Offline & Live
- `npm run typecheck` — clean
- `npm run build` — clean (`dist/` compiles with declarations + source maps)
- `npm test` — 15/15 passing (`test/validate.test.ts`, `test/panels-and-reconciler.test.ts`, `test/reconciler-mock.test.ts`)
- `npm run validate` — 0 errors, 0 warnings for both `configs/rectangl-games/blueprint.json` and `configs/example/blueprint.json`
- Live Discord guild (`1584981503043960972`, `RECTANGL GAMES_`): `plan`, `apply` (51 resources), idempotency re-plan/re-apply, edit round-trip, `register-commands`, `export` → `validate`, and live Fly.io bot (`RHOMBVS#3604`) interactive support threads verified.

---

## Next Steps

### 1. Rectangl Games Server Finishing Touches
- Clean up any leftover default Discord categories/channels from before `apply`.
- Decide whether `Playtester` stays self-assignable (`#roles`) or switches to staff-assigned (`selfAssignable: false`).
- Spot-check remaining commands (`/games`, `/links`, `/feedback`, `/announce`, `/mod`, AutoMod).

### 2. Public Spin-Out Prep
- Relocate `configs/rectangl-games/` and the Rectangl-specific `fly.toml` out into a private config/deploy repo so `guildforge` stays purely generic with `configs/example/` and a generic `fly.example.toml`.
