# SPDX-License-Identifier: AGPL-3.0-or-later
import json
import os
import sys
import tempfile
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVER))

# pasport_server.main builds its app at import time, so the environment is set before any test imports it
TEST_DATA = Path(tempfile.mkdtemp(prefix="pasport-test-"))
KAT = json.loads((SERVER.parent / "spec" / "vectors.json").read_text(encoding="utf-8"))
os.environ.pop("PSP_TSA_BTRUST", None)  # tests never reach B-Trust: it is a paid, qualified service (D-13)
os.environ.pop("PSP_MQTT_PASSWORD", None)  # the subscriber stays off in tests; mqtt.handle is tested directly
os.environ.update({
    "PSP_ROOT_PUB": KAT["keys"]["root_pub"],
    "PSP_ADMIN_TOKEN": "test-admin-token-" + "0" * 32,
    "PSP_DATA_DIR": str(TEST_DATA / "data"),
    "PSP_WEB_DIST": str(TEST_DATA / "no-web-dist"),
    "PSP_PUBLIC_ORIGIN": "https://pasport.test",
})

VECTORS = SERVER.parent / "spec" / "vectors.json"


@pytest.fixture(scope="session")
def vectors() -> dict:
    return json.loads(VECTORS.read_text(encoding="utf-8"))
