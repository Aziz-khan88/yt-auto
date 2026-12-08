import asyncio
import hashlib
import random
from typing import Any


def _gauss(mean: float, std: float) -> float:
    """Gaussian sample using stdlib without log(0) domain errors."""
    return random.gauss(mean, std)


STATES = ['WATCH', 'SCROLL', 'HOVER', 'PAUSE', 'SEEK', 'COMMENT']

# First-Order Markov Transition Matrices: P(S_{t+1} | S_t)
# Row order & column order both match STATES:
# [WATCH, SCROLL, HOVER, PAUSE, SEEK, COMMENT]
PERSONA_MATRICES: dict[str, dict[str, list[float]]] = {
    "passive_viewer": {
        "WATCH":   [0.78, 0.08, 0.06, 0.05, 0.03, 0.00],
        "SCROLL":  [0.55, 0.25, 0.15, 0.05, 0.00, 0.00],
        "HOVER":   [0.70, 0.15, 0.10, 0.00, 0.05, 0.00],
        "PAUSE":   [0.90, 0.05, 0.05, 0.00, 0.00, 0.00],
        "SEEK":    [0.85, 0.05, 0.05, 0.05, 0.00, 0.00],
        "COMMENT": [0.90, 0.10, 0.00, 0.00, 0.00, 0.00],
    },
    "active_scroller": {
        "WATCH":   [0.50, 0.25, 0.15, 0.04, 0.05, 0.01],
        "SCROLL":  [0.25, 0.40, 0.28, 0.05, 0.00, 0.02],
        "HOVER":   [0.40, 0.30, 0.20, 0.00, 0.08, 0.02],
        "PAUSE":   [0.80, 0.15, 0.05, 0.00, 0.00, 0.00],
        "SEEK":    [0.75, 0.15, 0.05, 0.00, 0.05, 0.00],
        "COMMENT": [0.60, 0.30, 0.10, 0.00, 0.00, 0.00],
    },
    "engaged_viewer": {
        "WATCH":   [0.62, 0.14, 0.10, 0.05, 0.05, 0.04],
        "SCROLL":  [0.30, 0.32, 0.25, 0.05, 0.00, 0.08],
        "HOVER":   [0.48, 0.22, 0.15, 0.00, 0.09, 0.06],
        "PAUSE":   [0.85, 0.10, 0.05, 0.00, 0.00, 0.00],
        "SEEK":    [0.80, 0.10, 0.00, 0.05, 0.05, 0.00],
        "COMMENT": [0.75, 0.20, 0.05, 0.00, 0.00, 0.00],
    },
}

COMMENTS = [
    "Great video!",
    "Love this.",
    "Keep it up!",
    "Awesome content.",
    "This is incredible 🔥",
    "Subscribed!",
]


def resolve_persona(profile_id: str = "", requested_persona: str = "") -> str:
    """
    Deterministically map a profile_id to a persistent behavioral persona
    unless an explicit persona is requested.
    """
    if requested_persona in PERSONA_MATRICES:
        return requested_persona
    personas = list(PERSONA_MATRICES.keys())
    if not profile_id:
        return random.choice(personas)
    digest = hashlib.sha256(profile_id.encode("utf-8")).digest()
    return personas[digest[0] % len(personas)]


def next_markov_state(current_state: str, persona: str = "engaged_viewer") -> str:
    """Sample the next behavioral state S_{t+1} given S_t and the persona matrix."""
    matrix = PERSONA_MATRICES.get(persona, PERSONA_MATRICES["engaged_viewer"])
    weights = matrix.get(current_state, matrix["WATCH"])
    return random.choices(STATES, weights=weights, k=1)[0]


