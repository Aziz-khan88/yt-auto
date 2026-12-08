# Database Schema, Roles & Seeding

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Dashboard & API](./DASHBOARD_AND_API.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

## Initialization & Least-Privilege Role

Database setup executes in two ordered steps when Postgres starts with an empty `pg_data` volume (`docker-compose.yml`):

1. **[`migrations/01-create-worker-role.sh`](../migrations/01-create-worker-role.sh)**
   - Uses `psql -v worker_pass="$DB_WORKER_PASSWORD"` with `format('CREATE ROLE cluster_worker WITH LOGIN PASSWORD %L', :'worker_pass')` and `\gexec` to safely create the non-superuser `cluster_worker` role if missing.
2. **[`infrastructure/schema.sql`](../infrastructure/schema.sql)** (mounted at `/docker-entrypoint-initdb.d/02-schema.sql`)
   - Verifies `cluster_worker` exists before creating enum types, tables, indexes, grants, and triggers.
   - Grants `cluster_worker`:
     - `SELECT, INSERT, UPDATE, DELETE` on `automation_profiles` and `job_profile_leases`
     - `SELECT, INSERT, UPDATE` on `framework_audit_logs`
     - `USAGE, SELECT` on all sequences in `public`

---

## Schema Reference (`infrastructure/schema.sql`)

### Enums
- `public.profile_status_enum`: `'idle'`, `'leased'`, `'quarantine'`
- `public.execution_state_enum`: `'processing'`, `'completed'`, `'failed'`, `'zombie_reaped'`, `'cancelled'`

### Tables

#### 1. `public.automation_profiles`
Stores browser profiles, proxy assignment, encrypted credentials/cookies, and lease status.

| Column | Type | Notes |
|---|---|---|
| `profile_id` | `VARCHAR(50)` PK | Format `<region>-p<idx>-<hex>` |
| `proxy_region` | `VARCHAR(10)` NOT NULL | e.g. `US-EAST`, `US-WEST`, `EU-WEST` |
| `proxy_host` | `VARCHAR(255)` NOT NULL | SOCKS5 host |
| `proxy_port` | `INT` NOT NULL | SOCKS5 port (`1080`) |
| `timezone_id` | `VARCHAR(100)` | Default `'America/New_York'` |
| `locale_id` | `VARCHAR(10)` | Default `'en-US'` |
| `failure_count` | `INT` | Default `0`, `CHECK (failure_count >= 0)` |
| `current_status` | `profile_status_enum` | Default `'idle'` |
| `lease_expires_at` | `TIMESTAMPTZ` | Cleared (`NULL`) when idle or quarantined |
| `last_used_at` | `TIMESTAMPTZ` | Used for LRU profile selection (`ORDER BY last_used_at NULLS FIRST`) |
| `google_email` | `VARCHAR(255)` UNIQUE | Profile email |
| `google_password` | `VARCHAR(255)` | AES-256-GCM encrypted (`iv:tag:ct`); stripped from API responses |
| `recovery_email` | `VARCHAR(255)` | Recovery address |
| `session_cookies` | `TEXT` | AES-256-GCM encrypted cookie JSON (`iv:tag:ct`); stripped from API responses |
| `account_quarantine_reason` | `TEXT` | Populated on automatic or manual quarantine |
| `damru_device_profile` | `VARCHAR(100)` | Key in [`DEVICE_REGISTRY`](../damru_engine/damru_config.py) or `'random'` |

- **Partial Index:** `idx_profiles_leasing` on `(current_status, proxy_region, lease_expires_at) WHERE current_status = 'idle'`.

#### 2. `public.job_profile_leases`
Tracks active and historical leases linking BullMQ jobs to profiles.

| Column | Type | Notes |
|---|---|---|
| `lease_id` | `BIGSERIAL` PK | Lease identifier |
| `job_id` | `VARCHAR(100)` NOT NULL | BullMQ job ID |
| `profile_id` | `VARCHAR(50)` NOT NULL | `REFERENCES automation_profiles(profile_id) ON DELETE CASCADE` |
| `leased_at` | `TIMESTAMPTZ` | Default `NOW()` |
| `released_at` | `TIMESTAMPTZ` | Enforced by `chk_timing` (`NULL` iff `execution_state = 'processing'`) |
| `execution_state` | `execution_state_enum` | Default `'processing'` |

- **Unique Partial Indexes:**
  - `idx_active_profile_lease` on `(profile_id) WHERE execution_state = 'processing'` — prevents double-leasing a profile.
  - `idx_active_job_lease` on `(job_id) WHERE execution_state = 'processing'` — ensures at most one active lease per job ID.

#### 3. `public.framework_audit_logs`
Append-mostly event trail displayed in the Dashboard Audit Log table.

| Column | Type | Notes |
|---|---|---|
| `log_id` | `BIGSERIAL` PK | Log sequence |
| `job_id` | `VARCHAR(100)` NOT NULL | BullMQ job ID or `'dashboard'` |
| `profile_id` | `VARCHAR(50)` NOT NULL | Target profile ID |
| `timestamp` | `TIMESTAMPTZ` | Default `NOW()` |
| `event_message` | `TEXT` NOT NULL | Completion, error, zombie reap, or admin action |
| `is_error` | `BOOLEAN` | Default `FALSE` |

---

## Triggers & Notifications

`notify_quarantine()` / `trg_quarantine` fires `AFTER UPDATE ON automation_profiles`:
- Whenever `NEW.current_status = 'quarantine'` and `OLD.current_status != 'quarantine'`, Postgres executes `PERFORM pg_notify('quarantine_event', NEW.profile_id::text)`.
- Consumed concurrently by [`infrastructure/alertDaemon.js`](../infrastructure/alertDaemon.js) and [`dashboard/server.js`](../dashboard/server.js).

---

## Profile Seeding (`infrastructure/initDb.js`)

[`infrastructure/initDb.js`](../infrastructure/initDb.js) seeds 60 profiles (20 per region) across `US-EAST`, `US-WEST`, and `EU-WEST`:
- Assigns regional `timezone_id`, `locale_id`, and shuffled `proxy_host` endpoints (`secureproxy.io:1080`).
- Picks a random Android 14 device profile from the 15 registered fingerprints (matching [`damru_config.py`](../damru_engine/damru_config.py)).
- Validates `MASTER_ENCRYPTION_KEY` (64 hex chars) and encrypts generated `google_password` values using AES-256-GCM with 12-byte random IVs (`iv:tag:ciphertext`), matching [`session_manager.py`](../damru_engine/session_manager.py).
- Inserts inside a transaction with `ON CONFLICT DO NOTHING` so repeated runs are safe.

---

**Related:** [← Architecture](./ARCHITECTURE.md) · [Infrastructure →](./INFRASTRUCTURE.md) · [Damru Engine →](./DAMRU_ENGINE.md) · [Dashboard & API →](./DASHBOARD_AND_API.md)
