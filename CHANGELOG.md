# Changelog

All notable changes to OrderedBy are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.6.1] - 2026-12-22

### Security
- Upgraded `zod` to `^4.6.7` (resolves `GHSA-mrhx-c7xc-m3w5`), bringing `npm audit` to **0 vulnerabilities**.
- Switched `src/schema/generate-json-schema.ts` to Zod v4's built-in `z.toJSONSchema()` and removed the `zod-to-json-schema` devDependency.

### Documentation & Repository Polish
- Updated `README.md`, `AGENTS.md`, `deploy/README.md`, `.env.example`, and modular `skills/` docs to cover all v0.4–v0.6 capabilities.
- Added `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, and GitHub issue templates.

## [0.6.0] - 2026-12-22

### Added
- **S3-compatible remote state backend (`src/state/backend.ts`)**: `ORDEREDBY_STATE_URI=s3://bucket/key` (AWS S3, Cloudflare R2, Fly Tigris) via native AWS SigV4 signing and ETag optimistic concurrency (`412` conflict detection) with zero extra runtime dependencies.
- **Blueprint composition (`extends`)**: inherit shared brand, roles, categories/channels, AutoMod rules, emojis, stickers, and bot config from a base blueprint with keyed merging, automatic parent asset path rebasing, and cycle detection.
- **Multi-guild single-process bot runtime (`orderedby bot --fleet`)**: run one lightweight worker managing multiple guilds from `orderedby.fleet.json`.
- **Expanded starter template library**: added `oss`, `saas`, and `creator` presets to `orderedby init --template` alongside `minimal` and `studio`.

## [0.5.0] - 2026-12-22

### Added
- **Stage channels & voice bitrate**: `type: "stage"` (with Community fallback to standard voice) and configurable `bitrate` for voice/stage channels.
- **Boost Level 2 role icons & custom stickers**: `roles[].iconPath`, `roles[].unicodeEmoji`, and `stickers[]` with graceful fallbacks, asset hashing, and `--prune`.
- **Native Discord Community Welcome Screen & Onboarding**: declarative `server.welcomeScreen` and `server.onboarding` reconciliation.
- **Exclusive role groups**: `"exclusive": true` on `role_buttons` and `role_select` panels removes sibling roles automatically.
- **Application intake form panels (`application_form`)**: modal submission routed to a staff review channel with Approve/Deny buttons that grant a target role, DM the applicant, and log to `mod-log`.
- **Live panel self-healing**: `plan` and `doctor` verify tracked panel messages still exist in live channels and recreate deleted panels cleanly.

## [0.4.0] - 2026-12-22

### Added
- **Reconciler completeness**: category and channel position ordering, SHA-256 asset hashing for `iconPath` / `bannerPath` / custom emojis, full `--prune` across tracked AutoMod rules, emojis, and panels.
- **Server adoption export**: `export` now captures uncategorized channels and AutoMod rules, with `--write-state` to generate an initial `state/<guildId>.json`.
- **GitOps & CI/CD**: Terraform-style `--exit-code` (`0`/`2`/`1`) on `plan` and `fleet plan`, `orderedby announce` CLI command, reusable GitHub Actions workflows in `deploy/github/`, and `.github/workflows/release.yml` for npm publishing with provenance.
- **Bot polish**: `MessageUpdate` edit logging (`bot.logging.messageEdit`), `/server doctor` and `/server inspect` subcommands, `.txt` attachment fallback for long `/server plan` and `/server sync` outputs, and automatic support thread transcripts attached to `mod-log` on ticket close.

## [0.3.0] - 2026-12-22

### Added
- **Local stdio MCP server (`orderedby mcp`)**: zero-extra-dependency JSON-RPC 2.0 MCP server with 7 read-only tools (`blueprint_validate`, `guild_doctor`, `guild_plan`, `guild_inspect`, `guild_export`, `fleet_validate`, `fleet_plan`), 2 explicit mutating tools (`guild_apply`, `commands_register`), `--read-only` mode, and automatic `DISCORD_TOKEN` redaction.
- **Live guild inspection (`orderedby inspect`)**: structured live snapshot of roles, hierarchy, categories, channels, AutoMod rules, emojis, and tracked panels.
- **Multi-guild fleet manifest (`orderedby.fleet.json`)**: `orderedby fleet validate|doctor|plan` with per-guild `envFile` overrides and `--only` filtering.

## [0.2.0] - 2026-12-22

### Added
- **Multi-target deploy templates (`deploy/`)**: Fly.io, Docker Compose, Railway, Render, and Linux `systemd`.
- **Modular Agent Skills (`skills/`)**: portable `SKILL.md` skills (`orderedby-build`, `orderedby-manage`, `orderedby-deploy`).
- **CLI ergonomics**: `orderedby init` workspace scaffolder and `orderedby doctor [--offline] [--json]` preflight diagnostics.

## [0.1.0] - 2026-12-22

### Added
- Initial release: declarative `blueprint.json` schema, offline validator, Terraform-style `plan` / `apply` / `export` reconciler, atomic per-guild state tracking, managed interactive panels, live management bot, CI, and GHCR base image.
