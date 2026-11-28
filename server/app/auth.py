"""F15 口令保护（可选）：HMAC 签名 cookie，30 天免输入；连错 5 次锁定 15 分钟。"""

from __future__ import annotations

import hashlib
import hmac
import time

COOKIE = "snore_auth"
LOCK_AFTER = 5
LOCK_SECONDS = 900
TTL_SECONDS = 30 * 24 * 3600


def sign(password: str, expiry: int) -> str:
    mac = hmac.new(password.encode("utf-8"), str(expiry).encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    return f"{expiry}.{mac}"


def verify(token: str, password: str) -> bool:
    try:
        expiry_s, mac = token.split(".", 1)
        if int(expiry_s) < time.time():
            return False
        expect = sign(password, int(expiry_s)).split(".", 1)[1]
        return hmac.compare_digest(mac, expect)
    except Exception:
        return False
