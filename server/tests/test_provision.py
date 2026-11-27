# SPDX-License-Identifier: AGPL-3.0-or-later
"""S0.2: provision.py init-root puts one root in all three places, keeps an existing key, never prints the seed."""
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import provision  # noqa: E402

from pasport_server import config  # noqa: E402
from pasport_server.core import cert as certs  # noqa: E402
from pasport_server.core import ed25519  # noqa: E402


def read_three(repo: Path) -> tuple:
    h = (repo / provision.ROOT_PUB_H).read_text()
    txt = (repo / provision.ROOT_PUB_TXT).read_text()
    ts = (repo / provision.ROOT_PUB_TS).read_text()
    h_pub = bytes(int(x, 16) for x in re.search(r"ROOT_PUB\[32\] = \{([^}]*)\}", h).group(1).split(","))
    h_id = bytes(int(x, 16) for x in re.search(r"ROOT_KEY_ID\[8\] = \{([^}]*)\}", h).group(1).split(","))
    ts_pub = bytes.fromhex(re.search(r'ROOT_PUB_HEX = "([0-9a-f]{64})"', ts).group(1))
    ts_id = bytes.fromhex(re.search(r'ROOT_KEY_ID_HEX = "([0-9a-f]{16})"', ts).group(1))
    return h_pub, h_id, bytes.fromhex(txt.strip()), ts_pub, ts_id


def test_root_in_three_places(tmp_path):
    result = provision.init_root(tmp_path)
    assert result["created"]
    key = tmp_path / provision.ROOT_KEY
    seed = key.read_bytes()
    assert len(seed) == 32
    if os.name == "posix":
        assert stat.S_IMODE(key.stat().st_mode) == 0o600
    pub = ed25519.public_key(seed)
    h_pub, h_id, txt_pub, ts_pub, ts_id = read_three(tmp_path)
    assert h_pub == txt_pub == ts_pub == pub
    assert h_id == ts_id == certs.root_key_id(pub)
    assert config._root_pub({"PSP_ROOT_PUB": txt_pub.hex()}) == pub


def test_second_run_keeps_the_key(tmp_path):
    first = provision.init_root(tmp_path)
    seed = (tmp_path / provision.ROOT_KEY).read_bytes()
    (tmp_path / provision.ROOT_PUB_TXT).write_text("stale\n")
    second = provision.init_root(tmp_path)
    assert not second["created"]
    assert (tmp_path / provision.ROOT_KEY).read_bytes() == seed
    assert second["root_pub"] == first["root_pub"]
    assert (tmp_path / provision.ROOT_PUB_TXT).read_text() == first["root_pub"] + "\n"


def test_refuses_a_broken_key_file(tmp_path):
    (tmp_path / "secrets").mkdir()
    (tmp_path / provision.ROOT_KEY).write_bytes(b"short")
    with pytest.raises(SystemExit):
        provision.init_root(tmp_path)
    assert (tmp_path / provision.ROOT_KEY).read_bytes() == b"short"


def test_cli_never_prints_the_seed(tmp_path):
    # run a copy of the tool inside a scratch repo so the real secrets/ is never touched
    (tmp_path / "tools").mkdir()
    (tmp_path / "tools" / "provision.py").write_text((REPO / "tools" / "provision.py").read_text())
    env = dict(os.environ, PYTHONPATH=str(REPO / "server"))
    out = subprocess.run([sys.executable, str(tmp_path / "tools" / "provision.py"), "init-root"],
                         capture_output=True, text=True, env=env, cwd=tmp_path, check=True)
    seed = (tmp_path / provision.ROOT_KEY).read_bytes()
    assert seed.hex() not in out.stdout + out.stderr
    assert ed25519.public_key(seed).hex() in out.stdout
