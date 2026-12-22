# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately using [GitHub Security Advisories](https://github.com/ironystock/orderedby/security/advisories/new) on this repository. Include:
- A description of the vulnerability and potential impact.
- Steps to reproduce or a minimal proof of concept.
- Any affected versions or configurations.

We aim to acknowledge reports within 48 hours and publish fixes promptly.

## Operational Security Guidelines

Because OrderedBy manages Discord servers with administrative permissions, follow these practices in your own deployments:

1. **Never commit credentials or state**: keep `.env`, `state/*.json`, and any S3/R2 secret keys out of git (`.gitignore` excludes `.env` and `state/*.json` by default).
2. **Keep Public Bot OFF**: disable **Public Bot** in the Discord Developer Portal so third parties cannot invite your bot to other servers.
3. **Minimal Gateway Intents**: leave **Message Content Intent** OFF unless you explicitly enable `bot.logging.messageDelete` or `bot.logging.messageEdit`.
4. **Secret-isolated agents**: prefer `orderedby mcp --read-only` for review/audit agents, and run `orderedby mcp` with credentials passed only to the MCP server environment (OrderedBy automatically redacts `DISCORD_TOKEN` from MCP outputs and errors).
5. **Review before `--prune`**: deletion of Discord resources is opt-in (`--prune`) and strictly scoped to state-tracked IDs; always inspect `orderedby plan --prune` before running `apply --prune`.
