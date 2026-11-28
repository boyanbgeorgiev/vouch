# SPDX-License-Identifier: AGPL-3.0-or-later
"""Badge calibration, A-06 (SPEC §6.6, F-34, V2.6).

The speaker plays pink noise or the jackhammer recording; the reference meter and the badge sit side by side,
30 cm from the speaker, at the same height. Three levels (about 70, 80 and 90 dB(A) on the reference), 30 s each:
the badge (DFR0034 on the ADC) streams `RAW <unix> <LAeq dBFS>` once a second (RAWDB, no calibration), the
operator types the reference LAeq. offset_i = ref_i − raw_i; the calibration is the mean.

It fails closed (B-02): no cal_offset_cdb is printed, and the badge stays UNCALIBRATED, if a level has fewer than
80 % of its RAW seconds, a RAW value is not finite or is within 1 dB of full scale (clipping), a reference reading
is not a number between 30 and 130 dB(A), the reference levels do not rise by at least 5 dB from one to the next,
the badge's levels do not rise with them, or the spread max − min of the offsets is above 1.5 dB twice in a row.

    python tools/calibrate.py --port /dev/ttyUSB1
    python tools/calibrate.py --port 'rfc2217://localhost:4001?ign_set_control'

Prints cal_offset_cdb for `provision.py device --type badge --cal <cdb>` and writes the log to
hardware/calibration/<device_id>.txt (numbers only: no audio is recorded anywhere).
"""
import argparse
import math
import sys
import time
from pathlib import Path
from typing import Callable, Iterable, List, Optional, Sequence, Tuple

REPO = Path(__file__).resolve().parent.parent
LEVELS_DBA = (70, 80, 90)
MAX_SPREAD_DB = 1.5
MIN_SHARE = 0.8          # of the expected one-second RAW values per level
CLIP_DBFS = -1.0         # a second this close to full scale is clipped
REF_RANGE = (30.0, 130.0)
MIN_STEP_DB = 5.0        # between consecutive reference levels


class CalibrationError(Exception):
    """The run gives no usable calibration; nothing may be passed to `provision.py --cal`."""


def energy_mean(levels_db: Iterable[float]) -> float:
    """LAeq of 1-second LAeq values: 10·log10(mean(10^(L/10)))."""
    vals = [10 ** (x / 10) for x in levels_db]
    if not vals:
        raise ValueError("no RAW lines")
    return 10 * math.log10(sum(vals) / len(vals))


def calibration(raw_db: Sequence[float], ref_db: Sequence[float]) -> Tuple[float, float, List[float]]:
    """(mean offset, spread max − min, offsets) for the levels of one run."""
    offsets = [r - w for r, w in zip(ref_db, raw_db)]
    return sum(offsets) / len(offsets), max(offsets) - min(offsets), offsets


def cdb(offset_db: float) -> int:
    v = round(offset_db * 100)
    if not -32768 <= v <= 32767:
        raise ValueError(f"offset {offset_db:.2f} dB is outside int16 in 1/100 dB")
    return v


def parse_raw(line: str) -> Optional[float]:
    """`RAW <unix> <dBFS>` → dBFS; anything else (log lines) → None. A RAW line with a value that is not a finite
    number is returned as NaN, so that the caller refuses the level instead of skipping it quietly."""
    parts = line.strip().split()
    if len(parts) == 3 and parts[0] == "RAW":
        try:
            v = float(parts[2])
        except ValueError:
            return math.nan
        return v if math.isfinite(v) else math.nan
    return None


def check_level(values: Sequence[float], seconds: float) -> None:
    """Enough seconds, all finite, none clipped; otherwise CalibrationError."""
    if len(values) < seconds * MIN_SHARE:
        raise CalibrationError(f"only {len(values)} RAW seconds in {seconds:.0f} s (need {MIN_SHARE:.0%}): "
                               "check the wiring and that the badge is in RAWDB")
    if any(math.isnan(v) for v in values):
        raise CalibrationError("the badge sent RAW values that are not numbers: check the DFR0034 and the ADC")
    clipped = sum(v >= CLIP_DBFS for v in values)
    if clipped:
        raise CalibrationError(f"{clipped} RAW seconds are clipped (≥ {CLIP_DBFS:.0f} dBFS): turn the speaker down "
                               "or move it away, then start again")


def parse_reference(text: str) -> float:
    """The reference meter's LAeq as typed: a number in REF_RANGE, comma or point."""
    try:
        v = float(text.strip().replace(",", "."))
    except ValueError:
        raise CalibrationError(f"the reference reading {text.strip()!r} is not a number") from None
    if not (math.isfinite(v) and REF_RANGE[0] <= v <= REF_RANGE[1]):
        raise CalibrationError(f"the reference reading {v} dB(A) is outside {REF_RANGE[0]:.0f}…{REF_RANGE[1]:.0f}")
    return v


