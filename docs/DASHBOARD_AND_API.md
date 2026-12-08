# Dashboard Backend, API & Frontend

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

The control panel consists of [`dashboard/server.js`](../dashboard/server.js) (Express + `ws` + `pg` + `ioredis`) and the single-page UI in [`dashboard/public/index.html`](../dashboard/public/index.html).

## Authentication

- **`POST /api/auth/login`** (public): Compares `username` and `password` against `ADMIN_USER` and `ADMIN_PASS` using SHA-256 digests + `crypto.timingSafeEqual` (`timingSafeCompare`), returning a 24-hour signed JWT (`{ token, expiresIn: '24h' }`).
- **REST Protection:** All `/api/*` routes below `/api/auth/login` require `Authorization: Bearer <jwt>` (`authMiddleware`).
- **WebSocket Protection:** Upgrade requests authenticate `?token=<jwt>` on HTTP upgrade (`401 Unauthorized` on failure).
- **Frontend JWT Handling:** [`index.html`](../dashboard/public/index.html) stores the token in `localStorage` (`titan_jwt`), decodes base64url payloads safely (`-`/`_` normalization), and auto-logs out on expiry or `401`.

---

## HTTP Endpoints

| Method & Path | Auth | Description |
|---|---|---|
| `GET /health` | Public | Container healthcheck (`{ status: 'ok', ts }`) |
| `POST /api/auth/login` | Public | Issues 24h JWT for `ADMIN_USER` / `ADMIN_PASS` |
| `GET /api/stats` | JWT | Profile counts grouped by `idle`, `leased`, `quarantine` |
| `GET /api/queue` | JWT | BullMQ Redis depths (`waiting`, `active`, `delayed`, `failed`) |
| `GET /api/profiles` | JWT | Lists all profiles (excluding `session_cookies` and `google_password`) |
| `GET /api/profiles/:id` | JWT | Single profile detail (strips `session_cookies` and `google_password`) |
| `POST /api/profiles/:id/reset` | JWT | Resets `failure_count = 0`, `current_status = 'idle'`, clears lease/reason, logs audit & broadcasts |
| `POST /api/profiles/:id/quarantine` | JWT | Sets `current_status = 'quarantine'` with optional `reason` (max 500 chars), triggers `trg_quarantine` |
| `DELETE /api/profiles/:id` | JWT | Deletes profile (cascades leases), logs audit & broadcasts `profile_deleted` |
| `GET /api/logs?limit=100` | JWT | Recent `framework_audit_logs` (`parseLogsLimit` clamps positive integers to `[1, 500]`, default `100`) |
| `POST /api/dispatch` | JWT | Validates `video_url` (`http:`/`https:`) and `region` (`US-EAST`, `US-WEST`, `EU-WEST`), enqueues via [`queueInterface.js`](../infrastructure/queueInterface.js) |
| `GET /api/metrics` | JWT | Prometheus text exposition (`titan_profiles_*`, `titan_queue_*`, `titan_leases_*`) |

---

## WebSocket Protocol (`/ws?token=<jwt>`)

- **Snapshot Broadcast:** Server runs a single shared 4-second interval (`pushSnapshot()`) querying stats, queue depths, and profiles once for all connected clients, emitting `{ type: 'snapshot', data: { stats, queue, profiles }, ts }`.
- **Event Pushes:**
  - `quarantine`: Immediate push from PostgreSQL `LISTEN quarantine_event` (with automatic exponential-backoff reconnect if Postgres restarts).
  - `dispatch`: Emitted after `POST /api/dispatch` queues a job.
  - `profile_updated` / `profile_deleted`: Emitted after reset, quarantine, or delete actions.

---

## Frontend Architecture ([`dashboard/public/index.html`](../dashboard/public/index.html))

- **Live Updates:** Consumes `stats`, `queue`, and `profiles` directly from WebSocket `snapshot` messages (avoiding redundant `/api/queue` polling), and polls `/api/logs` every 8 seconds while logged in.
- **Safe Rendering:** Escapes all dynamic text including `'`, `"`, `&`, `<`, `>` (`esc()`), uses `data-action` / `data-id` attributes with a single delegated click handler on `#profiles-body` (no inline `onclick` interpolation), and encodes profile IDs with `encodeURIComponent()`.
- **Clean Lifecycle:** `logout()` clears polling intervals, pending WebSocket reconnect timers, and active WebSocket connections.

---

**Related:** [← Damru Engine](./DAMRU_ENGINE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Database](./DATABASE.md) · [Testing & Security →](./TESTING_AND_SECURITY.md)
