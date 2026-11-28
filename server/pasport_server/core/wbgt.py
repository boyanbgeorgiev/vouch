# SPDX-License-Identifier: AGPL-3.0-or-later
"""A-01 WBGT, A-02 limits and clothing, A-03 work fraction, A-04 status (SPEC §6.1–6.4). Not medical advice."""
import math
from typing import NamedTuple, Optional

WORKLOAD_M = {"rest": 115, "light": 180, "moderate": 300, "heavy": 415, "very_heavy": 520}
CLOTHING_CAV = {"work": 0.0, "coveralls": 0.0, "sms": 0.5, "polyolefin": 1.0, "double": 3.0, "vapor": 11.0}
REST_M = 115
ACCLIMATIZED = (56.7, 11.5)      # OEL: NIOSH REL, ACGIH TLV
UNACCLIMATIZED = (59.9, 14.1)    # OAL: NIOSH RAL, ACGIH AL
YELLOW_BAND_C = 1.0              # our choice, not a standard (§6.4)
HYSTERESIS_C = 0.3
SEVERITY = {"GREEN": 0, "YELLOW": 1, "RED": 2, "BLACK": 3}


def wbgt(tg: float, tnwb: float, ta: float, outdoor: bool) -> float:
    """A-01. NaN in, NaN out."""
    if outdoor:
        return 0.7 * tnwb + 0.2 * tg + 0.1 * ta
    return 0.7 * tnwb + 0.3 * tg


def _ab(acclimatized: bool):
    return ACCLIMATIZED if acclimatized else UNACCLIMATIZED


def limit(m: float, acclimatized: bool) -> float:
    """A-02: L = a − b·log10(M)."""
    a, b = _ab(acclimatized)
    return a - b * math.log10(m)


def work_fraction(w_eff: float, m: float, acclimatized: bool) -> float:
    """A-03: f = (10^((a − W_eff)/b) − 115) / (M − 115)."""
    a, b = _ab(acclimatized)
    return (10 ** ((a - w_eff) / b) - REST_M) / (m - REST_M)


def work_minutes(f: float) -> int:
    """A-03: clamp(floor(60·f/5)·5, 0, 60)."""
    if f >= 1:
        return 60
    return max(0, min(60, math.floor(60 * f / 5) * 5))


def classify(w_eff: float, m: float, acclimatized: bool):
    """A-04 steps 3–7 without hysteresis: (state, work_min)."""
    work = work_minutes(work_fraction(w_eff, m, acclimatized))
    if w_eff >= limit(REST_M, acclimatized) or work < 5:
        return "BLACK", 0
    if w_eff > limit(m, acclimatized):
        return "RED", work
    if w_eff > limit(m, acclimatized) - YELLOW_BAND_C:
        return "YELLOW", 60
    return "GREEN", 60


class TeamStatus(NamedTuple):
    state: str
    w_eff: Optional[float]
    work_min: Optional[int]
    rest_min: Optional[int]
    phase: Optional[str]
    phase_left_min: Optional[int]
    message_key: str


GREY = TeamStatus("GREY", None, None, None, None, None, "status.grey")


def team_status(w5: Optional[float], workload: str, clothing: str, acclimatized: bool, demo_offset_c: float,
                now: int, time_scale: int, fresh: bool, previous: Optional[str] = None) -> TeamStatus:
    """A-04. No fresh valid data is GREY, never GREEN. `previous` is the last state, for the 0.3 °C hysteresis."""
    if not fresh or w5 is None or math.isnan(w5):
        return GREY
    m = WORKLOAD_M[workload]
    w_eff = w5 + CLOTHING_CAV[clothing] + demo_offset_c
    state, work = classify(w_eff, m, acclimatized)
    if previous in SEVERITY and SEVERITY[state] < SEVERITY[previous]:
        # towards a lighter status only when W_eff is at least 0.3 °C under the threshold
        state, work = classify(w_eff + HYSTERESIS_C, m, acclimatized)
        # D-07 (accepted): while RED is held by the hysteresis, work_min is taken at W_eff + 0.3 °C
    phase = phase_left = None
    work_min = rest_min = None
    if state == "RED":
        work_min, rest_min = work, 60 - work
        minute = ((now * time_scale) % 3600) // 60
        phase, phase_left = ("WORK", work - minute) if minute < work else ("REST", 60 - minute)
    elif state == "BLACK":
        work_min, rest_min = 0, 60
    return TeamStatus(state, round(w_eff, 2), work_min, rest_min, phase, phase_left, f"status.{state.lower()}")
