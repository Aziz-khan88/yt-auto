# System Architecture & Workflow

[← Home](../README.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Dashboard & API](./DASHBOARD_AND_API.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

## High-Level Topology

TITAN-X coordinates distributed Android-fingerprinted browser sessions across six Docker Compose services on the shared `titan_net` bridge network (`docker-compose.yml`):

```mermaid
flowchart LR
    UI["Dashboard UI (index.html)"] -->|"HTTP REST + WS /ws?token="| Dash["dashboard (server.js :3000)"]
    CLI["dispatch_sample.js"] -->|dispatchJob| QI["queueInterface.js (Lua token bucket)"]
    Dash -->|"/api/dispatch"| QI
    QI -->|"BullMQ: titan_jobs"| Redis[("redis :6379")]
    Redis -->|"BullMQ Worker"| WP["workerPool.js (:8080/health)"]
    WP -->|"Sandboxed fork"| JP["jobProcessor.js"]
    JP -->|"FOR UPDATE SKIP LOCKED"| PG[("postgres :5432")]
    JP -->|"spawn python3"| DW["damru_worker.py"]
    DW -->|"restore/save AES-GCM cookies"| PG
    Reaper["reaper.js"] -->|"reap expired leases"| PG
    PG -->|"NOTIFY quarantine_event"| Alerts["alertDaemon.js"]
    PG -->|"NOTIFY quarantine_event"| Dash
    Alerts -->|"HTTPS POST embed"| Discord["Discord Webhook"]
```

---

## End-to-End Job Lifecycle

1. **Enqueue & Rate Limit** ([`infrastructure/queueInterface.js`](../infrastructure/queueInterface.js))
   - Callers enter via `POST /api/dispatch` ([Dashboard API](./DASHBOARD_AND_API.md#post-apidispatch)) or [`infrastructure/dispatch_sample.js`](../infrastructure/dispatch_sample.js).
   - `dispatchJob()` runs an atomic Redis Lua token-bucket script (`rate:tokens`, `rate:last`) with exponential backoff up to `RATE_LIMIT_TIMEOUT_MS` (default `30000` ms).
   - Once a token is granted, BullMQ adds a `watch_video` job to the `titan_jobs` queue with retry attempts (`MAX_RETRY_ATTEMPTS`, default `3`) and exponential backoff (`5000` ms).

2. **Profile Lease Acquisition** ([`infrastructure/jobProcessor.js`](../infrastructure/jobProcessor.js))
   - [`workerPool.js`](../infrastructure/workerPool.js) runs `jobProcessor.js` in BullMQ sandboxed worker processes (`WORKER_CONCURRENCY`, default `5`).
   - `acquireLease()` opens a PostgreSQL transaction, clears any leftover `'processing'` lease for the same `job.id`, and atomically claims one `idle` profile in the requested `proxy_region` (ordered by `last_used_at NULLS FIRST`) using `FOR UPDATE SKIP LOCKED`.
   - The profile transitions to `current_status = 'leased'` with `lease_expires_at = NOW() + LEASE_TIMEOUT_MINUTES`, and a `job_profile_leases` row is inserted in state `'processing'`.

3. **Browser Execution** ([`damru_engine/damru_worker.py`](../damru_engine/damru_worker.py))
   - `jobProcessor.js` spawns `python3 damru_engine/damru_worker.py` with profile-specific proxy, device, timezone, locale, and watch-duration environment variables, guarded by a child-process timeout (`JOB_TIMEOUT_MS` or `LEASE_TIMEOUT_MINUTES * 60s - 15s`).
   - `damru_worker.py` resolves the device fingerprint ([`damru_config.py`](../damru_engine/damru_config.py)), restores encrypted cookies ([`session_manager.py`](../damru_engine/session_manager.py)), checks YouTube login state, navigates to `VIDEO_URL`, plays `<video>`, runs [`behavior_engine.py`](../damru_engine/behavior_engine.py), saves updated cookies back to PostgreSQL, and prints JSON `{ success, profile_id, device, watch_time }`.

4. **Lease Completion, Failure & Quarantine**
   - **On success:** `completeLease()` resets `current_status = 'idle'`, `failure_count = 0`, `lease_expires_at = NULL`, updates `last_used_at = NOW()`, marks the lease `'completed'`, and writes an entry to `framework_audit_logs`.
   - **On failure:** `failLease()` clears `lease_expires_at = NULL`, increments `failure_count`, transitions `current_status` to `'quarantine'` when `failure_count + 1 >= MAX_RETRY_ATTEMPTS` (default `3`), marks the lease `'failed'`, and logs the error.
   - **On worker crash / hang:** [`reaper.js`](../infrastructure/reaper.js) runs on `REAPER_INTERVAL_SECONDS` (default `60`s) under advisory lock `pg_advisory_xact_lock(112233)`, reaps expired leases to `'zombie_reaped'`, increments `failure_count` (quarantining at threshold), and records audit logs.

5. **Quarantine Notifications**
   - Updating `automation_profiles.current_status` to `'quarantine'` fires the PostgreSQL trigger `trg_quarantine` ([Database](./DATABASE.md#triggers--notifications)), emitting `NOTIFY quarantine_event`.
   - Both [`alertDaemon.js`](../infrastructure/alertDaemon.js) (sending a Discord webhook embed) and [`dashboard/server.js`](../dashboard/server.js) (broadcasting WebSocket `{ type: 'quarantine' }` and refreshing snapshots) react immediately.

---

## Profile & Lease State Machine

```mermaid
stateDiagram-v2
    [*] --> idle: initDb.js / Dashboard Reset
    idle --> leased: acquireLease() (FOR UPDATE SKIP LOCKED)
    leased --> idle: completeLease() OR failLease() (< max failures) OR reaper (< max failures)
    leased --> quarantine: failLease() (>= max failures) OR reaper (>= max failures)
    idle --> quarantine: Dashboard POST /api/profiles/:id/quarantine
    quarantine --> idle: Dashboard POST /api/profiles/:id/reset
```

---

## Connected Documentation

- **Setup & Containers:** [SETUP_AND_OPERATIONS.md](./SETUP_AND_OPERATIONS.md)
- **PostgreSQL Schema & Seeding:** [DATABASE.md](./DATABASE.md)
- **Node.js Queue & Daemons:** [INFRASTRUCTURE.md](./INFRASTRUCTURE.md)
- **Python Damru Worker:** [DAMRU_ENGINE.md](./DAMRU_ENGINE.md)
- **Express API & Dashboard UI:** [DASHBOARD_AND_API.md](./DASHBOARD_AND_API.md)
- **Tests & Security Controls:** [TESTING_AND_SECURITY.md](./TESTING_AND_SECURITY.md)
