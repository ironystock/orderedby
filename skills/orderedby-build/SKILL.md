---
name: orderedby-build
description: Scaffold and launch a new Discord server for a project using OrderedBy — inspect the project's brand/docs, initialize discord/blueprint.json, validate offline, guide the 5-step Discord Developer Portal handoff, run orderedby doctor, and execute initial plan and apply.
---

# OrderedBy Build — New Discord Server Setup

Use this skill when setting up a Discord server from scratch for a software project, studio, product, or community using **OrderedBy**.

## 1. Inspect the Project First

Before writing any Discord config, inspect the current repository (`README.md`, `package.json`, website/docs, brand assets) to extract:
- Brand name, tagline, website, contact email, and accent/secondary hex colors.
- Products, games, or sub-projects (for `brand.projects` and the `/<catalog>` slash command).
- Logo/icon/banner or emoji assets that can live in `discord/assets/`.
- Desired community structure (minimal community vs full studio/product server with forums, playtesting, support threads, and AutoMod).

## 2. Scaffold the `discord/` Folder

Initialize a self-contained `discord/` folder (choose `--template minimal|studio|oss|saas|creator`, and `--target fly|compose|railway|render|systemd|none`):

```bash
npx orderedby init ./discord --template studio --target fly --name "<Project Name>"
```

*(If running inside a local clone of the `orderedby` repo, substitute `npm run cli --` for `npx orderedby`.)*

## 3. Author `discord/blueprint.json`

Customize `discord/blueprint.json` against the JSON Schema (`blueprint.schema.json`):
- Use template tokens in panel copy: `{{#channelKey}}`, `{{@roleKey}}`, `{{brand.name}}`, `{{brand.tagline}}`, `{{brand.website}}`, `{{brand.contactEmail}}`, `{{server.name}}`.
- Keep asset paths (`server.iconPath`, `server.bannerPath`, `emojis[].imagePath`) relative to `discord/blueprint.json` (e.g. `./assets/icon.png`).
- Any role referenced in a `role_buttons` or `role_select` panel **must** have `"selfAssignable": true`.
- Panels can only target `text` or `announcement` channels, and each panel may use at most 5 action rows.
- Set `"assignOnRulesAccept": true` on the member role unlocked by a `rules_accept` panel.

Validate offline until zero errors and zero warnings remain:

```bash
npx orderedby validate ./discord/blueprint.json --json
```

## 4. Minimal Human Handoff (Discord Developer Portal)

**Never ask the user to paste bot tokens in chat.** Ensure `discord/.env` is gitignored (copy from `discord/.env.example`) so the user can populate `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID` locally, and give them this exact 5-step checklist:

1. Create an application at `https://discord.com/developers/applications` and copy **Application ID** (`DISCORD_CLIENT_ID`). Leave **Interactions Endpoint URL** blank.
2. Under **Bot**:
   - Reset/copy the token (`DISCORD_TOKEN`).
   - Turn **Public Bot** OFF.
   - Turn **Server Members Intent** ON *(required — bot login fails without it)*.
   - Keep **Presence Intent** OFF. Keep **Message Content Intent** OFF unless `bot.logging.messageDelete` or `messageEdit` is `true`.
3. Under **OAuth2 -> URL Generator**: select `bot` + `applications.commands` scopes and **Administrator** permission, then invite the bot to the target server.
4. In Discord **Server Settings -> Roles**: drag the bot's managed role **above** every role it will manage, reorder, or assign.
5. *(Recommended)* Enable **Community** in **Server Settings -> Enable Community** so Announcement and Forum channels create natively (otherwise OrderedBy falls back to standard text channels with warnings). Copy the Server ID (`DISCORD_GUILD_ID`).

## 5. Preflight, Plan, Apply, and Verify Idempotency

Run preflight diagnostics before touching the guild:

```bash
npx orderedby doctor ./discord/blueprint.json --json
```

Resolve any `[FAIL]` items (such as missing `Server Members Intent` or bot role hierarchy) before continuing.

Then preview, apply, verify zero-diff idempotency, and register slash commands:

```bash
npx orderedby plan ./discord/blueprint.json
npx orderedby apply ./discord/blueprint.json
npx orderedby plan ./discord/blueprint.json
npx orderedby register-commands ./discord/blueprint.json
```

The second `plan` should report `+0 create, ~0 update, -0 delete`.

## 6. Guardrails

- **Never read, print, or commit** `.env` or `state/*.json`.
- **Never run the live bot** as a background process inside an agent session for production — switch to the `orderedby-deploy` skill to deploy an always-on single worker.
