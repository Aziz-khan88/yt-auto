# TITAN-X v7.0

Distributed browser automation platform — **BullMQ + Redis + PostgreSQL + Damru + Express JWT Dashboard**.

---

## Documentation Index

All documentation files in this repository are interconnected:

| Document | Focus |
|---|---|
| [README.md](./README.md) | Overview, quick start, service map, and documentation index |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | End-to-end workflow, job lifecycle, lease state machine, and container topology |
| [docs/SETUP_AND_OPERATIONS.md](./docs/SETUP_AND_OPERATIONS.md) | Environment setup, Docker Compose operations, seeding, media normalization, and troubleshooting |
| [docs/DATABASE.md](./docs/DATABASE.md) | PostgreSQL roles, `schema.sql` tables, indexes, quarantine trigger, and `initDb.js` seeding |
| [docs/INFRASTRUCTURE.md](./docs/INFRASTRUCTURE.md) | BullMQ rate limiter, worker pool, sandboxed job processor, zombie reaper, and Discord alerts |
| [docs/DAMRU_ENGINE.md](./docs/DAMRU_ENGINE.md) | Python `damru_engine` worker, 15 device profiles, AES-256-GCM cookie store, and behavior engine |
| [docs/DASHBOARD_AND_API.md](./docs/DASHBOARD_AND_API.md) | Express REST API, JWT authentication, WebSocket live updates, Prometheus metrics, and UI |
| [docs/TESTING_AND_SECURITY.md](./docs/TESTING_AND_SECURITY.md) | Unit test suites, verification commands, and security hardening controls |

---

## Quick Start

```bash
cp .env.example .env
# Fill in all secrets in .env (PostgreSQL, Redis, MASTER_ENCRYPTION_KEY, JWT_SECRET, ADMIN_PASS, proxy)

docker compose up -d --build

# (Only needed if reusing an existing pg_data volume without schema)
docker compose exec -T postgres psql -U postgres -d titanforge < infrastructure/schema.sql

# Seed 60 automation profiles across US-EAST, US-WEST, and EU-WEST
docker compose run --rm --entrypoint node worker infrastructure/initDb.js

# Verify Damru inside the worker container
docker compose exec worker python3 -m damru check preflight

# Open dashboard
open http://localhost:3000
```

## Services

| Service | Container | Description | Docs |
|---|---|---|---|
| `postgres` | `titan_postgres` | Profile store, leases, audit logs, `LISTEN/NOTIFY` | [DATABASE.md](./docs/DATABASE.md) |
| `redis` | `titan_redis` | BullMQ `titan_jobs` queue + Lua token-bucket rate limiter | [INFRASTRUCTURE.md](./docs/INFRASTRUCTURE.md) |
| `dashboard` | `titan_dashboard` | Express REST API, JWT auth, WebSocket snapshots (`:3000`) | [DASHBOARD_AND_API.md](./docs/DASHBOARD_AND_API.md) |
| `worker` | — | Node.js BullMQ worker pool (`:8080/health`) spawning Python Damru | [INFRASTRUCTURE.md](./docs/INFRASTRUCTURE.md), [DAMRU_ENGINE.md](./docs/DAMRU_ENGINE.md) |
| `reaper` | `titan_reaper` | Expired & orphaned lease cleanup daemon | [INFRASTRUCTURE.md](./docs/INFRASTRUCTURE.md) |
| `alerts` | `titan_alerts` | PostgreSQL `quarantine_event` listener → Discord webhook | [INFRASTRUCTURE.md](./docs/INFRASTRUCTURE.md) |

## Manual Dispatch & Testing

```bash
# Dispatch a job from CLI inside the worker container
docker compose run --rm --entrypoint node worker infrastructure/dispatch_sample.js \
  "https://www.youtube.com/watch?v=VIDEO_ID" US-EAST

# Run local Node & Python unit tests
npm test
python -B -m unittest discover -s tests -v
```

---

**Next:** [Architecture Overview →](./docs/ARCHITECTURE.md) | [Setup & Operations →](./docs/SETUP_AND_OPERATIONS.md)
"# yt-auto" 
