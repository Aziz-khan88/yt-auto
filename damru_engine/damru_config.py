"""
damru_config.py — TITAN-X Damru Device Profile Registry

Defines every supported Android 14 device fingerprint that Damru
can emulate. Each profile controls screen resolution, DPI, user-agent
string, build properties, and locale/timezone defaults.

Import this module anywhere you need a device config dict:
    from damru_config import get_device_profile, list_devices
"""

from __future__ import annotations
import random
from typing import Any

# ── Device registry ────────────────────────────────────────────────────────
# Keys match the `damru_device_profile` column in automation_profiles.
# Values are forwarded directly to AsyncDamru(device_overrides=...).

DEVICE_REGISTRY: dict[str, dict[str, Any]] = {

    "samsung_galaxy_s24": {
        "model":        "SM-S921B",
        "manufacturer": "samsung",
        "brand":        "samsung",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1080, "height": 2340, "dpi": 416},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; SM-S921B Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Xclipse 940",
    },

    "samsung_galaxy_s23_ultra": {
        "model":        "SM-S918B",
        "manufacturer": "samsung",
        "brand":        "samsung",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1440, "height": 3088, "dpi": 500},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Xclipse 920",
    },

    "samsung_galaxy_a54": {
        "model":        "SM-A546B",
        "manufacturer": "samsung",
        "brand":        "samsung",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1080, "height": 2340, "dpi": 390},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; SM-A546B Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Mali-G68",
    },

    "google_pixel_8": {
        "model":        "Pixel 8",
        "manufacturer": "Google",
        "brand":        "google",
        "android":      "14",
        "build_id":     "AP1A.240405.002",
        "screen": {"width": 1080, "height": 2400, "dpi": 428},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240405.002; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G715",
    },

    "google_pixel_8_pro": {
        "model":        "Pixel 8 Pro",
        "manufacturer": "Google",
        "brand":        "google",
        "android":      "14",
        "build_id":     "AP1A.240405.002",
        "screen": {"width": 1344, "height": 2992, "dpi": 489},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/AP1A.240405.002; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G715",
    },

    "google_pixel_7a": {
        "model":        "Pixel 7a",
        "manufacturer": "Google",
        "brand":        "google",
        "android":      "14",
        "build_id":     "AP1A.240405.002",
        "screen": {"width": 1080, "height": 2400, "dpi": 429},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; Pixel 7a Build/AP1A.240405.002; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G710",
    },

    "oneplus_12": {
        "model":        "CPH2573",
        "manufacturer": "OnePlus",
        "brand":        "OnePlus",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1440, "height": 3168, "dpi": 510},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; CPH2573 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 750",
    },

    "oneplus_11": {
        "model":        "PHB110",
        "manufacturer": "OnePlus",
        "brand":        "OnePlus",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1440, "height": 3216, "dpi": 525},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; PHB110 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 740",
    },

    "xiaomi_14": {
        "model":        "24112RN68G",
        "manufacturer": "Xiaomi",
        "brand":        "Xiaomi",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1200, "height": 2670, "dpi": 460},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; 24112RN68G Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 750",
    },

    "xiaomi_13t_pro": {
        "model":        "23078PND5G",
        "manufacturer": "Xiaomi",
        "brand":        "Xiaomi",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1220, "height": 2712, "dpi": 446},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; 23078PND5G Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G715",
    },

    "oppo_find_x7": {
        "model":        "CPH2599",
        "manufacturer": "OPPO",
        "brand":        "OPPO",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1080, "height": 2412, "dpi": 450},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; CPH2599 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G720",
    },

    "vivo_x100": {
        "model":        "V2308A",
        "manufacturer": "vivo",
        "brand":        "vivo",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1260, "height": 2800, "dpi": 460},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; V2308A Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Immortalis-G720",
    },

    "motorola_edge_50_pro": {
        "model":        "XT2401-1",
        "manufacturer": "motorola",
        "brand":        "motorola",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1220, "height": 2712, "dpi": 446},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; XT2401-1 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 740",
    },

    "sony_xperia_1_vi": {
        "model":        "XQ-EC54",
        "manufacturer": "Sony",
        "brand":        "Sony",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1080, "height": 2340, "dpi": 440},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; XQ-EC54 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 750",
    },

    "nothing_phone_2": {
        "model":        "A065",
        "manufacturer": "Nothing",
        "brand":        "Nothing",
        "android":      "14",
        "build_id":     "UP1A.231005.007",
        "screen": {"width": 1080, "height": 2412, "dpi": 394},
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 14; A065 Build/UP1A.231005.007; wv) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36"
        ),
        "cpu_abi":  "arm64-v8a",
        "gpu":      "Adreno 740",
    },
}

# ── Public API ─────────────────────────────────────────────────────────────

def list_devices() -> list[str]:
    """Return all registered device profile keys."""
    return list(DEVICE_REGISTRY.keys())


def resolve_device_profile(name: str) -> tuple[str, dict[str, Any]]:
    """
    Resolve a device profile name and return (resolved_name, profile_dict).
    If 'random' is passed, picks a random registered profile key.
    """
    if name == "random":
        chosen = random.choice(list(DEVICE_REGISTRY.keys()))
        return chosen, DEVICE_REGISTRY[chosen]

    if name not in DEVICE_REGISTRY:
        raise KeyError(
            f"Unknown device profile '{name}'. "
            f"Available: {list_devices()}"
        )

    return name, DEVICE_REGISTRY[name]


def get_device_profile(name: str) -> dict[str, Any]:
    """
    Return the device config dict for a given profile name.
    Pass 'random' to get a randomly selected device.

    Raises KeyError if name is not found and not 'random'.
    """
    _, profile = resolve_device_profile(name)
    return profile


def get_user_agent(name: str) -> str:
    """Convenience helper — returns just the UA string for a device."""
    return get_device_profile(name)["user_agent"]


def get_screen(name: str) -> dict[str, int]:
    """Convenience helper — returns {'width', 'height', 'dpi'} for a device."""
    return get_device_profile(name)["screen"]
