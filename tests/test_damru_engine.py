import asyncio
import importlib.util
import os
import sys
import types
import unittest
from unittest.mock import MagicMock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DAMRU_DIR = os.path.join(ROOT, 'damru_engine')
sys.path.insert(0, DAMRU_DIR)

if 'psycopg2' not in sys.modules:
    sys.modules['psycopg2'] = types.SimpleNamespace(connect=MagicMock())

import damru_config  # noqa: E402
import behavior_engine  # noqa: E402
import damru_worker  # noqa: E402


class TestDamruConfig(unittest.TestCase):
    def test_list_devices_non_empty(self):
        devices = damru_config.list_devices()
        self.assertGreater(len(devices), 0)
        self.assertIn('google_pixel_8', devices)

    def test_resolve_random_returns_known_key(self):
        name, profile = damru_config.resolve_device_profile('random')
        self.assertIn(name, damru_config.DEVICE_REGISTRY)
        self.assertIn('user_agent', profile)
        self.assertIn('screen', profile)

    def test_unknown_device_raises_key_error(self):
        with self.assertRaises(KeyError):
            damru_config.get_device_profile('nonexistent_phone')


class TestMarkovBehaviorEngine(unittest.TestCase):
    def test_persona_matrices_rows_sum_to_one(self):
        for persona, matrix in behavior_engine.PERSONA_MATRICES.items():
            for state, weights in matrix.items():
                self.assertEqual(len(weights), len(behavior_engine.STATES))
                self.assertAlmostEqual(
                    sum(weights), 1.0, places=5,
                    msg=f"{persona}.{state} probabilities must sum to 1.0"
                )

    def test_pause_never_transitions_directly_to_pause(self):
        for _ in range(100):
            nxt = behavior_engine.next_markov_state('PAUSE', 'engaged_viewer')
            self.assertNotEqual(nxt, 'PAUSE')

    def test_resolve_persona_is_deterministic_per_profile_id(self):
        p1 = behavior_engine.resolve_persona('useast-p001-abcd')
        p2 = behavior_engine.resolve_persona('useast-p001-abcd')
        self.assertEqual(p1, p2)
        self.assertIn(p1, behavior_engine.PERSONA_MATRICES)

    def test_execute_human_behavior_and_winddown_complete(self):
        class FakeLocator:
            def __init__(self):
                self.first = self

            async def count(self):
                return 0

            def nth(self, _idx):
                return self

            async def hover(self):
                return None

        class FakePage:
            def __init__(self):
                self.evaluated = []

            async def evaluate(self, script, arg=None):
                self.evaluated.append((script, arg))

            def locator(self, _sel):
                return FakeLocator()

        page = FakePage()
        elapsed = asyncio.run(
            behavior_engine.execute_human_behavior(page, 100, profile_id='useast-p001-abcd')
        )
        winddown = asyncio.run(behavior_engine.execute_session_winddown(page, 100))
        self.assertGreaterEqual(elapsed, 0.0)
        self.assertGreaterEqual(winddown, 0.0)


class TestDamruWorkerSmartHelpers(unittest.TestCase):
    def test_extract_video_id_supports_watch_short_and_youtu_be(self):
        self.assertEqual(
            damru_worker.extract_video_id('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s'),
            'dQw4w9WgXcQ',
        )
        self.assertEqual(
            damru_worker.extract_video_id('https://youtu.be/dQw4w9WgXcQ'),
            'dQw4w9WgXcQ',
        )
        self.assertEqual(
            damru_worker.extract_video_id('https://www.youtube.com/shorts/abc123XYZ'),
            'abc123XYZ',
        )

    def test_compute_smart_watch_duration_scales_with_video_length(self):
        dur_ms = damru_worker.compute_smart_watch_duration_ms(100.0, fallback_ms=240_000)
        self.assertGreaterEqual(dur_ms, 50_000)
        self.assertLessEqual(dur_ms, 95_000)


class TestSessionManager(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import cryptography  # noqa: F401
            cls.has_crypto = True
        except ImportError:
            cls.has_crypto = False

        if cls.has_crypto:
            spec = importlib.util.spec_from_file_location(
                'session_manager',
                os.path.join(DAMRU_DIR, 'session_manager.py'),
            )
            cls.sm = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cls.sm)

    def test_encrypt_decrypt_roundtrip_12_byte_iv(self):
        if not self.has_crypto:
            self.skipTest('cryptography not installed in local Python')
        key = '0123456789abcdef' * 4
        payload = '[{"name":"SID","value":"secret"}]'
        token = self.sm.encrypt(payload, key)
        iv_hex, tag_hex, _ = token.split(':')
        self.assertEqual(len(iv_hex), 24)
        self.assertEqual(len(tag_hex), 32)
        self.assertEqual(self.sm.decrypt(token, key), payload)


if __name__ == '__main__':
    unittest.main()