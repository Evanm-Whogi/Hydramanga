# Deploying HydraManga

This guide takes a fresh Linux server to a running HydraManga site with HTTPS.
Everything runs in Docker. One file holds your configuration: `.env`.

- [What gets deployed](#what-gets-deployed)
- [Requirements](#requirements)
- [Step-by-step deployment](#step-by-step-deployment)
- [Optional features](#optional-features)
- [Monitoring](#monitoring)
- [Day-to-day operations](#day-to-day-operations)
- [Running behind Cloudflare](#running-behind-cloudflare)
- [Local development](#local-development)
- [Upgrading from the Cloudflare Tunnel setup](#upgrading-from-the-cloudflare-tunnel-setup)
- [Troubleshooting](#troubleshooting)

---

## What gets deployed

```
Internet ──► caddy :80/:443  (TLS, routing)
               ├─ /api/*        ──► server :4000   (prefix /api removed)
               ├─ /socket.io/*  ──► server :4000   (chat, import progress)
               ├─ /auth/*       ──► server :4000   (OAuth callbacks)
               └─ everything else ► web :3000      (Next.js)

server ─┬─ db (Postgres 16)       worker ─┬─ flaresolverr, flaresolverr-2
        ├─ redis                          ├─ prowlarr, qbittorrent   (optional)
        └─ S3 object storage              └─ gluetun VPNs            (optional)
```

| Service | Purpose |
| --- | --- |
| `caddy` | Reverse proxy. Gets and renews Let's Encrypt certificates on its own. The only service open to the internet. |
| `web` | Next.js frontend. |
| `server` | Express API, auth and Socket.IO. Applies database migrations when it starts. |
| `worker` | Background jobs: catalog scans, chapter downloads, image transcoding, torrent ingest. Same image as `server`. |
| `db`, `redis` | Postgres and Redis. Published on `127.0.0.1` only. |
| `flaresolverr`, `flaresolverr-2` | Solve Cloudflare challenges for some scrapers. |
| `prowlarr`, `qbittorrent`, `gluetun`, `gluetun-scraper` | Optional, off by default. See [Optional features](#optional-features). |

Files involved:

| File | What it is | Edit it? |
| --- | --- | --- |
| `.env` | Your configuration and secrets (copied from `.env.example`). | Yes |
| `server/defaults.env` | Tuning defaults for scrapers, queues and crons. | No: copy a line into `.env` to override it |
| `docker-compose.yml` | The app stack. | No |
| `deploy/Caddyfile` | Proxy routes. | Rarely |
| `monitoring/docker-compose.yml` | Optional monitoring stack. | No |

All persistent data lives in `./data/` next to the compose file (database, Redis, Caddy certificates, Prowlarr/qBittorrent config). Chapter images live in your S3 storage.

---

## Requirements

**Server**

- Linux (x86_64). Ubuntu 22.04/24.04 and Debian 12 are tested.
- Docker Engine 24 or newer, with the Compose plugin v2.24 or newer (`docker compose version`).
- At least 4 CPU cores, 8 GB RAM and 40 GB disk. 8+ cores and 16+ GB RAM if the worker will scrape heavily (each FlareSolverr can use several GB).
- Ports **80/tcp, 443/tcp and 443/udp** reachable from the internet.

**Accounts and services**

- A domain name whose DNS you control.
- S3-compatible object storage (AWS S3, Cloudflare R2, Backblaze B2, Garage, MinIO, ...) with three buckets that can be read publicly, plus an access key that can write to them.
- Optional: an SMTP account for emails, Google/Discord OAuth apps, a VPN account (Mullvad or any provider [gluetun supports](https://github.com/qdm12/gluetun-wiki)).

---

## Step-by-step deployment

### 1. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER   # log out and back in afterwards
docker compose version          # must print v2.24 or newer
```

### 2. Point your domain at the server

Create an `A` record (and `AAAA` if the server has IPv6) for your domain pointing at the server's public IP. Optionally add the same for `www.` — Caddy redirects `www` to the bare domain.

Check it before continuing; Caddy can't get a certificate until DNS resolves:

```bash
dig +short example.com
```

### 3. Open the firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
```

> Docker-published ports skip `ufw` rules. That is why every internal port in
> `docker-compose.yml` (Postgres, Redis, Prowlarr, qBittorrent) binds to
> `127.0.0.1` only. Keep it that way.

If your host has a cloud firewall (AWS security group, Hetzner firewall, ...), open the same three ports there.

### 4. Get the code

```bash
git clone <repository-url> hydramanga
cd hydramanga
```

### 5. Set up object storage

Create three buckets, for example `manga`, `profile-pictures` and `stickers`. If you use other names, add `S3_BUCKET_NAME`, `S3_PROFILE_BUCKET_NAME` and `S3_STICKER_BUCKET_NAME` to `.env`.

1. Make each bucket publicly readable, or put a CDN or public domain in front of it. The browser loads images straight from these URLs.
2. Create an access key with read/write access to the three buckets.
3. Note the S3 API endpoint (e.g. `https://<account>.r2.cloudflarestorage.com`) and the public base URL for each bucket.

### 6. Write `.env`

```bash
cp .env.example .env
chmod 600 .env
```

Fill in the **REQUIRED** block:

| Variable | Value |
| --- | --- |
| `DOMAIN` | Your domain, e.g. `hydramanga.com` (no `https://`). |
| `POSTGRES_PASSWORD` | `openssl rand -hex 32`. Use hex, because the password ends up inside a URL. |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32`. Signs sessions; changing it logs everyone out. |
| `S3_ENDPOINT_URL` | Your storage's S3 API endpoint. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The key from step 5. |
| `S3_PUBLIC_BASE_URL`, `S3_PROFILE_PUBLIC_BASE_URL`, `S3_STICKER_PUBLIC_BASE_URL` | Public URL of each bucket. |
| `BOOTSTRAP_ADMIN_EMAILS` | Your email. Accounts registered with it become admins. |

That's all the site needs to run. The **OPTIONAL** block covers branding, email, social login, Discord webhooks and the optional features below. Email is strongly recommended: without SMTP, verification and password-reset emails can't be sent.

### 7. Build and start

```bash
docker compose up -d --build
```

The first build takes 5–15 minutes (it downloads Chromium for the scrapers). Startup order is handled for you: database → server (runs migrations) → worker and web → Caddy.

### 8. Check it's running

```bash
docker compose ps                 # everything should be "running" / "healthy"
docker compose logs -f server     # look for "Database migrations are up to date"
docker compose logs caddy | grep -i certificate
curl -I https://$(grep ^DOMAIN= .env | cut -d= -f2)
```

Open `https://<your domain>` in a browser.

### 9. Create the admin account

Register on the site with the email you put in `BOOTSTRAP_ADMIN_EMAILS`. That account gets admin rights; the admin panel is at `/admin`.

### 10. Optional: social login

In the Google Cloud console and the Discord developer portal, create OAuth apps with these redirect URIs:

```
https://<DOMAIN>/auth/callback/google
https://<DOMAIN>/auth/callback/discord
```

Put the client IDs and secrets in `.env`, then run `docker compose up -d server`.

---

## Optional features

Optional services are Docker Compose *profiles*. Turn them on with one line in `.env`:

```bash
COMPOSE_PROFILES=torrent              # one feature
COMPOSE_PROFILES=torrent-vpn,scraper-vpn  # several
COMPOSE_PROFILES=                     # all off (default)
```

When a profile is on, the matching app feature turns on too; there is no second switch. To force a feature off while its containers run, set `ARCHIVE_INGEST_ENABLED=false` or `SCRAPER_PROXY_ENABLED=false`.

Apply a change with:

```bash
docker compose up -d --remove-orphans
```

| Profile | Starts | Enables |
| --- | --- | --- |
| `torrent` | `prowlarr`, `qbittorrent` | Torrent archive ingestion, direct connection |
| `torrent-vpn` | `prowlarr`, `gluetun`, `qbittorrent-vpn` | Torrent archive ingestion, with all torrent traffic forced through a VPN |
| `scraper-vpn` | `gluetun-scraper` | Scrapers connect through a VPN; the exit IP rotates when a source bans it |

Use `torrent` **or** `torrent-vpn`, not both.

### Torrent archive ingestion (`torrent` / `torrent-vpn`)

Lets the worker find whole-series archives through Prowlarr, download them with qBittorrent, then unpack, transcode and upload them like scraped chapters.

1. Create the download folder. qBittorrent runs as UID 1000 and must be able to write to it:

   ```bash
   mkdir -p data/archive-scratch && sudo chown 1000:1000 data/archive-scratch
   ```

2. For `torrent-vpn`, fill in the VPN block in `.env`. For Mullvad WireGuard, the private key and address come from a WireGuard config file generated in your Mullvad account:

   ```bash
   VPN_SERVICE_PROVIDER=mullvad
   VPN_TYPE=wireguard
   WIREGUARD_PRIVATE_KEY=...
   WIREGUARD_ADDRESSES=10.x.x.x/32
   VPN_SERVER_CITIES=Amsterdam
   ```

3. Set `COMPOSE_PROFILES=torrent` (or `torrent-vpn`) and run `docker compose up -d`.

4. The Prowlarr and qBittorrent web UIs listen on the server's localhost only. From your own computer, open an SSH tunnel:

   ```bash
   ssh -L 9696:127.0.0.1:9696 -L 8085:127.0.0.1:8085 you@your-server
   ```

5. **qBittorrent** (http://localhost:8085): the first-run password is printed in `docker compose logs qbittorrent` (or `qbittorrent-vpn`). Log in, then under *Tools → Options → Web UI* set a permanent username and password. With `torrent-vpn`, also turn off *Enable Host header validation* on the same page, because the worker connects through the gluetun container.

6. **Prowlarr** (http://localhost:9696): add your indexers. Copy the API key from *Settings → General*. The indexer IDs are the numbers in each indexer's URL.

7. Add to `.env`, then run `docker compose up -d worker server`:

   ```bash
   PROWLARR_API_KEY=...
   PROWLARR_INDEXER_IDS=1,2
   QBITTORRENT_USERNAME=...
   QBITTORRENT_PASSWORD=...
   ```

The admin page `/admin/archive` shows ingestion jobs. With `torrent-vpn`, the worker checks that the VPN is up before every download and refuses to start a torrent if it isn't.

### Scraper VPN (`scraper-vpn`)

Sends scraper traffic through a second VPN tunnel. When a source starts banning the exit IP, the worker restarts the tunnel to get a new one. Admins can also rotate it from `/admin/archive`.

1. Fill in the VPN block in `.env` (same as above). `VPN_SERVER_COUNTRIES` sets the pool of exit countries (default `Canada,USA,UK`).
2. Add `scraper-vpn` to `COMPOSE_PROFILES` and run `docker compose up -d`.

Scrapers listed in `SCRAPER_PROXY_DISABLED` (see `server/defaults.env`) always connect directly.

---

## Monitoring

Loki (logs), Prometheus (metrics), Alloy (collects container logs) and Grafana run as a separate stack, so the app doesn't depend on them.

```bash
# app stack must already be running (monitoring joins its network)
docker compose -f monitoring/docker-compose.yml up -d
```

Then add this line to `.env` and run `docker compose up -d server worker`, so HTTP access logs go to Loki too:

```bash
LOKI_URL=http://loki:3100
```

| UI | Address (on the server) |
| --- | --- |
| Grafana | http://127.0.0.1:3001 (login `admin` / `admin`, you'll be asked to change it) |
| Prometheus | http://127.0.0.1:9090 |
| Loki API | http://127.0.0.1:3100 |

Reach them over an SSH tunnel (`ssh -L 3001:127.0.0.1:3001 you@server`). To make them reachable on a private network such as Tailscale, start the stack with `MONITORING_BIND=<private IP>`. Never bind them to a public IP: Loki and Prometheus have no authentication.

Grafana starts with Prometheus and Loki already added as data sources. Metrics retention is 30 days (`PROMETHEUS_RETENTION`), logs 30 days (`monitoring/loki-config.yml`).

To stop monitoring: `docker compose -f monitoring/docker-compose.yml down`, then remove `LOKI_URL` from `.env`.

---

## Day-to-day operations

### Update to a new version

```bash
git pull
docker compose up -d --build --remove-orphans
docker image prune -f
```

Database migrations run automatically when `server` starts. If one fails, `server` exits and stays down instead of running against a half-migrated database; read `docker compose logs server`.

### Change configuration

| What changed | Command |
| --- | --- |
| Server/worker settings in `.env` | `docker compose up -d server worker` |
| `DOMAIN` or branding (`SITE_*`) | `docker compose up -d --build` (these are baked into the web image) |
| `COMPOSE_PROFILES` | `docker compose up -d --remove-orphans` |
| `deploy/Caddyfile` | `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile` |

### Back up

Back up two things: the database and `.env`. Images are in S3 (back that up with your storage provider's tools).

```bash
# nightly dump, e.g. from cron
docker compose exec -T db pg_dump -U mangascrolls -Fc mangascrolls > backups/db-$(date +%F).dump
```

Also worth keeping: `data/caddy` (certificates, re-issued automatically if lost) and `data/prowlarr` / `data/qbittorrent` (their settings).

### Restore

```bash
docker compose stop server worker
docker compose exec -T db pg_restore -U mangascrolls -d mangascrolls --clean --if-exists < backups/db-YYYY-MM-DD.dump
docker compose start server worker
```

### Logs

```bash
docker compose logs -f server worker
```

Docker keeps up to 5 × 20 MB of logs per container. Admins can also read container logs at `/admin` (this uses the read-only Docker socket mounted into `server`; remove that volume line in `docker-compose.yml` to turn it off).

### Resources

The worker does the heavy lifting (Chromium scrapers, image transcoding). On a shared host, cap it in `.env`:

```bash
WORKER_CPUS=8            # 0 = no cap
WORKER_MEMORY=16G
UV_THREADPOOL_SIZE=12    # roughly 1.5 x WORKER_CPUS
```

Scraper speed and politeness are set in `server/defaults.env` (`CHAPTER_DOWNLOAD_*`, per-scraper `*_ENABLED` / `*_PRIORITY`). Copy a line into `.env` to change it.

---

## Running behind Cloudflare

You can turn on Cloudflare's proxy (orange cloud) for the domain:

1. In Cloudflare, set *SSL/TLS → Overview* to **Full (strict)**. Caddy still gets its own certificate (Let's Encrypt can validate through Cloudflare over HTTP).
2. Without extra configuration, the server sees Cloudflare's IPs instead of visitors' IPs, which affects rate limiting. To fix it, tell Caddy to trust Cloudflare's ranges by adding a global block at the top of `deploy/Caddyfile`, listing the ranges from https://www.cloudflare.com/ips/:

   ```
   {
   	servers {
   		trusted_proxies static 173.245.48.0/20 103.21.244.0/22 ... (all ranges)
   		client_ip_headers CF-Connecting-IP X-Forwarded-For
   	}
   }
   ```

A Cloudflare Tunnel is no longer needed. Caddy does the path routing the tunnel used to do.

---

## Local development

To run the apps with `npm run dev` and only the databases in Docker:

```bash
cp .env.example .env                     # set POSTGRES_PASSWORD, BETTER_AUTH_SECRET, DOMAIN=localhost
docker compose up -d db redis            # Postgres on 127.0.0.1:5433, Redis on 127.0.0.1:6380
cp server/.env.example server/.env       # fill in; same POSTGRES_PASSWORD and BETTER_AUTH_SECRET
cp client/.env.example client/.env
cd server && npm ci && npm run db:migrate && npm run dev     # API on :4000
cd server && npm run worker                                  # worker (second terminal)
cd client && npm ci && npm run dev                           # web on :3000
```

In dev, Next.js rewrites `/api/*` to the API, so `http://localhost:3000` works without Caddy.

To test the full Docker stack on your machine instead, set `DOMAIN=localhost` and run `docker compose up -d --build`, then open https://localhost and accept the self-signed certificate.

---

## Upgrading from the Cloudflare Tunnel setup

For existing installs that used `cloudflared`, `server/.env` + `client/.env`, and monitoring inside the main compose file.

1. **Merge the env files.** Docker now reads only the root `.env`. Start from the new `.env.example` and copy your values in:
   - from `server/.env`: S3 keys and URLs, SMTP, OAuth, Discord webhooks, `BOOTSTRAP_ADMIN_EMAILS`, `PROWLARR_*`, `QBITTORRENT_USERNAME/PASSWORD`, `SENTRY_DSN`, and any tuning value that differs from `server/defaults.env`;
   - from `client/.env`: the shared `BETTER_AUTH_SECRET`; branding becomes `SITE_NAME`, `SITE_DESCRIPTION`, `SITE_SLOGAN`, `DISCORD_INVITE_URL`;
   - keep `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` exactly as they were.
2. **Renamed variables:**

   | Old | New |
   | --- | --- |
   | `MULLVAD_WIREGUARD_PRIVATE_KEY` | `WIREGUARD_PRIVATE_KEY` |
   | `MULLVAD_WIREGUARD_ADDRESSES` | `WIREGUARD_ADDRESSES` |
   | `MULLVAD_SERVER_COUNTRIES` / `_CITIES` | `VPN_SERVER_COUNTRIES` / `_CITIES` |
   | `ARCHIVE_INGEST_ENABLED=true` | `COMPOSE_PROFILES=torrent` (or `torrent-vpn`) |
   | `SCRAPER_PROXY_ENABLED=true` + `COMPOSE_PROFILES=scraper-vpn` | `COMPOSE_PROFILES=scraper-vpn` |
   | `CLOUDFLARED_TUNNEL_CREDS`, `OBSERVABILITY_BIND`, `QBITTORRENT_URL`, `SCRAPER_PROXY_URL`, `*_GLUETUN_CONTROL_URL` | removed (fixed values in compose) |
   | `NEXT_PUBLIC_*`, `PUBLIC_APP_URL`, `BETTER_AUTH_URL` | derived from `DOMAIN` / `SITE_*` |

3. **gluetun auth files** are now in the repo (`deploy/gluetun/*.toml`). The scraper VPN keeps its state in `data/gluetun-scraper` instead of sharing `data/gluetun`.
4. **DNS:** remove the tunnel's CNAME record and point an `A` record at the server, then open ports 80/443 (steps 2–3 above).
5. **Switch over:**

   ```bash
   docker compose up -d --build --remove-orphans     # stops cloudflared, loki, prometheus, alloy
   docker compose -f monitoring/docker-compose.yml up -d   # optional; reuses the old volumes
   ```

6. **Clean up:** delete `cloudflared-config.yml`, `server/.env` and `client/.env` from the server (keep them on dev machines if you use `npm run dev`), and the tunnel in the Cloudflare dashboard.

Behaviour changes to know about:
- Postgres (5433) and Redis (6380) now listen on `127.0.0.1` only.
- `/api/metrics` is no longer reachable from the internet.
- A failed migration now stops `server` from starting (before, it was ignored).

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `required variable DOMAIN is missing a value` (or another variable) | Fill in that variable in `.env`. |
| Browser shows a certificate error | DNS doesn't point at the server yet, or port 80/443 is blocked. Check `docker compose logs caddy`. Let's Encrypt limits failed attempts, so fix DNS before retrying many times. |
| `server` keeps restarting | `docker compose logs server`. Usually a missing S3 setting ("Critical configuration issues") or a migration error. |
| Login works but you're immediately logged out | `BETTER_AUTH_SECRET` must be the same for `web` and `server` (compose does this automatically), and the site must be opened over `https://`. |
| Chat/live updates don't connect | Something in front of Caddy is blocking WebSockets on `/socket.io/`. |
| Images don't load | `S3_*_PUBLIC_BASE_URL` isn't publicly readable, or the bucket's CORS rules block your domain. |
| Torrents stay at 0% (`torrent-vpn`) | `docker compose logs gluetun`: the VPN isn't connected. The killswitch blocks qBittorrent until it is. |
| qBittorrent can't write files | `sudo chown 1000:1000 data/archive-scratch` |
| `network mangascrolls declared as external, but could not be found` | Start the app stack before the monitoring stack. |
