# SPDX-License-Identifier: AGPL-3.0-or-later
"""In-memory token buckets (SPEC §8.5): pair 5/min, tsa 10/min, share create 10/min, read 60/min per IP;
device packets 120/min per device_id, shared by HTTP and MQTT."""
import threading
import time
from typing import Dict, Tuple

PER_MINUTE = {"pair": 5, "tsa": 10, "share_create": 10, "read": 60, "packets": 120, "dust": 12, "live_sound": 36}


class Limiter:
    def __init__(self, per_minute: Dict[str, int] = PER_MINUTE):
        self.per_minute = dict(per_minute)
        self.buckets: Dict[Tuple[str, str], Tuple[float, float]] = {}
        self.lock = threading.Lock()

    def allow(self, kind: str, key: str, cost: int = 1) -> bool:
        rate = self.per_minute[kind]
        now = time.monotonic()
        with self.lock:
            tokens, last = self.buckets.get((kind, key), (float(rate), now))
            tokens = min(float(rate), tokens + (now - last) * rate / 60.0)
            if tokens < cost:
                self.buckets[(kind, key)] = (tokens, now)
                return False
            self.buckets[(kind, key)] = (tokens - cost, now)
            return True

    def reset(self) -> None:
        with self.lock:
            self.buckets.clear()


limiter = Limiter()
