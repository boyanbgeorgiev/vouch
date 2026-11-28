# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/calibrate.py (A-06, SPEC §6.6) against a fake badge that answers RAWDB with RAW lines."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import calibrate  # noqa: E402


class FakeBadge:
    """RAWDB streams one RAW line per readline() at the current level; log lines are mixed in."""

    def __init__(self, levels_dbfs):
        self.levels = list(levels_dbfs)
        self.streaming = False
        self.level = None
        self.commands = []
        self.n = 0

    def reset_input_buffer(self):
        pass

    def flush(self):
        pass

    def write(self, data: bytes):
        cmd = data.decode().strip()
        self.commands.append(cmd)
        if cmd == "RAWDB":
            self.streaming, self.level = True, self.levels.pop(0)
        elif cmd == "STOP":
            self.streaming = False

    def readline(self) -> bytes:
        self.n += 1
        if not self.streaming:
            return b""
        if self.n % 5 == 0:
            return b"[1795860000] INFO packet: t=1795860000 signed (1 queued)\n"
        return f"RAW 1795860000 {self.level:.2f}\n".encode()


class Clock:
    """Each call advances 0.1 s, so a 3 s recording reads about 30 lines."""

    def __init__(self):
        self.t = 0.0

    def __call__(self):
        self.t += 0.1
        return self.t


def test_energy_mean_and_offsets():
    assert calibrate.energy_mean([-40.0, -40.0]) == pytest.approx(-40.0)
    assert calibrate.energy_mean([-40.0, -30.0]) == pytest.approx(-32.596, abs=0.001)
    mean, spread, offsets = calibrate.calibration([-50.0, -40.0, -30.0], [70.2, 80.0, 89.8])
    assert offsets == pytest.approx([120.2, 120.0, 119.8])
    assert mean == pytest.approx(120.0) and spread == pytest.approx(0.4)
    assert calibrate.cdb(119.874) == 11987
    with pytest.raises(ValueError):
        calibrate.cdb(400.0)


def test_parse_raw_ignores_log_lines():
    assert calibrate.parse_raw("RAW 1795860000 -41.25\r\n") == -41.25
    assert calibrate.parse_raw("[0] INFO boot: fw 0.1.0") is None
    assert calibrate.parse_raw("OK rawdb") is None


def test_one_good_run():
    badge = FakeBadge([-50.1, -40.0, -30.2])
    answers = iter(["", "70.0", "", "80.1", "", "89.9"])
    value, log = calibrate.run(badge, ask=lambda _: next(answers), say=lambda _: None, seconds=3, clock=Clock())
    # offsets 120.1, 120.1, 120.1
    assert value == 12010
    assert badge.commands == ["RAWDB", "STOP"] * 3
    assert any("cal_offset_cdb = 12010" in line for line in log)


def test_wide_spread_twice_gives_no_value():
    """B-02: a spread above 1.5 dB after the repeat is a failure, never a mean that goes to --cal."""
    badge = FakeBadge([-50.0, -40.0, -30.0] * 2)
    answers = iter(["", "70.0", "", "82.0", "", "90.0"] * 2)  # offsets 120, 122, 120: spread 2 dB
    with pytest.raises(calibrate.CalibrationError) as e:
        calibrate.run(badge, ask=lambda _: next(answers), say=lambda _: None, seconds=3, clock=Clock())
    assert badge.commands == ["RAWDB", "STOP"] * 6
    assert any("repeating once" in line for line in e.value.log)
    assert "FAILED" in e.value.log[-1] and not any("cal_offset_cdb" in line for line in e.value.log)


def test_wide_spread_once_then_good_gives_the_second_run():
    badge = FakeBadge([-50.0, -40.0, -30.0, -50.0, -40.0, -30.0])
    answers = iter(["", "70.0", "", "82.0", "", "90.0", "", "70.0", "", "80.0", "", "90.0"])
    value, _ = calibrate.run(badge, ask=lambda _: next(answers), say=lambda _: None, seconds=3, clock=Clock())
    assert value == 12000


class SparseBadge(FakeBadge):
    """Mostly log lines: far fewer RAW seconds than the recording time."""

    def readline(self) -> bytes:
        self.n += 1
        if self.streaming and self.n % 10 == 0:
            return f"RAW 1795860000 {self.level:.2f}\n".encode()
        return b"[0] WARN audio: invalid sound window\n" if self.streaming else b""


@pytest.mark.parametrize("badge, answers, why", [
    (SparseBadge([-50.0, -40.0, -30.0]), ["", "70"], "RAW seconds"),
    (FakeBadge([-0.5, -40.0, -30.0]), ["", "70"], "clipped"),
    (FakeBadge([float("nan"), -40.0, -30.0]), ["", "70"], "not numbers"),
    (FakeBadge([-50.0, -40.0, -30.0]), ["", "seventy"], "not a number"),
    (FakeBadge([-50.0, -40.0, -30.0]), ["", "12"], "outside"),
    (FakeBadge([-50.0, -40.0, -30.0]), ["", "70", "", "72", "", "90"], "less than 5 dB apart"),
    (FakeBadge([-50.0, -50.0, -30.0]), ["", "70", "", "80", "", "90"], "did not get louder"),
])
def test_bad_input_fails_closed(badge, answers, why):
    it = iter(answers)
    with pytest.raises(calibrate.CalibrationError, match=why) as e:
        calibrate.run(badge, ask=lambda _: next(it), say=lambda _: None, seconds=3, clock=Clock())
    assert not any("cal_offset_cdb" in line for line in e.value.log)


def test_parse_raw_marks_values_that_are_not_numbers():
    import math
    assert math.isnan(calibrate.parse_raw("RAW 1795860000 nan"))
    assert math.isnan(calibrate.parse_raw("RAW 1795860000 inf"))
    assert math.isnan(calibrate.parse_raw("RAW 1795860000 -4x"))
