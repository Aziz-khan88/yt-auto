# Testing & Security

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Damru Engine](./DAMRU_ENGINE.md) · [Dashboard & API](./DASHBOARD_AND_API.md)

---

## Automated Tests

Unit tests use built-in standard-library runners with zero external test dependencies:

### Node.js Test Suite (`npm test`)
Runs `node --test tests/*.test.js` ([`package.json`](../package.json)):
- **[`tests/jobProcessor.test.js`](../tests/jobProcessor.test.js)**
  - Verifies `parseWorkerOutput()` handles noisy stdout preceding JSON.
  - Verifies `createProcessor()` with mocked `pg` pool and `spawnFn`: releases each PG client exactly once on success and logs reported `watch_time`.
  - Verifies failure path releases clients once, clears `lease_expires_at`, and transitions profiles to `'quarantine'` at threshold.
- **[`tests/dashboardValidation.test.js`](../tests/dashboardValidation.test.js)**
  - Tests `timingSafeCompare()`, `parseLogsLimit()` (invalid, negative, zero, clamped max `500`), and `validateDispatchPayload()` (`http:`/`https:` URL check and `US-EAST`/`US-WEST`/`EU-WEST` region allowlist).

### Python Test Suite (`tests/test_damru_engine.py`)
Runs `python -B -m unittest discover -s tests -v`:
- **`TestDamruConfig`:** Registry completeness, `resolve_device_profile('random')` key resolution, and `KeyError` on unknown device names.
- **`TestBehaviorEngine`:** `_gauss` sampling and `execute_human_behavior()` async execution with a mocked Playwright `page`.
- **`TestSessionManager`:** Real AES-256-GCM encrypt/decrypt roundtrip (12-byte IV, 16-byte tag) via `cryptography` and invalid key length rejection.

### Syntax & Compose Checks
```bash
# Node syntax check across all JS files
node --check infrastructure/jobProcessor.js dashboard/server.js

# Python AST check
python -B -c "import ast, glob; [ast.parse(open(f, encoding='utf-8').read(), f) for f in glob.glob('damru_engine/*.py') + glob.glob('tests/*.py')]"

# Docker Compose schema validation
docker compose --env-file .env.example config -q
```

---

## Security Controls & Operational Notes

| Area | Control Implemented | Location |
|---|---|---|
| **Credential Storage** | `google_password` and `session_cookies` encrypted at rest with AES-256-GCM (`iv:tag:ct`); stripped from `GET /api/profiles*` responses | [`initDb.js`](../infrastructure/initDb.js), [`session_manager.py`](../damru_engine/session_manager.py), [`server.js`](../dashboard/server.js) |
| **Database Least Privilege** | Application services connect as `cluster_worker` (non-superuser), with table grants scoped to `public` tables and SQL-injection-safe role provisioning | [`01-create-worker-role.sh`](../migrations/01-create-worker-role.sh), [`schema.sql`](../infrastructure/schema.sql) |
| **Authentication** | SHA-256 + `crypto.timingSafeEqual` login check, 24h JWT bearer middleware, and WebSocket upgrade verification | [`server.js`](../dashboard/server.js) |
| **Input Validation** | `POST /api/dispatch` validates URL protocol (`http:`/`https:`) and region allowlist; `GET /api/logs` clamps `limit` | [`server.js`](../dashboard/server.js) |
| **XSS Prevention** | Full HTML/quote escaping (`esc()`) and `data-*` delegated event listeners instead of inline `onclick` strings | [`index.html`](../dashboard/public/index.html) |
| **Error Leakage** | Internal 500 errors logged server-side only; clients receive generic `'Internal server error'` | [`server.js`](../dashboard/server.js) |
| **Container Privileges** | `worker` mounts `/var/run/docker.sock` and sets `privileged: true` for Damru/Redroid Android containers — isolate worker hosts accordingly | [`docker-compose.yml`](../docker-compose.yml) |

---

**Related:** [← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Dashboard & API](./DASHBOARD_AND_API.md)
