#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# The demo of SPEC §13.2 end to end without hardware: a throwaway backend (KAT root, its own data directory, no
# MQTT), both simulators and a headless browser that plays the board, the wallet (pairing, shift, seal, share), the
# doctor, the tamper panel, the bankruptcy and offline. It touches nothing of the live site. The day's seal needs
# network for FreeTSA. About 3 minutes: the shift has to cross a whole minute (K-03).
#
#   tools/e2e.sh                 PASS/FAIL per check; exit 0 only if every check passes and the server logged no traceback
#   E2E_AXE=1 tools/e2e.sh       also axe-core (WCAG 2.1 A and AA, best practice) on every screen, one check each
#
# E2E_PORT (8019), E2E_OUT (screenshots, logs, data; default $TMPDIR/pasport-e2e), E2E_PW (playwright-core, test
# tooling only and not a dependency of web/; installed there on the first run, default ~/.cache/pasport-e2e).
set -u
R=$(cd "$(dirname "$0")/.." && pwd)
PORT=${E2E_PORT:-8019}
OUT=${E2E_OUT:-${TMPDIR:-/tmp}/pasport-e2e}
export E2E_PW=${E2E_PW:-$HOME/.cache/pasport-e2e}
PY=$R/.venv/bin/python
BASE=http://127.0.0.1:$PORT

if curl -s -o /dev/null "$BASE/v1/health"; then
  echo "port $PORT is busy: set E2E_PORT" >&2
  exit 2
fi
mkdir -p "$OUT"
rm -rf "$OUT/data" "$OUT/shots"
mkdir -p "$OUT/data" "$OUT/shots"

# 1. playwright-core and its headless Chromium, once
if [ ! -d "$E2E_PW/node_modules/playwright-core" ]; then
  echo "installing playwright-core into $E2E_PW"
  npm install --prefix "$E2E_PW" --no-save --no-audit --no-fund playwright-core@1.60.0 >/dev/null || exit 2
fi
"$E2E_PW/node_modules/.bin/playwright-core" install chromium-headless-shell >/dev/null || exit 2
if [ "${E2E_AXE:-}" = 1 ] && [ ! -d "$E2E_PW/node_modules/axe-core" ]; then
  npm install --prefix "$E2E_PW" --no-save --no-audit --no-fund playwright-core@1.60.0 axe-core@4.10.2 >/dev/null || exit 2
fi

# 2. the web app, trusting the KAT root instead of the real one
# the config lives outside web/ and is loaded as CommonJS, so NODE_PATH lets it find vite and the plugins
(cd "$R/web" && E2E_DIST="$OUT/dist" NODE_PATH="$R/web/node_modules" npx vite build --config ../tools/e2e/vite.config.ts) \
  > "$OUT/build.log" 2>&1 \
  || { echo "web build failed: $OUT/build.log" >&2; exit 2; }

# 3. the backend: KAT root, own data, no MQTT subscriber
V() { python3 -I -c "import json;v=json.load(open('$R/spec/vectors.json'));print($1)"; }
export PSP_ROOT_PUB=$(V "v['keys']['root_pub']")
export PSP_ADMIN_TOKEN=e2e-admin-token-$(openssl rand -hex 16)
export PSP_DATA_DIR=$OUT/data PSP_WEB_DIST=$OUT/dist PSP_PUBLIC_ORIGIN=$BASE
unset PSP_MQTT_PASSWORD PSP_DEMO_OFFSET_C PSP_BRIGADIER_TOKEN
PIDS=""
trap 'kill $PIDS 2>/dev/null' EXIT
(cd "$R/server" && exec "$PY" -m uvicorn pasport_server.main:app --host 127.0.0.1 --port "$PORT" --no-access-log) \
  > "$OUT/server.log" 2>&1 &
PIDS="$PIDS $!"
for _ in $(seq 1 50); do curl -sf "$BASE/v1/health" >/dev/null && break; sleep 0.3; done
curl -sf "$BASE/v1/health" >/dev/null || { echo "backend did not start: $OUT/server.log" >&2; exit 2; }

# 4. the KAT devices: fresh certificates, the demo teams, the badge's claim code ABCD-EFGH-JKMN
AUTH="Authorization: Bearer $PSP_ADMIN_TOKEN"
ST=$(V "v['keys']['station_pub'][:16]")
BG=$(V "v['keys']['badge_pub'][:16]")
for n in station badge; do
  curl -sf -H "$AUTH" -H 'Content-Type: application/json' \
    -d "{\"cert\":\"$("$PY" "$R/tools/e2e/mkcert.py" $n)\",\"label\":\"KAT $n\"}" "$BASE/v1/registry/certs" >/dev/null \
    || { echo "registering the $n certificate failed" >&2; exit 2; }
done
curl -sf -H "$AUTH" -H 'Content-Type: application/json' -d '{}' "$BASE/v1/site/admin/reset-demo" >/dev/null
CLAIM=$(printf 'ABCDEFGHJKMN' | sha256sum | cut -d' ' -f1)
curl -sf -H "$AUTH" -H 'Content-Type: application/json' -d "{\"device_id\":\"$BG\",\"claim_hash\":\"$CLAIM\"}" \
  "$BASE/v1/relay/admin/claims" >/dev/null

# 5. the simulators, then the browser
cd "$R"
"$PY" tools/sim_station.py --kat --server "$BASE" > "$OUT/sim_station.log" 2>&1 &
PIDS="$PIDS $!"
"$PY" tools/sim_badge.py --kat --server "$BASE" --station-id "$ST" --laeq 95 > "$OUT/sim_badge.log" 2>&1 &
PIDS="$PIDS $!"

# the holder card the union would print for the KAT badge (SPEC v1.1)
HOLDER_NAME="Демо Работник"
HOLDER_CARD=$("$PY" "$R/tools/e2e/mkholder.py" "$HOLDER_NAME")

BASE=$BASE ST=$ST BG=$BG ADMIN=$PSP_ADMIN_TOKEN SHOTS=$OUT/shots HOLDER_CARD=$HOLDER_CARD HOLDER_NAME=$HOLDER_NAME \
  node "$R/tools/e2e/flow.mjs"
CODE=$?
TRACEBACKS=$(grep -a -ci 'traceback' "$OUT/server.log")
echo "server tracebacks: $TRACEBACKS   (screenshots and logs: $OUT)"
[ "$TRACEBACKS" -eq 0 ] || CODE=1
exit $CODE
