---
name: orderedby-deploy
description: Deploy and operate the OrderedBy Discord management bot as a single always-on worker on Fly.io, Docker Compose, Railway, Render, or Linux systemd — including persistent state volume setup and seeding state.json.
---

# OrderedBy Deploy — Always-On Single-Worker Deployment

Use this skill when deploying an OrderedBy management bot to production or updating a deployed worker after blueprint changes.

## Non-Negotiable Invariants

1. **Strictly 1 gateway replica** — Running >1 worker without sharding causes duplicate replies and failed Discord interactions.
2. **No inbound HTTP port** — The bot connects outbound over Discord Gateway WebSocket only (~60 MB RAM).
3. **Persistent state path** — Mount a volume or persistent directory and set `ORDEREDBY_STATE_FILE` (e.g., `/data/state.json` or `/var/lib/orderedby/state.json`).
4. **Runtime secrets only** — Inject `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID` via platform secrets or a `chmod 600` env file; never bake them into Docker images or commit them to git.
5. **Seed `state.json` after local `apply` (or use `ORDEREDBY_STATE_URI`)** — Either copy your local `state/<guildId>.json` into the remote persistent state path, or configure `ORDEREDBY_STATE_URI=s3://<bucket>/orderedby/<guildId>.json` (AWS S3 / Cloudflare R2 / Fly Tigris) so local CLI, CI, and deployed workers share ETag-locked state automatically.
6. **Multi-guild single-worker mode** — When running multiple small community servers under one bot application, you can run `orderedby bot --fleet /config/orderedby.fleet.json --sync-commands` on a single 256 MB worker instead of one VM per server.

## Base Image Pattern

Container targets use the thin project `discord/` folder pattern without forking OrderedBy:

```dockerfile
FROM ghcr.io/ironystock/orderedby:latest
COPY blueprint.json /config/blueprint.json
COPY assets /config/assets
```

Ensure `discord/assets/` exists (even an empty `assets/.gitkeep`) so `COPY assets /config/assets` succeeds.

## Target Runbooks

### Fly.io (Recommended)
1. Ensure `discord/fly.toml` has no `[http_service]`, 256 MB memory, and a `/data` volume mount.
2. Provision app and volume:
   ```bash
   flyctl apps create <app-name>
   flyctl volumes create orderedby_state --region sjc --size 1 --app <app-name> --yes
   ```
3. Import secrets (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`):
   - **Bash**: `flyctl secrets import --app <app-name> < .env`
   - **Windows PowerShell** *(strip any UTF-8 BOM before piping)*:
     ```powershell
     (Get-Content -Raw .env).TrimStart([char]0xFEFF) | flyctl secrets import --app <app-name>
     ```
4. Deploy strictly 1 machine (`--ha=false` is critical):
   ```bash
   flyctl deploy ./discord --app <app-name> --ha=false
   ```
5. Seed `/data/state.json` from local `state/<guildId>.json` (e.g., via `flyctl ssh sftp shell --app <app-name>` -> `put state/<guildId>.json /data/state.json`), restart the machine (`flyctl machine restart --app <app-name>`), and verify `[bot] Online as ...` in `flyctl logs --app <app-name> --no-tail`.

### Docker Compose / VPS
1. Place `blueprint.json`, `assets/`, `Dockerfile`, `docker-compose.yml`, and gitignored `.env` in `discord/`.
2. Start single replica:
   ```bash
   docker compose up -d --build
   ```
3. Seed `state.json` into the named volume if already applied locally:
   ```bash
   docker cp state/<guildId>.json <container-name>:/data/state.json
   docker compose restart
   ```
4. Verify logs: `docker compose logs --tail=50`.

### Railway
1. Create a service from your repo with root directory `discord/` and `railway.toml` (`numReplicas = 1`, `builder = "DOCKERFILE"`).
2. Attach a persistent Volume mounted at `/data`.
3. Set environment variables: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `ORDEREDBY_BLUEPRINT=/config/blueprint.json`, `ORDEREDBY_STATE_FILE=/data/state.json`.
4. Do **not** generate a public HTTP domain.

### Render
1. Deploy `discord/render.yaml` as a **Background Worker** (`type: worker`, `numInstances: 1`, 1 GB disk at `/data`).
2. Populate secret environment variables (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`) in the Render dashboard.
3. Verify `[bot] Online as ...` in worker logs.

### Bare Linux `systemd`
1. Install Node.js >= 20 and `npm install -g orderedby`.
2. Copy config and secrets:
   ```bash
   sudo install -d -m 750 /etc/orderedby /opt/orderedby/config
   sudo cp discord/blueprint.json /opt/orderedby/config/blueprint.json
   sudo cp -r discord/assets /opt/orderedby/config/assets
   sudo cp discord/orderedby.env.example /etc/orderedby/orderedby.env
   sudo chmod 600 /etc/orderedby/orderedby.env
   ```
   Edit `/etc/orderedby/orderedby.env` with live Discord credentials.
3. Install and enable the unit:
   ```bash
   sudo cp discord/orderedby.service /etc/systemd/system/<app-name>.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now <app-name>.service
   ```
4. If already applied locally, copy `state/<guildId>.json` to `/var/lib/orderedby/state.json` and restart (`sudo systemctl restart <app-name>.service`).
5. Verify with `journalctl -u <app-name>.service -n 50 --no-pager`.

## Post-Deploy Verification Checklist

- Confirm exactly **1** worker instance is running.
- Confirm logs show `[bot] Registered N slash command(s)` and `[bot] Online as <BotTag>`.
- In Discord, run `/server status` (admin-only) and `/server plan` to confirm the deployed worker sees the synced state with 0 unexpected panel creates.
