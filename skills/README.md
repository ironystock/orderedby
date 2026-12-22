# OrderedBy Modular Agent Skills

Portable [`SKILL.md`](https://agentskills.io) skills for coding agents (Claude Code, Codex, Antigravity, Cursor, and other harnesses). Each skill covers one phase of the Discord server lifecycle so agents working inside *any* project repository load only the instructions they need.

| Skill | When to load |
|---|---|
| [`orderedby-build`](./orderedby-build/SKILL.md) | Creating a brand-new Discord server blueprint for a project, validating offline, guiding the 5-minute Discord Portal setup, running `doctor`, and executing initial `plan` → `apply`. |
| [`orderedby-manage`](./orderedby-manage/SKILL.md) | Day-2 server maintenance: editing channels/roles/panels/AutoMod, opt-in `--prune`, taking `export` snapshots, and debugging bot interactions or drift. |
| [`orderedby-deploy`](./orderedby-deploy/SKILL.md) | Shipping and operating the always-on single-worker management bot on Fly.io, Docker Compose, Railway, Render, or Linux `systemd`, including seeding `state.json`. |

## Installing in Your Agent Harness

Copy or symlink the skill folders into your harness's skill directory:

- **Claude Code / Project-local**: `.claude/skills/orderedby-{build,manage,deploy}`
- **Codex / Agent Skills standard**: `.agents/skills/orderedby-{build,manage,deploy}`
- **Global user skills**: `~/.claude/skills/` or `~/.agents/skills/`

Example (macOS/Linux):

```bash
mkdir -p .agents/skills
cp -R node_modules/orderedby/skills/orderedby-* .agents/skills/
```

Example (Windows PowerShell):

```powershell
New-Item -ItemType Directory -Force -Path .agents/skills | Out-Null
Copy-Item -Recurse -Force node_modules/orderedby/skills/orderedby-* .agents/skills/
```
