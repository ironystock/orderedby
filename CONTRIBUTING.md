# Contributing to OrderedBy

Thanks for contributing to OrderedBy!

## Prerequisites

- **Node.js >= 20** (tested on Node 22+)
- **npm**

## Local Setup

```bash
git clone https://github.com/ironystock/orderedby.git
cd orderedby
npm ci
```

## Verification Checklist

Before opening a pull request, make sure all checks pass:

```bash
npm run typecheck
npm test
npm run build
npm audit
```

If you modified [`src/schema/blueprint.ts`](./src/schema/blueprint.ts), regenerate and commit the JSON Schema as well:

```bash
npm run schema
```

## Testing Guidelines

- All unit and reconciler tests run offline using Node's built-in test runner (`node:test`) with mock Discord guilds — no live Discord bot token is required for PRs.
- For reconciler changes, verify strict **idempotency** (a second `planGuild` + `applyGuild` run performs zero API writes) and **graceful degradation** when Community Mode or Boost Level 2 (`BANNER`, `ROLE_ICONS`) are unavailable.
- Never commit `.env`, real bot tokens, guild IDs, or `state/*.json` files.

## Pull Requests

1. Keep PRs focused on one feature or fix.
2. Add or update unit tests under `test/` covering new behavior and edge cases.
3. Update `README.md`, `AGENTS.md`, or `skills/` when adding user-facing CLI flags, blueprint fields, or MCP tools.
