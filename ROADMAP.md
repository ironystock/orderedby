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
- **Multi-target deploy templates (`deploy/`)**
  - Ready-to-use single-worker configs for **Fly.io**, **Docker Compose / VPS**, **Railway**, **Render**, and bare Linux **`systemd`** — all sharing the same invariants (strictly 1 gateway replica, persistent state path, env-var secrets, no inbound HTTP port).
- **Modular Agent Skills (`skills/`)**
  - Portable `SKILL.md` skills installable across Claude Code, Codex, Antigravity, Cursor, and other agent harnesses so agents working inside *any* project repo can load only what they need:
    - `orderedby-build` — inspect a project's brand/docs, author `discord/blueprint.json`, validate offline, guide the 5-minute Discord Portal setup, run `doctor`, and execute initial `plan` → `apply`.
    - `orderedby-manage` — day-2 changes (channels, roles, panels, AutoMod, opt-in `--prune`, `export` snapshots, and interaction debugging).
    - `orderedby-deploy` — deploy & seed persistent state on Fly.io, Docker Compose, Railway, Render, or `systemd`.
- **CLI Ergonomics & npm Packaging**
  - `orderedby init [--target fly|compose|railway|render|systemd|none] [--template minimal|studio]` — scaffold a self-contained `discord/` folder (`blueprint.json`, `assets/`, `.env.example`, `.gitignore`, target deploy config) in any project repo.
  - `orderedby doctor [--offline] [--json]` — preflight diagnostic verifying blueprint, bot token, `Server Members Intent`, bot permissions, role hierarchy position, Community Mode, Boost level, and state sync before `apply`.
  - Package metadata (`files`, `publishConfig`, `prepublishOnly`, `bin`) ready for npm publication (`npx orderedby ...`).

---

## v0.3 — Local MCP Server & Live Inspection *(Next)*
- **Local stdio MCP server (`orderedby mcp`)**
  - Thin wrapper around the existing schema/reconciler engine so non-shell clients (e.g. Claude Desktop) and secret-isolated agent setups can call structured tools without reading `.env`.
  - Read-only tools: `blueprint_validate`, `guild_doctor`, `guild_plan`, `guild_export`, `guild_inspect`.
  - Explicit mutating tools: `guild_apply`, `commands_register`.
- **Multi-guild & fleet helpers**
  - Optional workspace manifest for running `validate` / `plan` across multiple project `discord/` folders from one command.
