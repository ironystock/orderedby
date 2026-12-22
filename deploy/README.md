# OrderedBy Deployment Templates

All templates enforce the same four single-worker invariants required for a healthy Discord Gateway bot:

1. **Strictly 1 replica** — Discord Gateway bots without sharding will produce duplicate replies and failed interactions if scaled to >1 instance.
2. **No inbound HTTP port** — OrderedBy connects outbound over WebSocket only (worker process).
3. **Persistent state storage** — `ORDEREDBY_STATE_FILE` points to a mounted volume or persistent state directory so managed panel message IDs survive redeploys without reposting duplicates.
4. **Environment-injected secrets** — `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID` are supplied at runtime and never baked into images or committed to git.

## Target Comparison

| Target | Directory | Best For | Replica Lock | Persistent State |
|---|---|---|---|---|
| **Fly.io** | [`fly/`](./fly) | Low-cost managed micro-VMs (~256 MB RAM) | `flyctl deploy --ha=false` | 1 GB Fly Volume at `/data` |
| **Docker Compose** | [`compose/`](./compose) | Self-hosted VPS or home server | `deploy.replicas: 1` | Named volume `orderedby_state` at `/data` |
| **Railway** | [`railway/`](./railway) | Zero-ops Git-connected PaaS | `numReplicas = 1` in `railway.toml` | Railway Volume mounted at `/data` |
| **Render** | [`render/`](./render) | Blueprint-driven PaaS background workers | `type: worker` (1 instance) | Render Disk mounted at `/data` |
| **Linux `systemd`** | [`systemd/`](./systemd) | Bare-metal Linux / Debian / Ubuntu VPS without Docker | Single systemd unit | `/var/lib/orderedby/state.json` (`StateDirectory=orderedby`) |
| **GitHub Actions (GitOps)** | [`github/`](./github) | Automated PR plan comments & daily drift checks (`--exit-code`) | CI job only | Local or `ORDEREDBY_STATE_URI=s3://...` |

## Quick Scaffold

Use the CLI to generate a project-local `discord/` folder pre-wired for any target:

```bash
npx orderedby init ./discord --target fly --template studio --name "My Project"
npx orderedby init ./discord --target compose --name "My Project"
npx orderedby init ./discord --target railway --name "My Project"
npx orderedby init ./discord --target render --name "My Project"
npx orderedby init ./discord --target systemd --name "My Project"
```

## Seeding `state.json` (or Using Shared S3/R2 Remote State)

If you ran `orderedby apply` locally before deploying the worker, you have two options:

1. **Local volume seeding**: copy your local `state/<guildId>.json` to the remote `ORDEREDBY_STATE_FILE` path (for example `/data/state.json`) and restart the worker so `/server plan` and `/server sync` track existing managed panels instead of posting duplicates.
2. **Shared S3-compatible remote state (`ORDEREDBY_STATE_URI`)**: set `ORDEREDBY_STATE_URI=s3://<bucket>/orderedby/<guildId>.json` (alongside `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optional `ORDEREDBY_S3_ENDPOINT` for Cloudflare R2 or Fly Tigris) so local CLI, CI, and deployed workers share one ETag-locked state object automatically.