def check_linear(raws: Sequence[float], refs: Sequence[float]) -> None:
    """The reference levels rise by MIN_STEP_DB or more, and the badge rises with them."""
    for i in range(1, len(refs)):
        if refs[i] - refs[i - 1] < MIN_STEP_DB:
            raise CalibrationError(f"reference levels {refs[i - 1]:.1f} and {refs[i]:.1f} dB(A) are less than "
                                   f"{MIN_STEP_DB:.0f} dB apart: the three levels must differ")
        if raws[i] <= raws[i - 1]:
            raise CalibrationError("the badge did not get louder when the reference did: it does not follow the "
                                   "sound (gain, wiring or a saturated amplifier)")


def record(port, seconds: float, clock: Callable[[], float] = time.monotonic) -> List[float]:
    """RAWDB for `seconds`, then STOP; returns the 1-second dBFS values."""
    port.reset_input_buffer()
    port.write(b"RAWDB\n")
    values: List[float] = []
    end = clock() + seconds
    while clock() < end:
        raw = port.readline().decode("ascii", errors="replace")
        v = parse_raw(raw)
        if v is not None:
            values.append(v)
    port.write(b"STOP\n")
    port.flush()
    return values


def run(port, ask: Callable[[str], str], say: Callable[[str], None], seconds: float = 30.0,
        clock: Callable[[], float] = time.monotonic) -> Tuple[int, List[str]]:
    """The whole A-06 dialogue; returns (cal_offset_cdb, log lines), or raises CalibrationError with the log so far
    in its `log` attribute."""
    log: List[str] = []

    def note(s: str) -> None:
        log.append(s)
        say(s)

    try:
        for attempt in (1, 2):
            raws, refs = [], []
            for level in LEVELS_DBA:
                ask(f"Set the speaker to about {level} dB(A) on the reference meter, then press Enter to record "
                    f"{seconds:.0f} s")
                values = record(port, seconds, clock)
                check_level(values, seconds)
                raw = energy_mean(values)
                ref = parse_reference(ask("Reference LAeq for this level, dB(A): "))
                raws.append(raw)
                refs.append(ref)
                note(f"run {attempt} level {level}: badge {raw:.2f} dBFS, reference {ref:.2f} dB(A), "
                     f"offset {ref - raw:.2f} dB")
            check_linear(raws, refs)
            mean, spread, _ = calibration(raws, refs)
            note(f"run {attempt}: mean offset {mean:.2f} dB, spread {spread:.2f} dB")
            if spread <= MAX_SPREAD_DB:
                value = cdb(mean)
                note(f"cal_offset_cdb = {value}")
                return value, log
            if attempt == 1:
                note(f"spread above {MAX_SPREAD_DB} dB: repeating once (SPEC §6.6, step 3)")
        raise CalibrationError(f"spread still above {MAX_SPREAD_DB} dB after the repeat: the badge does not follow "
                               "the reference evenly")
    except CalibrationError as e:
        note(f"FAILED: {e}")
        e.log = log  # type: ignore[attr-defined]
        raise


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", required=True, help="serial port of the badge, also rfc2217:// URLs")
    p.add_argument("--seconds", type=float, default=30.0, help="recording per level (default 30)")
    args = p.parse_args()

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from provision import SerialDevice, parse_info  # noqa: E402

    dev = SerialDevice(args.port)
    try:
        dev.wait_ready()
        info = parse_info(dev.command("INFO"))
        if info.get("type") != "2":
            print("this is not a badge (INFO type is not 2)")
            return 1
        device_id = info.get("id") or "unknown"
        try:
            value, log = run(dev.port, ask=input, say=print, seconds=args.seconds)
        except CalibrationError as e:
            value, log = None, getattr(e, "log", [f"FAILED: {e}"])
    finally:
        dev.close()
    out = REPO / "hardware" / "calibration" / f"{device_id}.txt"
    out.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%d %H:%M", time.localtime())
    out.write_text(f"# A-06 calibration of badge {device_id}, {stamp}\n" + "\n".join(log) + "\n", encoding="utf-8")
    print(f"log written to {out.relative_to(REPO)}")
    if value is None:
        print("no calibration: there is no value for --cal. Fix the cause and run again; until then the badge "
              "stays UNCALIBRATED and sends no sound levels.")
        return 1
    print(f"next: provision.py device --port {args.port} --type badge --demo --cal {value}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
