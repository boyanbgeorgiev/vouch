# SPDX-License-Identifier: AGPL-3.0-or-later
"""A-07 noise numbers in pure Python (SPEC §6.7), for `sim_badge.py --mic`, the laptop-microphone fallback of G1.

No numpy or scipy: the A-filter is the IEC 61672-1 analog filter (poles 20.598997, 107.65265, 737.86223 and
12194.217 Hz) through the bilinear transform at 48 kHz, as three biquads, normalized to 0 dB at 1 kHz.
Audio lives only in the block being processed; only sums leave this module, never samples.
"""
import cmath
import math
import queue
import time
from array import array
from typing import List, Optional, Tuple

FS = 48000
BLOCK = 6000                 # 125 ms for LAFmax
VALID_SAMPLES_PER_S = 47520  # a 1-second window counts for valid_s with at least this many samples (99 %)
SATURATION = 0.99            # |x| >= 0.99 FS (8304721 / 8388608)
DC_POLE = 0.9995
POLES_HZ = (20.598997, 107.65265, 737.86223, 12194.217)
WARMUP_S = 0.5               # the first 0.5 s after the stream starts are dropped


def _mul(p, q):
    """(p0 + p1 z^-1)(q0 + q1 z^-1)."""
    return [p[0] * q[0], p[0] * q[1] + p[1] * q[0], p[1] * q[1]]


def aweight_sos(fs: int = FS) -> List[Tuple[List[float], List[float]]]:
    """[(b, a)] for s²/(s+ω1)², s²/((s+ω2)(s+ω3)), 1/(s+ω4)² with s = 2fs·(1 − z⁻¹)/(1 + z⁻¹)."""
    c = 2.0 * fs
    w1, w2, w3, w4 = (2 * math.pi * f for f in POLES_HZ)
    pole = lambda w: [c + w, w - c]   # s + ω, times (1 + z⁻¹)
    zero = [c, -c]                     # s, times (1 + z⁻¹)
    one = [1.0, 1.0]                   # 1, times (1 + z⁻¹)
    sections = [
        (_mul(zero, zero), _mul(pole(w1), pole(w1))),
        (_mul(zero, zero), _mul(pole(w2), pole(w3))),
        (_mul(one, one), _mul(pole(w4), pole(w4))),
    ]
    sos = [([x / a[0] for x in b], [x / a[0] for x in a]) for b, a in sections]
    gain = 1.0 / abs(response(sos, 1000.0, fs))
    sos[0] = ([x * gain for x in sos[0][0]], sos[0][1])
    return sos


def response(sos, f_hz: float, fs: int = FS) -> complex:
    z1 = cmath.exp(-2j * math.pi * f_hz / fs)
    h = 1 + 0j
    for b, a in sos:
        h *= (b[0] + b[1] * z1 + b[2] * z1 * z1) / (a[0] + a[1] * z1 + a[2] * z1 * z1)
    return h


def response_db(f_hz: float, fs: int = FS) -> float:
    return 20 * math.log10(abs(response(aweight_sos(fs), f_hz, fs)))


