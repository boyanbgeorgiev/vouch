# SPDX-License-Identifier: AGPL-3.0-or-later
"""T-08 (Python), rows A-01…A-04 of SPEC §12.2 and the tables of §6.2 and §6.3."""
import math

import pytest

from pasport_server.core import wbgt

T0 = 1795860000


def test_a01_p1():
    assert wbgt.wbgt(40.0, 27.0, 33.0, outdoor=False) == pytest.approx(30.90, abs=0.005)
    assert wbgt.wbgt(40.0, 27.0, 33.0, outdoor=True) == pytest.approx(30.20, abs=0.005)
    assert math.isnan(wbgt.wbgt(float("nan"), 27.0, 33.0, outdoor=False))


@pytest.mark.parametrize("workload,oal,oel", [
    ("rest", 30.84, 33.00), ("light", 28.10, 30.76), ("moderate", 24.97, 28.21),
    ("heavy", 22.99, 26.59), ("very_heavy", 21.60, 25.47),
])
def test_a02_limits(workload, oal, oel):
    m = wbgt.WORKLOAD_M[workload]
    assert wbgt.limit(m, acclimatized=False) == pytest.approx(oal, abs=0.01)
    assert wbgt.limit(m, acclimatized=True) == pytest.approx(oel, abs=0.01)


COLUMNS = [("light", False), ("light", True), ("moderate", False), ("moderate", True), ("heavy", False), ("heavy", True)]
STOP = "STOP"
A03 = {  # W_eff: [(f, minutes)] per column; f None = not printed, "<0" = negative
    28.0: [(1.046, 60), (3.047, 60), (0.367, 20), (1.071, 60), (0.227, 10), (0.660, 35)],
    29.0: [(0.622, 35), (2.173, 60), (0.218, 10), (0.764, 45), (0.135, 5), (0.471, 25)],
    30.0: [(0.262, 15), (1.458, 60), (0.092, 5), (0.512, 30), (0.057, STOP), (0.316, 15)],
    30.9: [("<0", STOP), (0.926, 55), ("<0", STOP), (0.325, 15), ("<0", STOP), (0.201, 10)],
    33.0: [(None, STOP), (0.001, STOP), (None, STOP), (0.000, STOP), (None, STOP), (0.000, STOP)],
}


@pytest.mark.parametrize("w_eff", sorted(A03))
def test_a03_table(w_eff):
    for (workload, acclimatized), (f_expected, minutes) in zip(COLUMNS, A03[w_eff]):
        m = wbgt.WORKLOAD_M[workload]
        f = wbgt.work_fraction(w_eff, m, acclimatized)
        if f_expected == "<0":
            assert f < 0
        elif f_expected is not None:
            assert f == pytest.approx(f_expected, abs=0.001), (w_eff, workload, acclimatized)
        state, work = wbgt.classify(w_eff, m, acclimatized)
        if minutes == STOP:
            assert state == "BLACK", (w_eff, workload, acclimatized)
        else:
            assert wbgt.work_minutes(f) == minutes, (w_eff, workload, acclimatized)
            assert state != "BLACK"


def status(w5, workload, acclimatized=True, clothing="work", previous=None, fresh=True):
    return wbgt.team_status(w5, workload, clothing, acclimatized, 0.0, T0, 60, fresh, previous)


def test_a04_rows():
    s = status(30.9, "heavy")
    assert (s.state, s.work_min, s.rest_min) == ("RED", 10, 50)
    s = status(30.9, "light")
    assert (s.state, s.work_min, s.rest_min) == ("RED", 55, 5)
    assert status(30.9, "heavy", acclimatized=False).state == "BLACK"
    assert status(30.9, "heavy", clothing="vapor").state == "BLACK"
    for workload, acclimatized in (("light", True), ("heavy", True), ("heavy", False)):  # the three demo teams
        assert status(16.2, workload, acclimatized).state == "GREEN"


def test_a04_no_data_is_grey_never_green():
    assert status(16.2, "light", fresh=False).state == "GREY"
    assert status(None, "light").state == "GREY"
    assert status(float("nan"), "light").state == "GREY"


def test_a04_hysteresis():
    """heavy, acclimatized (L = 26.59): from RED to W_eff 26.40, then 26.20 → RED, then YELLOW."""
    first = status(26.40, "heavy", previous="RED")
    assert first.state == "RED"
    assert status(26.20, "heavy", previous=first.state).state == "YELLOW"
    assert status(26.40, "heavy", previous=None).state == "YELLOW"  # without history it is plain YELLOW


def test_a04_phase():
    """RED phase: modeled_s = (now · time_scale) mod 3600; minute < work_min is WORK."""
    s = status(30.9, "heavy")
    minute = ((T0 * 60) % 3600) // 60
    if minute < 10:
        assert (s.phase, s.phase_left_min) == ("WORK", 10 - minute)
    else:
        assert (s.phase, s.phase_left_min) == ("REST", 60 - minute)