async def execute_human_behavior(
    page: Any,
    duration_ms: int,
    profile_id: str = "",
    persona: str = "",
) -> float:
    """
    Simulates natural human browsing behavior for the given duration using
    a First-Order Markov Chain over behavioral states.
    Returns elapsed watch duration in seconds.
    """
    loop = asyncio.get_running_loop()
    start = loop.time() * 1000
    active_persona = resolve_persona(profile_id, persona)
    state = "WATCH"
    commented_once = False

    while loop.time() * 1000 - start < duration_ms:
        state = next_markov_state(state, active_persona)

        try:
            if state in ('WATCH', 'PAUSE'):
                remaining_s = max(0.5, (duration_ms - (loop.time() * 1000 - start)) / 1000)
                if state == 'PAUSE':
                    await page.evaluate("() => document.querySelector('video')?.pause()")
                    await asyncio.sleep(min(max(1.5, _gauss(4.5, 1.2)), remaining_s))
                    await page.evaluate("() => document.querySelector('video')?.play()")
                else:
                    await asyncio.sleep(min(max(2.0, _gauss(8.0, 2.5)), remaining_s))

            elif state == 'SCROLL':
                for _ in range(random.randint(1, 3)):
                    direction = random.choice([1, 1, -1])
                    delta = int(_gauss(300, 100) * direction)
                    await page.evaluate(
                        "(y) => window.scrollBy({top: y, behavior: 'smooth'})",
                        delta,
                    )
                    await asyncio.sleep(random.uniform(0.8, 2.4))

            elif state == 'HOVER':
                cards = page.locator(
                    'ytd-rich-item-renderer, ytm-rich-item-renderer, '
                    'ytd-compact-video-renderer, ytm-video-with-context-renderer'
                )
                count = await cards.count()
                if count > 0:
                    idx = random.randint(0, min(5, count) - 1)
                    await cards.nth(idx).hover()

            elif state == 'SEEK':
                offset = random.choice([-5, 5, 10])
                await page.evaluate(
                    """(delta) => {
                        const v = document.querySelector('video');
                        if (v && Number.isFinite(v.duration) && v.currentTime + delta < v.duration - 5) {
                            v.currentTime = Math.max(0, v.currentTime + delta);
                        }
                    }""",
                    offset,
                )

            elif state == 'COMMENT' and not commented_once and random.random() < 0.15:
                btn = page.locator(
                    '#comments-button, ytm-comment-teaser-renderer, #comment-teaser'
                ).first
                if await btn.count():
                    await btn.click(timeout=5000)
                    placeholder = page.locator(
                        '#simplebox-placeholder, textarea.comment-simplebox-text'
                    ).first
                    if await placeholder.count():
                        await placeholder.click(timeout=5000)
                        await page.keyboard.type(
                            random.choice(COMMENTS),
                            delay=random.randint(80, 140),
                        )
                        await asyncio.sleep(random.uniform(0.5, 1.5))
                        await page.keyboard.press('Enter')
                        commented_once = True
        except Exception:
            # Ignore transient DOM reflows/detachments during watch loop
            pass

        await asyncio.sleep(random.uniform(0.5, 1.8))

    return round((loop.time() * 1000 - start) / 1000, 2)


async def execute_session_winddown(page: Any, max_winddown_ms: int = 12_000) -> float:
    """
    Post-target wind-down: scrolls back toward the top or hovers/clicks a related
    card briefly so the session does not terminate with a 100% hard-exit signature.
    """
    loop = asyncio.get_running_loop()
    start = loop.time() * 1000
    target_s = min(max(2.0, random.uniform(3.0, max_winddown_ms / 1000)), 15.0)

    try:
        await page.evaluate("() => window.scrollTo({top: 0, behavior: 'smooth'})")
        await asyncio.sleep(min(1.5, target_s / 2))
        cards = page.locator(
            'ytd-compact-video-renderer, ytm-video-with-context-renderer, ytd-rich-item-renderer'
        )
        if await cards.count() > 0:
            await cards.nth(0).hover()
        await asyncio.sleep(max(0.5, target_s - 1.5))
    except Exception:
        pass

    return round((loop.time() * 1000 - start) / 1000, 2)