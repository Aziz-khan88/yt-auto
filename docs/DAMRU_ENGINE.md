# Python Damru Automation Engine

[← Home](../README.md) · [Architecture](./ARCHITECTURE.md) · [Setup & Operations](./SETUP_AND_OPERATIONS.md) · [Database](./DATABASE.md) · [Infrastructure](./INFRASTRUCTURE.md) · [Dashboard & API](./DASHBOARD_AND_API.md) · [Testing & Security](./TESTING_AND_SECURITY.md)

---

The Python worker layer in [`damru_engine/`](../damru_engine) runs inside `/opt/damru-venv` (installed by [`Dockerfile.worker`](../Dockerfile.worker) with [`requirements.txt`](../requirements.txt) and `damru`) and is invoked per job by [`jobProcessor.js`](../infrastructure/jobProcessor.js).

## Modules

### 1. [`damru_worker.py`](../damru_engine/damru_worker.py)
Entrypoint executed as `python3 damru_engine/damru_worker.py`:
1. Validates required environment variables (`PROFILE_ID`, `PROXY_HOST`, `PROXY_PORT`, `VIDEO_URL`, `DATABASE_URL`, `MASTER_ENCRYPTION_KEY`) via `_require_env()`.
2. Builds the `socks5://[user:pass@]host:port` proxy URL and resolves `DAMRU_DEVICE` via `resolve_device_profile()`.
3. Launches `AsyncDamru(device=device_name, proxy=proxy, headless=True, device_overrides=device_overrides)` and opens a page.
4. Calls `restore_cookies()` to inject saved session cookies from PostgreSQL.
5. Navigates to `https://www.youtube.com` (`wait_until="domcontentloaded"`, `timeout=30_000`) and verifies logged-in state (`button#avatar-btn` present and no `'Sign in'` prompt); aborts with exit code `1` if not logged in.
6. Navigates to `VIDEO_URL`, waits for `<video>`, triggers `.play()`, runs `execute_human_behavior(page, WATCH_DURATION_MS)` (default `240000` ms), persists updated cookies via `save_cookies()`, and prints JSON to stdout:
   ```json
   {"success": true, "profile_id": "...", "device": "...", "watch_time": 240.1}
   ```

### 2. [`damru_config.py`](../damru_engine/damru_config.py)
Registry of **15 Android 14 device profiles** (`DEVICE_REGISTRY`), specifying `model`, `manufacturer`, `brand`, `android`, `build_id`, `screen` (`width`, `height`, `dpi`), `user_agent`, `cpu_abi`, and `gpu`:
- `samsung_galaxy_s24`, `samsung_galaxy_s23_ultra`, `samsung_galaxy_a54`
- `google_pixel_8`, `google_pixel_8_pro`, `google_pixel_7a`
- `oneplus_12`, `oneplus_11`
- `xiaomi_14`, `xiaomi_13t_pro`
- `oppo_find_x7`, `vivo_x100`, `motorola_edge_50_pro`, `sony_xperia_1_vi`, `nothing_phone_2`

Public helpers:
- `list_devices() -> list[str]`
- `resolve_device_profile(name: str) -> tuple[str, dict[str, Any]]` (resolves `'random'` to a concrete key + dict)
- `get_device_profile(name: str) -> dict[str, Any]`
- `get_user_agent(name: str) -> str`
- `get_screen(name: str) -> dict[str, int]`

### 3. [`session_manager.py`](../damru_engine/session_manager.py)
Handles AES-256-GCM cookie encryption and PostgreSQL persistence (`automation_profiles.session_cookies`):
- **Ciphertext format:** `<iv_hex>:<tag_hex>:<ciphertext_hex>`.
- **`encrypt(plain, key_hex)`:** Validates a 32-byte (64 hex char) key and encrypts UTF-8 JSON using a 12-byte random IV (`os.urandom(12)`).
- **`decrypt(text, key_hex)`:** Supports both 12-byte and legacy 16-byte IVs and raises `ValueError` on malformed inputs.
- **`restore_cookies(page, dsn, key, pid)` / `save_cookies(page, dsn, key, pid)`:** Runs synchronous `psycopg2` queries off the asyncio event loop via `asyncio.to_thread`. Corrupted or undecryptable cookie strings log a warning to `stderr` instead of crashing context setup.

### 4. [`behavior_engine.py`](../damru_engine/behavior_engine.py)
Simulates organic watch behavior via `execute_human_behavior(page, duration_ms) -> float` (returning elapsed seconds):
- Weighted state machine (`PAUSE` 30%, `SCROLL` 30%, `HOVER` 30%, `COMMENT` 10% gated by `random.random() < 0.08`).
- Uses stdlib `random.gauss()` (eliminating `log(0)` domain errors), parameterized `page.evaluate` scroll calls, short click timeouts (`5000` ms), and desktop + mobile YouTube card selectors (`ytd-rich-item-renderer, ytm-rich-item-renderer, ytd-compact-video-renderer`).

---

**Related:** [← Infrastructure](./INFRASTRUCTURE.md) · [Database](./DATABASE.md) · [Dashboard & API →](./DASHBOARD_AND_API.md) · [Testing & Security →](./TESTING_AND_SECURITY.md)