class NoiseMeter:
    """Sums for one interval: LAeq, LAFmax (≈, from 125 ms blocks), valid_s and sat_frac (SPEC §6.7)."""

    def __init__(self, cal_db: float, fs: int = FS):
        self.cal_db = cal_db
        (self.b0, self.b1, self.b2), (self.a0, self.a1, self.a2), (self.c0, self.c1, self.c2) = (
            s[0] for s in aweight_sos(fs))
        (_, self.p1, self.p2), (_, self.q1, self.q2), (_, self.r1, self.r2) = (s[1] for s in aweight_sos(fs))
        self.state = [0.0] * 6
        self.dc_x = self.dc_y = 0.0
        self.reset()

    def reset(self) -> None:
        self.sum_sq = 0.0
        self.n = 0
        self.saturated = 0
        self.block_sum = 0.0
        self.block_n = 0
        self.lmax = -math.inf

    def feed(self, samples) -> None:
        """Samples as floats in [-1, 1]."""
        b0, b1, b2, a0, a1, a2, c0, c1, c2 = self.b0, self.b1, self.b2, self.a0, self.a1, self.a2, self.c0, self.c1, self.c2
        p1, p2, q1, q2, r1, r2 = self.p1, self.p2, self.q1, self.q2, self.r1, self.r2
        s1, s2, t1, t2, u1, u2 = self.state
        dc_x, dc_y = self.dc_x, self.dc_y
        sum_sq, sat, block_sum, block_n, lmax = self.sum_sq, self.saturated, self.block_sum, self.block_n, self.lmax
        cal = self.cal_db
        for x in samples:
            if x >= SATURATION or x <= -SATURATION:
                sat += 1
            dc_y = x - dc_x + DC_POLE * dc_y
            dc_x = x
            y = b0 * dc_y + s1                       # transposed direct form II, three sections
            s1 = b1 * dc_y - p1 * y + s2
            s2 = b2 * dc_y - p2 * y
            v = a0 * y + t1
            t1 = a1 * y - q1 * v + t2
            t2 = a2 * y - q2 * v
            a = c0 * v + u1
            u1 = c1 * v - r1 * a + u2
            u2 = c2 * v - r2 * a
            e = a * a
            sum_sq += e
            block_sum += e
            block_n += 1
            if block_n == BLOCK:
                lb = 10 * math.log10(max(2 * block_sum / BLOCK, 1e-30)) + cal
                if lb > lmax:
                    lmax = lb
                block_sum, block_n = 0.0, 0
        self.state = [s1, s2, t1, t2, u1, u2]
        self.dc_x, self.dc_y = dc_x, dc_y
        self.sum_sq, self.saturated, self.block_sum, self.block_n, self.lmax = sum_sq, sat, block_sum, block_n, lmax
        self.n += len(samples)

    def close(self, interval_s: int) -> Tuple[float, float, float, float]:
        """(LAeq, LAFmax, valid_s, sat_frac) for the values of a D-01 badge packet; NaN levels when valid_s = 0."""
        # samples received in the interval, in 1-second windows that may miss up to 1 % (lost blocks lower it)
        valid_s = min(interval_s, self.n // VALID_SAMPLES_PER_S)
        sat_frac = self.saturated / self.n if self.n else 0.0
        if valid_s == 0 or self.n == 0:
            laeq = lafmax = math.nan
        else:
            laeq = 10 * math.log10(max(2 * self.sum_sq / self.n, 1e-30)) + self.cal_db
            lafmax = self.lmax if self.lmax > -math.inf else laeq
        self.reset()
        return laeq, lafmax, float(valid_s), sat_frac


class MicSource:
    """The laptop microphone (sounddevice + PortAudio) cut into aligned intervals. The first, partial interval
    after start is dropped, like the firmware after a time sync (SPEC §7.5)."""

    def __init__(self, interval_s: int, cal_db: float, device: Optional[str] = None):
        import sounddevice as sd

        self.interval_s = interval_s
        self.meter = NoiseMeter(cal_db)
        self.blocks: "queue.Queue[Tuple[float, bytes]]" = queue.Queue()
        self.current: Optional[int] = None
        self.first = True
        self.started = time.time()
        self.stream = sd.RawInputStream(samplerate=FS, channels=1, dtype="float32", blocksize=FS // 10,
                                        device=device, callback=self._callback)
        self.stream.start()

    def _callback(self, indata, frames, time_info, status) -> None:
        self.blocks.put((time.time(), bytes(indata)))

    def next_interval(self) -> Tuple[int, Tuple[float, float, float, float]]:
        """Blocks until an interval closes; returns (its start time, the four packet values)."""
        while True:
            arrived, raw = self.blocks.get()
            if arrived - self.started < WARMUP_S:
                continue
            start = int(arrived // self.interval_s) * self.interval_s
            closed = None
            if self.current is None:
                self.current = start
            elif start != self.current:
                closed = (self.current, self.meter.close(self.interval_s))
                self.current = start
            samples = array("f")
            samples.frombytes(raw)
            self.meter.feed(samples)
            del samples, raw
            if closed is not None:
                if self.first:  # the interval the stream started in is incomplete
                    self.first = False
                    continue
                return closed

    def close(self) -> None:
        self.stream.stop()
        self.stream.close()
