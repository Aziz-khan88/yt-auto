import asyncio
import binascii
import json
import os
import sys
import psycopg2
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


def _parse_key(key_hex: str) -> bytes:
    try:
        key = binascii.unhexlify(key_hex.strip())
    except (binascii.Error, AttributeError) as exc:
        raise ValueError("Invalid MASTER_ENCRYPTION_KEY hex format") from exc
    if len(key) != 32:
        raise ValueError("MASTER_ENCRYPTION_KEY must be 32 bytes (64 hex chars)")
    return key


def encrypt(plain: str, key_hex: str) -> str:
    key = _parse_key(key_hex)
    iv = os.urandom(12)
    cipher = Cipher(algorithms.AES(key), modes.GCM(iv))
    enc = cipher.encryptor()
    ct = enc.update(plain.encode('utf-8')) + enc.finalize()
    return f"{iv.hex()}:{enc.tag.hex()}:{ct.hex()}"


def decrypt(text: str, key_hex: str) -> str:
    parts = text.split(':')
    if len(parts) != 3:
        raise ValueError("Encrypted payload must be iv:tag:ciphertext")
    iv_hex, tag_hex, ct_hex = parts
    key = _parse_key(key_hex)
    iv = binascii.unhexlify(iv_hex)
    tag = binascii.unhexlify(tag_hex)
    ct = binascii.unhexlify(ct_hex)
    cipher = Cipher(algorithms.AES(key), modes.GCM(iv, tag))
    dec = cipher.decryptor()
    return (dec.update(ct) + dec.finalize()).decode('utf-8')


async def restore_cookies(page, dsn: str, key: str, pid: str) -> None:
    """Load and decrypt cookies from DB into the browser context."""
    def _fetch():
        conn = psycopg2.connect(dsn)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT session_cookies FROM automation_profiles WHERE profile_id = %s",
                    (pid,)
                )
                return cur.fetchone()
        finally:
            conn.close()

    row = await asyncio.to_thread(_fetch)
    if row and row[0]:
        try:
            cookies = json.loads(decrypt(row[0], key))
        except Exception as exc:
            print(f"[SESSION] Failed to restore cookies for {pid}: {exc}", file=sys.stderr)
            return
        if isinstance(cookies, list) and cookies:
            await page.context.add_cookies(cookies)


async def save_cookies(page, dsn: str, key: str, pid: str) -> None:
    """Encrypt and persist browser cookies back to DB."""
    cookies = await page.context.cookies()
    if not cookies:
        return
    enc = encrypt(json.dumps(cookies), key)

    def _store():
        conn = psycopg2.connect(dsn)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE automation_profiles SET session_cookies = %s WHERE profile_id = %s",
                    (enc, pid)
                )
            conn.commit()
        finally:
            conn.close()

    await asyncio.to_thread(_store)
