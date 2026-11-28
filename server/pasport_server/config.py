# SPDX-License-Identifier: AGPL-3.0-or-later
"""Environment configuration (SPEC §8.1). Without PSP_ADMIN_TOKEN the server does not start."""
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

PACKAGE_DIR = Path(__file__).resolve().parent
SERVER_DIR = PACKAGE_DIR.parent
REPO_DIR = SERVER_DIR.parent
ROOT_PUB_FILE = PACKAGE_DIR / "root_pub.txt"


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    root_pub: Optional[bytes]
    admin_token: str
    brigadier_token: Optional[str]
    public_origin: Optional[str]
    site_code: str
    site_name: str
    demo_offset_c: float
    tsa_freetsa_url: str
    tsa_digicert_url: str
    tsa_freetsa_ca: Path
    tsa_freetsa_cert: Path
    tsa_both: bool
    tsa_btrust: bool          # B-Trust qualified timestamps first (D-13); off unless PSP_TSA_BTRUST=1
    tsa_btrust_url: str
    tsa_btrust_daily_max: int  # real requests to B-Trust per UTC day; after that the free TSAs stamp
    inbox_ttl_h: int
    share_ttl_default_d: int
    share_ttl_max_d: int
    web_dist: Path
    mqtt_host: str
    mqtt_port: int
    mqtt_user: str
    mqtt_password: Optional[str]  # None: the MQTT subscriber stays off
    demo_dir: Path = Path("data/demo")  # seeds of the demo devices (demo.py); empty or missing: no demo devices


def _root_pub(env: dict) -> Optional[bytes]:
    """PSP_ROOT_PUB, else root_pub.txt written by `provision.py init-root`; None until then."""
    text = env.get("PSP_ROOT_PUB") or (ROOT_PUB_FILE.read_text().strip() if ROOT_PUB_FILE.exists() else "")
    if not text:
        return None
    raw = bytes.fromhex(text)
    if len(raw) != 32:
        raise ValueError("root public key must be 32 bytes (64 hex)")
    return raw


def load(env: Optional[dict] = None) -> Settings:
    env = dict(os.environ if env is None else env)
    admin_token = env.get("PSP_ADMIN_TOKEN", "")
    if len(admin_token) < 32:
        raise RuntimeError("PSP_ADMIN_TOKEN is missing or shorter than 32 characters; create one with `openssl rand -hex 32`")
    return Settings(
        data_dir=Path(env.get("PSP_DATA_DIR", REPO_DIR / "data")),
        root_pub=_root_pub(env),
        admin_token=admin_token,
        brigadier_token=env.get("PSP_BRIGADIER_TOKEN") or None,
        public_origin=env.get("PSP_PUBLIC_ORIGIN") or None,
        site_code=env.get("PSP_SITE_CODE", "BURGAS01"),
        site_name=env.get("PSP_SITE_NAME", "Бургас-1"),
        demo_offset_c=float(env.get("PSP_DEMO_OFFSET_C", "0")),
        tsa_freetsa_url=env.get("PSP_TSA_FREETSA_URL", "https://freetsa.org/tsr"),
        tsa_digicert_url=env.get("PSP_TSA_DIGICERT_URL", "http://timestamp.digicert.com"),
        tsa_freetsa_ca=Path(env.get("PSP_TSA_FREETSA_CA", SERVER_DIR / "tsa" / "cacert.pem")),
        tsa_freetsa_cert=Path(env.get("PSP_TSA_FREETSA_CERT", SERVER_DIR / "tsa" / "tsa.crt")),
        tsa_both=env.get("PSP_TSA_BOTH", "0") == "1",
        tsa_btrust=env.get("PSP_TSA_BTRUST", "0") == "1",
        tsa_btrust_url=env.get("PSP_TSA_BTRUST_URL", "http://tsa.b-trust.org"),
        tsa_btrust_daily_max=int(env.get("PSP_TSA_BTRUST_DAILY_MAX", "40")),
        inbox_ttl_h=int(env.get("PSP_INBOX_TTL_H", "72")),
        share_ttl_default_d=int(env.get("PSP_SHARE_TTL_DEFAULT_D", "7")),
        share_ttl_max_d=int(env.get("PSP_SHARE_TTL_MAX_D", "30")),
        web_dist=Path(env.get("PSP_WEB_DIST", REPO_DIR / "web" / "dist")),
        mqtt_host=env.get("PSP_MQTT_HOST", "127.0.0.1"),
        mqtt_port=int(env.get("PSP_MQTT_PORT", "1883")),
        mqtt_user=env.get("PSP_MQTT_USER", "pasport-server"),
        mqtt_password=env.get("PSP_MQTT_PASSWORD") or None,
        demo_dir=Path(env.get("PSP_DEMO_DIR") or Path(env.get("PSP_DATA_DIR", REPO_DIR / "data")) / "demo"),
    )
