import asyncio
import json
import os
import sys

# Add parent dir to path so we can import sibling modules
sys.path.insert(0, os.path.dirname(__file__))

from damru import AsyncDamru
from damru_config import resolve_device_profile
from session_manager import restore_cookies, save_cookies
from behavior_engine import execute_human_behavior


REQUIRED_ENV = (
    'PROFILE_ID',
    'PROXY_HOST',
    'PROXY_PORT',
    'VIDEO_URL',
    'DATABASE_URL',
    'MASTER_ENCRYPTION_KEY',
)


def _require_env() -> dict[str, str]:
    missing = [name for name in REQUIRED_ENV if not os.environ.get(name)]
    if missing:
        raise RuntimeError(f"Missing required environment variables: {', '.join(missing)}")
    return {name: os.environ[name] for name in REQUIRED_ENV}


async def run() -> None:
    cfg = _require_env()
    profile_id = cfg['PROFILE_ID']
    proxy_user = os.environ.get('PROXY_USER', '')
    proxy_pass = os.environ.get('PROXY_PASS', '')
    auth = f"{proxy_user}:{proxy_pass}@" if proxy_user else ""
    proxy = f"socks5://{auth}{cfg['PROXY_HOST']}:{cfg['PROXY_PORT']}"

    requested_device = os.environ.get('DAMRU_DEVICE', 'random')
    device_name, device_overrides = resolve_device_profile(requested_device)
    watch_duration_ms = int(os.environ.get('WATCH_DURATION_MS', '240000'))

    async with AsyncDamru(
        device=device_name,
        proxy=proxy,
        headless=True,
        device_overrides=device_overrides,
    ) as browser:
        page = await browser.new_page()

        await restore_cookies(
            page,
            cfg['DATABASE_URL'],
            cfg['MASTER_ENCRYPTION_KEY'],
            profile_id,
        )

        await page.goto("https://www.youtube.com", wait_until="domcontentloaded", timeout=30_000)
        await page.wait_for_timeout(2000)

        # Verify login state
        is_logged_in = await page.evaluate(
            "() => !!document.querySelector('button#avatar-btn') && "
            "!document.body.innerText.includes('Sign in')"
        )
        if not is_logged_in:
            raise RuntimeError("Profile not logged in — aborting")

        await page.goto(cfg['VIDEO_URL'], wait_until="domcontentloaded", timeout=30_000)
        await page.wait_for_selector("video", timeout=20_000)
        await page.evaluate("() => document.querySelector('video')?.play()")

        watch_time = await execute_human_behavior(page, watch_duration_ms)

        await save_cookies(
            page,
            cfg['DATABASE_URL'],
            cfg['MASTER_ENCRYPTION_KEY'],
            profile_id,
        )

        print(json.dumps({
            "success": True,
            "profile_id": profile_id,
            "device": device_name,
            "watch_time": watch_time,
        }))


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except Exception as exc:
        print(f"[DAMRU_WORKER] Fatal: {exc}", file=sys.stderr)
        sys.exit(1)
