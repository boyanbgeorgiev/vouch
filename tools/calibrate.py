# SPDX-License-Identifier: AGPL-3.0-or-later
"""Badge calibration, A-06 (SPEC §6.6, F-34, V2.6).

The speaker plays pink noise or the jackhammer recording; the reference meter and the badge sit side by side,
30 cm from the speaker, at the same height. Three levels (about 70, 80 and 90 dB(A) on the reference), 30 s each:
the badge streams `RAW <unix> <LAeq dBFS>` once a second (RAWDB, no calibration), the operator types the
reference LAeq. offset_i = ref_i − raw_i; the calibration is the mean. If max − min > 1.5 dB the run is repeated
once; if it is still above 1.5 dB the mean is taken and that goes into hardware/README.md.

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
    """`RAW <unix> <dBFS>` → dBFS; anything else (log lines) → None."""
    parts = line.strip().split()
    if len(parts) == 3 and parts[0] == "RAW":
        try:
            return float(parts[2])
        except ValueError:
            return None
    return None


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
    """The whole A-06 dialogue; returns (cal_offset_cdb, log lines)."""
    log: List[str] = []

    def note(s: str) -> None:
        log.append(s)
        say(s)

    mean = spread = 0.0
    for attempt in (1, 2):
        raws, refs = [], []
        for level in LEVELS_DBA:
            ask(f"Set the speaker to about {level} dB(A) on the reference meter, then press Enter to record "
                f"{seconds:.0f} s")
            values = record(port, seconds, clock)
            if len(values) < seconds * 0.8:
                note(f"warning: only {len(values)} RAW lines in {seconds:.0f} s")
            raw = energy_mean(values)
            ref = float(ask("Reference LAeq for this level, dB(A): ").replace(",", "."))
            raws.append(raw)
            refs.append(ref)
            note(f"run {attempt} level {level}: badge {raw:.2f} dBFS, reference {ref:.2f} dB(A), "
                 f"offset {ref - raw:.2f} dB")
        mean, spread, _ = calibration(raws, refs)
        note(f"run {attempt}: mean offset {mean:.2f} dB, spread {spread:.2f} dB")
        if spread <= MAX_SPREAD_DB:
            break
        if attempt == 1:
            note(f"spread above {MAX_SPREAD_DB} dB: repeating once (SPEC §6.6, step 3)")
        else:
            note(f"spread still above {MAX_SPREAD_DB} dB: taking the mean; write this into hardware/README.md")
    value = cdb(mean)
    note(f"cal_offset_cdb = {value}")
    return value, log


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
        value, log = run(dev.port, ask=input, say=print, seconds=args.seconds)
    finally:
        dev.close()
    out = REPO / "hardware" / "calibration" / f"{device_id}.txt"
    out.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%d %H:%M", time.localtime())
    out.write_text(f"# A-06 calibration of badge {device_id}, {stamp}\n" + "\n".join(log) + "\n", encoding="utf-8")
    print(f"log written to {out.relative_to(REPO)}")
    print(f"next: provision.py device --port {args.port} --type badge --demo --cal {value}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
