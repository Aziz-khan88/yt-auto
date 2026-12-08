# Setup, Configuration & Operations

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Dashboard & API](./DASHBOARD_AND_API.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

## Prerequisites

- **Docker Engine & Docker Compose v2** (`docker compose`)
- **Node.js 20+** (only needed for local CLI/testing outside Docker; containers ship Node 20/24)
- **Python 3.12+** (for local `damru_engine` unit tests; worker container installs Python 3.12 in `/opt/damru-venv`)
- **Optional media tools:** `ffmpeg`, `exiftool`, `file` (used by [`scripts/normalize_media.sh`](../scripts/normalize_media.sh))

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` before starting the stack (`cp .env.example .env`). `.env` is ignored by both [`.gitignore`](../.gitignore) and [`.dockerignore`](../.dockerignore).

| Variable | Used By | Purpose |
|---|---|---|
| `DATABASE_URL` | `initDb.js`, `damru_worker.py` (local runs) | PostgreSQL DSN (Docker Compose constructs it using `DB_WORKER_PASSWORD`) |
| `DB_WORKER_PASSWORD` | `postgres`, `01-create-worker-role.sh`, all app services | Password for the least-privilege `cluster_worker` PostgreSQL role |
| `POSTGRES_PASSWORD` | `postgres` | Superuser password for `postgres` |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | `redis`, `dashboard`, `worker` | Redis connection & `--requirepass` auth |
| `SECURE_PROXY_USER`, `SECURE_PROXY_PASS` | `worker` (`jobProcessor.js` → `damru_worker.py`) | SOCKS5 proxy authentication credentials |
| `MASTER_ENCRYPTION_KEY` | `initDb.js`, `session_manager.py` | **64-char hex string** (32-byte AES-256-GCM key) for encrypting credentials & cookies |
| `DISCORD_WEBHOOK_URL` | `alerts` (`alertDaemon.js`) | Discord webhook URL for quarantine alerts (optional; alerts log to stdout if omitted) |
| `LEASE_TIMEOUT_MINUTES` | `worker`, `reaper` | Lease expiry window (default `15`) |
| `REAPER_INTERVAL_SECONDS` | `reaper` | Zombie sweep cadence (default `60`) |
| `WORKER_CONCURRENCY` | `worker` (`workerPool.js`) | Parallel BullMQ sandboxed jobs per worker container (default `5`) |
| `MAX_RETRY_ATTEMPTS` | `dashboard`, `worker`, `reaper` | BullMQ retry count and failure quarantine threshold (default `3`) |
| `RATE_LIMIT_MAX_TOKENS`, `RATE_LIMIT_REFILL_RATE` | `dashboard`, `worker` (`queueInterface.js`) | Redis token bucket capacity & refill tokens/sec (`50`, `5`) |
| `DAMRU_REDROID_CPUS`, `DAMRU_REDROID_MEMORY` | `worker` | Resource hints forwarded to Damru environment (`2.0`, `2g`) |
| `DASHBOARD_PORT` | `dashboard` | Host port mapped to container `:3000` (default `3000`) |
| `ADMIN_USER`, `ADMIN_PASS` | `dashboard` (`server.js`) | Dashboard login credentials |
| `JWT_SECRET` | `dashboard` (`server.js`) | Secret for signing 24h JWT tokens |

> **Optional runtime overrides:** `RATE_LIMIT_TIMEOUT_MS` (default `30000`), `JOB_TIMEOUT_MS` (defaults to `LEASE_TIMEOUT_MINUTES * 60s - 15s`, min `30s`), and `WATCH_DURATION_MS` (default `240000`).

---

## Docker Container Build & Startup

### 1. Images & Contexts
- **Worker image** ([`Dockerfile.worker`](../Dockerfile.worker)): Based on `ubuntu:24.04`. Installs system tools (`adb`, `docker.io`, `iptables`, `jq`, `python3.12`), creates `/opt/damru-venv`, installs [`requirements.txt`](../requirements.txt) + `git+https://github.com/akwin1234/damru.git`, and runs `npm ci --omit=production` using [`package-lock.json`](../package-lock.json).
- **Dashboard image** ([`dashboard/Dockerfile`](../dashboard/Dockerfile)): Based on `node:20-alpine`. Uses repo root `.` as build context (`docker-compose.yml`), installs [`dashboard/package.json`](../dashboard/package.json) + [`dashboard/package-lock.json`](../dashboard/package-lock.json), and bundles `dashboard/` alongside [`infrastructure/queueInterface.js`](../infrastructure/queueInterface.js).

### 2. Boot Order & Healthchecks
`docker-compose.yml` enforces startup ordering with `condition: service_healthy`:
- `postgres` checks `pg_isready -U postgres -d titanforge` and initializes `/docker-entrypoint-initdb.d/` on fresh `pg_data` volumes (`01-create-worker-role.sh`, followed by `02-schema.sql` mounted from `infrastructure/schema.sql`).
- `redis` checks `redis-cli -a "$REDIS_PASSWORD" ping`.
- `dashboard` exposes `GET /health` (`:3000`) and waits for both `postgres` and `redis`.
- `worker` exposes `GET /health` (`:8080`) and waits for both `postgres` and `redis`.
- `reaper` and `alerts` reuse `titan-worker:latest` with explicit `entrypoint` overrides and wait for `postgres`.

### 3. Common Commands

```bash
# Build and start all 6 services in the background
docker compose up -d --build

# View service health and logs
docker compose ps
docker compose logs -f worker dashboard reaper alerts

# Re-apply schema manually if pg_data already existed before schema mount
docker compose exec -T postgres psql -U postgres -d titanforge < infrastructure/schema.sql

# Seed 60 profiles (safe to re-run; skips conflicts)
docker compose run --rm --entrypoint node worker infrastructure/initDb.js

# Check Damru runtime readiness
docker compose exec worker python3 -m damru check preflight

# Dispatch a test job via CLI
docker compose run --rm --entrypoint node worker infrastructure/dispatch_sample.js \
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ" US-EAST

# Stop and remove containers (preserve pg_data & damru_data volumes)
docker compose down
```

---

## Media Normalization (`scripts/normalize_media.sh`)

[`scripts/normalize_media.sh`](../scripts/normalize_media.sh) prepares optional replay/upload media clips in `./media` (or a custom directory argument):
- Lowercases filenames and strips special characters.
- Re-encodes video files (`mp4`, `webm`, `mkv`, `mov`, `avi`) to H.264/AAC `.mp4` with `-map_metadata -1` and `+faststart` when `ffmpeg` is installed.
- Strips EXIF/metadata from images (`jpg`, `jpeg`, `png`, `gif`, `webp`) via `exiftool` into `<TARGET_DIR>/.normalized`.

```bash
bash scripts/normalize_media.sh ./media
```

---

## Troubleshooting

- **Windows `permission denied` on `npipe:////./pipe/dockerDesktopLinuxEngine`:** Ensure Docker Desktop is running and your Windows account belongs to the local `docker-users` group (or run from an authorized/elevated terminal session).
- **`No idle profile available in region ...`:** Run `initDb.js` to populate `automation_profiles`, or reset quarantined profiles from the [Dashboard](./DASHBOARD_AND_API.md).
- **Dashboard `500` on `POST /api/dispatch` after code changes:** Rebuild the dashboard image (`docker compose build dashboard`) so `infrastructure/queueInterface.js` and `dashboard/package.json` updates are baked in.

---

**Related:** [← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md)
