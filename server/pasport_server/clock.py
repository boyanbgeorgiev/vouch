# SPDX-License-Identifier: AGPL-3.0-or-later
"""One clock for the server, so tests can move it (T-13 TTL, the TIME check of §8.4)."""
import time


def now() -> int:
    return int(time.time())
