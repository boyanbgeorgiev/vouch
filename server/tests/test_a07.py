# SPDX-License-Identifier: AGPL-3.0-or-later
"""A-07 rows of SPEC §12.2 for tools/a07.py (the Python twin of T-09), with synthesized signals."""
import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import a07  # noqa: E402


@pytest.mark.parametrize("f_hz,expected_db", [(31.5, -39.52), (100, -19.14), (1000, 0.00), (4000, 0.93), (8000, -1.69)])
def test_filter_response(f_hz, expected_db):
    assert a07.response_db(f_hz) == pytest.approx(expected_db, abs=0.05)


def sine(f_hz: float, peak: float, seconds: float, clip: float = None):
    n = int(a07.FS * seconds)
    out = [peak * math.sin(2 * math.pi * f_hz * i / a07.FS) for i in range(n)]
    if clip is not None:
        out = [max(-clip, min(clip, x)) for x in out]
    return out


def measure(samples, cal_db=120.0, interval_s=10):
    meter = a07.NoiseMeter(cal_db)
    for k in range(0, len(samples), a07.FS):  # one wall-clock second per chunk
        meter.feed(samples[k:k + a07.FS])
    return meter.close(interval_s)


def test_1khz_sine_is_100_db():
    laeq, lafmax, valid_s, sat = measure(sine(1000, 0.1, 2.0))
    assert laeq == pytest.approx(100.00, abs=0.05)
    assert lafmax == pytest.approx(100.00, abs=0.1)
    assert valid_s == 2.0 and sat == 0.0


def test_100hz_sine():
    laeq, _, _, _ = measure(sine(100, 0.1, 2.0))
    assert laeq == pytest.approx(80.86, abs=0.1)


def test_clipped_sine_saturates():
    _, _, _, sat = measure(sine(1000, 1.5, 1.0, clip=1.0))
    assert sat > 0.001


def test_no_audio_is_nan():
    laeq, lafmax, valid_s, sat = a07.NoiseMeter(120.0).close(10)
    assert math.isnan(laeq) and math.isnan(lafmax) and valid_s == 0.0 and sat == 0.0


def test_short_second_is_not_valid():
    meter = a07.NoiseMeter(120.0)
    meter.feed(sine(1000, 0.1, 1.0))
    meter.feed(sine(1000, 0.1, 0.5))  # 72000 samples: one full second, the half second does not count
    assert meter.close(10)[2] == 1.0


def test_mic_source_intervals():
    """MicSource without a sound card: 0.1 s blocks of a 1 kHz sine with made-up arrival times."""
    import queue
    from array import array

    src = a07.MicSource.__new__(a07.MicSource)
    src.interval_s, src.meter, src.blocks = 10, a07.NoiseMeter(120.0), queue.Queue()
    src.current, src.first, src.started = None, True, 1795860003.0
    block = sine(1000, 0.1, 0.1)
    raw = array("f", block).tobytes()
    for k in range(1, 300):  # 0.1 s blocks from start + 0.1 s to start + 29.9 s
        src.blocks.put((src.started + 0.1 * k, raw))
    t, (laeq, lafmax, valid_s, sat) = src.next_interval()
    assert t == 1795860010  # the interval the stream started in (…000) is dropped
    assert laeq == pytest.approx(100.0, abs=0.05) and valid_s == 10.0 and sat == 0.0
    t2, _ = src.next_interval()
    assert t2 == 1795860020
