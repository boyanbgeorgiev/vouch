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


def test_wide_spread_repeats_once_then_takes_the_mean():
    badge = FakeBadge([-50.0, -40.0, -30.0] * 2)
    answers = iter(["", "70.0", "", "82.0", "", "90.0"] * 2)  # offsets 120, 122, 120: spread 2 dB
    value, log = calibrate.run(badge, ask=lambda _: next(answers), say=lambda _: None, seconds=3, clock=Clock())
    assert badge.commands == ["RAWDB", "STOP"] * 6
    assert value == round((120 + 122 + 120) / 3 * 100)
    assert any("still above" in line for line in log)
