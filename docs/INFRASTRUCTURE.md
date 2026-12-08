# Infrastructure, Queueing & Daemons

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Database](./DATABASE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Dashboard & API](./DASHBOARD_AND_API.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

All Node.js runtime services live in [`infrastructure/`](../infrastructure) and share configuration via `.env` / environment variables.

## 1. Queue Interface & Rate Limiter ([`queueInterface.js`](../infrastructure/queueInterface.js))

- Connects to Redis (`ioredis`) and manages the BullMQ `titan_jobs` queue (`Queue('titan_jobs')`).
- **`dispatchJob(payload)`**:
  - Executes a Redis Lua token-bucket script against keys `rate:tokens` and `rate:last` using `RATE_LIMIT_MAX_TOKENS` (`50`) and `RATE_LIMIT_REFILL_RATE` (`5` tokens/sec).
  - Backs off exponentially (`1s` → `10s`) up to `RATE_LIMIT_TIMEOUT_MS` (`30000` ms) if the bucket is empty, throwing an error instead of hanging indefinitely.
  - Enqueues `watch_video` jobs with `attempts: MAX_RETRY_ATTEMPTS` (`3`), exponential backoff (`5000` ms), `removeOnComplete: { age: 3600, count: 1000 }`, and `removeOnFail: { age: 86400, count: 5000 }`.
- **`closeQueue()`**: Gracefully closes both the BullMQ `Queue` and `ioredis` connection (used by [`dispatch_sample.js`](../infrastructure/dispatch_sample.js) and [`dashboard/server.js`](../dashboard/server.js) on shutdown).

## 2. Worker Pool ([`workerPool.js`](../infrastructure/workerPool.js))

- Starts a BullMQ `Worker('titan_jobs', path.join(__dirname, 'jobProcessor.js'), { concurrency: WORKER_CONCURRENCY })`.
- Runs `jobProcessor.js` as a **sandboxed processor** in forked child processes.
- Exposes an HTTP healthcheck server on port `8080` returning `200 {"status":"ok"}` (polled by Docker healthcheck).
- Handles `SIGTERM` and `SIGINT` by closing the BullMQ worker and HTTP health server cleanly.

## 3. Sandboxed Job Processor ([`jobProcessor.js`](../infrastructure/jobProcessor.js))

Implemented via `createProcessor({ pool, spawnFn })` for both runtime execution and unit testing:

1. **`acquireLease(pool, jobId, region, leaseTimeoutMinutes)`**:
   - Marks any stale `'processing'` lease for the same `jobId` as `'failed'` (preventing `idx_active_job_lease` collisions after hard crashes).
   - Claims the oldest `idle` profile in `region` using `FOR UPDATE SKIP LOCKED`, sets `current_status = 'leased'` and `lease_expires_at`, and inserts a `job_profile_leases` row.
   - Always releases the PG client in `finally`.
2. **`runDamruWorker(spawnFn, env, timeoutMs)`**:
   - Spawns `python3 damru_engine/damru_worker.py` with `JOB_ID`, `PROFILE_ID`, proxy credentials, `TIMEZONE_ID`, `LOCALE_ID`, `VIDEO_URL`, `WATCH_DURATION_MS`, `DAMRU_DEVICE`, `MASTER_ENCRYPTION_KEY`, and `DATABASE_URL`.
   - Enforces a process timeout (`JOB_TIMEOUT_MS` or `(LEASE_TIMEOUT_MINUTES * 60 - 15) * 1000`, minimum `30s`): sends `SIGTERM`, followed by `SIGKILL` after 5 seconds.
   - `parseWorkerOutput(stdout)` scans from the last non-empty line backward for the final JSON object so stray library logs on stdout do not break parsing.
3. **`completeLease(...)` / `failLease(...)`**:
   - Each uses its own scoped PG client with `BEGIN`/`COMMIT`/`ROLLBACK` and `finally { client.release(); }`.
   - On success: resets `failure_count = 0`, `current_status = 'idle'`, `lease_expires_at = NULL`, updates `last_used_at`, marks lease `'completed'`, and logs `Watch time: <n>s`.
   - On failure: clears `lease_expires_at = NULL`, increments `failure_count`, transitions `current_status` to `'quarantine'` (with `account_quarantine_reason`) if `failure_count + 1 >= MAX_RETRY_ATTEMPTS`, marks lease `'failed'`, and writes an error entry to `framework_audit_logs`.

## 4. Zombie Lease Reaper ([`reaper.js`](../infrastructure/reaper.js))

Runs continuously on `REAPER_INTERVAL_SECONDS` (default `60`s) with an `isReaping` overlap guard:
- Acquires transaction-scoped `pg_advisory_xact_lock(112233)` so multiple reaper instances cannot collide.
- Finds profiles where `p.current_status = 'leased'` and `l.execution_state = 'processing'` whose `lease_expires_at < NOW()` or `leased_at < NOW() - LEASE_TIMEOUT_MINUTES`.
- Increments `failure_count`, clears `lease_expires_at = NULL`, transitions to `'quarantine'` at `MAX_RETRY_ATTEMPTS` (else `'idle'`), marks matching and orphaned leases `'zombie_reaped'`, and inserts error entries into `framework_audit_logs`.
- Closes interval and PG pool on `SIGTERM`/`SIGINT`.

## 5. Quarantine Alert Daemon ([`alertDaemon.js`](../infrastructure/alertDaemon.js))

- Maintains a dedicated `pg.Client` listening on `LISTEN quarantine_event`.
- Deduplicates reconnect attempts (`cleanupClient()` + single `reconnectTimer` with exponential backoff from `1s` up to `30s`) so simultaneous `error` and `end` events never leak duplicate connections.
- Sends a Discord webhook embed (`TITAN Guard`) via `https.request` with a 10-second socket timeout when `DISCORD_WEBHOOK_URL` is configured.

## 6. CLI Sample Dispatcher ([`dispatch_sample.js`](../infrastructure/dispatch_sample.js))

Convenience script to enqueue a `watch_video` job from the terminal (`npm run dispatch`) and cleanly close Redis via `closeQueue()`.

---

**Related:** [← Database](./DATABASE.md) · [Damru Engine →](./DAMRU_ENGINE.md) · [Dashboard & API →](./DASHBOARD_AND_API.md) · [Testing & Security →](./TESTING_AND_SECURITY.md)
