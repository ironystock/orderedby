# GuildForge — Project Status & Handoff

**Last updated:** 2026-12-22  
**Milestone:** v0.1 scaffolding complete; ready for live Discord testing in its own repo.

---

## Where We Got To

GuildForge has been built from scratch as a standalone TypeScript/Node 24 project (`discord.js` v14 + `zod`), strictly separating the generic Discord IaC/bot engine (`src/`) from server-specific configs (`configs/`).

### Implemented
- **Blueprint schema & offline validator** (`src/schema/blueprint.ts`, `src/schema/validate.ts`)
  - Validates roles, permissions, categories, text/announcement/forum/voice channels, forum tags, panels, AutoMod rules, custom emojis, bot settings, Discord length/row limits, cross-references, and asset file existence.
- **Atomic state store** (`src/state/store.ts`)
  - Persists `state/<guildId>.json` mapping blueprint keys to Discord snowflake IDs and SHA-256 panel content hashes.
- **Managed panel renderer** (`src/panels/render.ts`)
  - Branded embeds + interactive widgets (`rules_accept`, `role_buttons`, `role_select`, `support_ticket`, `link_buttons`) with `{{#channelKey}}`, `{{@roleKey}}`, and `{{brand.*}}` template interpolation.
- **Idempotent reconciler & exporter** (`src/reconciler/engine.ts`, `src/reconciler/helpers.ts`, `src/reconciler/exporter.ts`)
  - `plan` (dry-run diff), `apply` (non-destructive by default; opt-in `--prune` only removes state-tracked items deleted from the blueprint), and `export` (snapshot a live guild to JSON).
  - Gracefully handles servers without Community Mode (falls back announcement/forum to text with warnings) or Boost Level 2 (skips banner upload with warning; falls back private support threads to public threads).
- **Live management bot** (`src/bot/client.ts`, `src/bot/commands.ts`, `src/bot/interactions.ts`, `src/bot/events.ts`, `src/bot/context.ts`)
  - Rules acceptance button, self-assignable role toggles/select menus, support thread modal + close button, welcome & join/leave logging, and slash commands: `/<catalog>` (`/games` for Rectangl Games), `/links`, `/feedback`, `/announce`, `/mod`, `/server status|plan|sync`.
- **Unified CLI** (`src/cli.ts`)
  - `validate`, `plan`, `apply`, `export`, `register-commands`, `bot`.
- **Blueprints**
  - `configs/rectangl-games/blueprint.json` + brand PNG assets (`configs/rectangl-games/assets/`): 9 roles, 8 categories, 23 channels, 5 managed panels, 3 AutoMod rules, 2 custom emojis.
  - `configs/example/blueprint.json`: minimal generic starter template.

### Verified Offline
- `npm run typecheck` — clean
- `npm run build` — clean (`dist/` compiles with declarations + source maps)
- `npm test` — 9/9 passing (`test/validate.test.ts`, `test/panels-and-reconciler.test.ts`)
- `npm run validate` — 0 errors, 0 warnings for both `configs/rectangl-games/blueprint.json` and `configs/example/blueprint.json`

### Not Yet Run
- **Live Discord API testing** — no bot token or guild has been connected yet.

---

## Next Steps (Pick Up Here)

### 1. Discord App & Test Guild Setup
1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and generate a bot token.
2. Under **Bot**, enable **Server Members Intent** (needed for welcome/join-leave/auto-role).
3. Invite the bot (`bot` + `applications.commands` scopes, `Administrator` permission) to a test server (or the Rectangl Games server).
4. In Discord **Server Settings → Roles**, drag the bot's role above any roles it will manage.
5. Enable **Community** in **Server Settings → Enable Community** so Announcement & Forum channels create natively.
6. Copy `.env.example` to `.env` and set `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID`.

### 2. Live Smoke Test Checklist
- [ ] `npm run plan` — review full creation diff against the target server.
- [ ] `npm run apply` — scaffold server and verify `state/<guildId>.json` is populated cleanly.
- [ ] `npm run plan` (second run) — verify idempotency (zero unintended updates; check role positions, permission overwrites, forum tags, AutoMod, and panel hashes).
- [ ] Test an edit round-trip: tweak a channel topic and a panel embed line, run `npm run plan` then `npm run apply`, confirm in-place update with no duplicate messages.
- [ ] `npm run register-commands` and `npm run bot`.
- [ ] Test interactive flows in Discord:
  - [ ] `#rules` **I agree — unlock chat** button grants `Player` role and unlocks chat channels.
  - [ ] `#roles` toggle buttons add/remove `Indelible`, `Mazecore`, `Playtester`, `Announcements`, `Devlogs` (and `Playtester` reveals `PLAYTESTING` category).
  - [ ] `#help-and-support` **Open Support Thread** modal creates a thread, mentions staff, logs to `#mod-log`, and **Close Support Thread** locks/archives it.
  - [ ] Slash commands: `/games`, `/links`, `/feedback` (check forum post + tag), `/announce`, `/mod`, `/server status`, `/server plan`, `/server sync`.
  - [ ] AutoMod rules trigger and alert `#mod-log`.
- [ ] Test `npm run export -- --out configs/snapshot-test.json` and validate the exported blueprint.

### 3. Follow-Up Improvements & Spin-Out Prep
- Fix any Discord API edge cases uncovered during live testing (e.g., role position ordering quirks, forum tag editing, AutoMod metadata diffing).
- Add mock-guild tests for `planGuild` / `applyGuild` / `exportGuildToBlueprint`.
- Decide whether `Playtester` should remain opt-in or switch to staff-assigned (`selfAssignable: false`).
- Before making this repo public: relocate `configs/rectangl-games/` out of this repo so `guildforge` ships purely as a generic tool with `configs/example/`.
