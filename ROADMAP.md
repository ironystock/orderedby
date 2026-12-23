# OrderedBy Roadmap

OrderedBy is built for **agent-led Discord infrastructure and operations** — declarative blueprints, idempotent reconciliation, and a lightweight single-worker management bot.

---

## v0.1 — Foundation *(Shipped)*
- Declarative `blueprint.json` schema (`zod`) + generated `blueprint.schema.json`.
- Offline validator (`validate --json`), Terraform-style `plan` / `apply` / `export` reconciler, and atomic per-guild state tracking.
- Managed interactive panels (rules gate, self-assignable role buttons/selects, support thread modals) and configurable slash commands (`/<catalog>`, `/links`, `/feedback`, `/announce`, `/mod`, `/server`).
- `AGENTS.md` playbook, minimal + studio starter templates, CI, and public GHCR base image (`ghcr.io/ironystock/orderedby:latest`).

---

## v0.2 — Multi-Target Deploys, Modular Agent Skills & CLI Ergonomics *(Shipped)*
- **Multi-target deploy templates (`deploy/`)**: Fly.io, Docker Compose / VPS, Railway, Render, and Linux `systemd`.
- **Modular Agent Skills (`skills/`)**: `orderedby-build`, `orderedby-manage`, `orderedby-deploy`.
- **CLI Ergonomics & npm Packaging**: `orderedby init`, `orderedby doctor [--offline] [--json]`, and npm package metadata.

---

## v0.3 — Local MCP Server, Live Inspection & Fleet Helpers *(Shipped)*
- **Local stdio MCP server (`orderedby mcp`)**: read-only + explicit mutating tools, `--read-only` mode, and automatic secret redaction.
- **Live guild inspection (`orderedby inspect` / `guild_inspect`)**: structured live guild + tracked panel snapshot.
- **Multi-guild fleet helpers (`orderedby fleet`)**: declarative `orderedby.fleet.json` manifest with `fleet validate`, `fleet doctor`, and `fleet plan`.

---

## v0.4 — Reconciler Completeness, GitOps & Bot Polish *(Shipped)*
- **Reconciler & State Completeness**
  - Category and channel position ordering to match `blueprint.json`.
  - SHA-256 asset hashing in state for `iconPath`, `bannerPath`, and custom emojis so asset edits diff and re-upload cleanly.
  - Full `--prune` coverage across tracked `autoMod` rules, `emojis`, and `panels` in addition to roles, categories, and channels.
  - Complete `export` (uncategorized channels + AutoMod rules) with `--write-state` server adoption.
- **GitOps & CI/CD**
  - Terraform-style `--exit-code` (`0` clean, `2` drift, `1` error) on `plan` and `fleet plan`.
  - `orderedby announce` CLI command for posting branded release announcements from CI pipelines.
  - Reusable GitHub Actions templates (`deploy/github/`) for PR plans and scheduled drift checks, plus automated npm release workflow.
- **Bot Polish**
  - `MessageUpdate` logging for `bot.logging.messageEdit`.
  - `/server doctor` and `/server inspect` subcommands, plus `.txt` attachment fallback for long `/server plan` / `/server sync` outputs.
  - Automatic support thread transcript attachment in `mod-log` on ticket close.

---

## v0.5 — Richer Discord Primitives & Interactive Workflows *(Shipped)*
- **Channel & Server Features**
  - Stage channels (`type: "stage"`), voice bitrate options, and Boost Level 2 role icons / unicode emojis with graceful fallback.
  - Native Discord Community Onboarding & Welcome Screen declarations (`server.onboarding`, `server.welcomeScreen`).
  - Custom stickers (`stickers[]`) alongside custom emojis.
- **Interactive Panel Upgrades**
  - Exclusive role groups (`exclusive: true`) on `role_buttons` and `role_select` (mutually exclusive role picking).
  - Application / Intake Form panels (`application_form`) with modal submission, staff review channel, and Approve/Deny buttons that grant target roles.
  - Live panel message self-healing checks in `doctor` and `plan`.

---

## v0.6 — Shared State Backends, Blueprint Composition & Fleet Runtime *(Shipped)*
- **Pluggable Remote State Backends (`ORDEREDBY_STATE_URI`)**
  - Local JSON files (default) plus S3-compatible object storage (`s3://bucket/prefix/guildId.json` for AWS S3, Cloudflare R2, Fly Tigris) via native SigV4 HTTP (zero extra runtime dependencies).
- **Blueprint Composition (`extends`)**
  - Inherit shared brand, staff roles, AutoMod rules, and bot defaults from a base blueprint across multiple servers.
- **Multi-Guild Single-Process Bot (`orderedby bot --fleet`)**
  - Run one lightweight worker managing multiple guilds from `orderedby.fleet.json` with per-guild blueprint and state routing.
- **Expanded Starter Template Library**
  - Curated `orderedby init --template` presets: `minimal`, `studio`, `oss`, `saas`, and `creator`.

---

## Pending Release Ops *(Next Session)*
- **Publish `orderedby` to npm**: Package name `orderedby` was verified available as of v0.6.1. Either configure `NPM_TOKEN` in GitHub Actions secrets and trigger `.github/workflows/release.yml`, or run `npm login && npm publish --access public` locally, then verify `npx -y orderedby --help`.
