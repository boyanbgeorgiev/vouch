#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Demo reset (SPEC §8.6, §13.1 T−45). Before every rehearsal and before the pitch:
#   - site: empty, then the registry's stations and the three demo teams (POST /v1/site/admin/reset-demo);
#   - relay: inboxes and shares emptied (POST /v1/relay/admin/reset-demo); claim codes stay;
#   - registry.db is not touched. The days already in the wallets stay on the phones.
# Afterwards: pair the badge again with its sticker and start a new shift in the wallet.
#
#   PSP_ADMIN_TOKEN=... tools/demo_reset.sh [https://passport.stampr.eu]
#
# The token goes to curl on stdin, so it never shows in the process list.
set -euo pipefail

SERVER="${1:-https://passport.stampr.eu}"
: "${PSP_ADMIN_TOKEN:?set PSP_ADMIN_TOKEN (the admin token of the server)}"

admin_post() {
  local out
  if ! out=$(printf 'header = "Authorization: Bearer %s"\n' "$PSP_ADMIN_TOKEN" |
             curl --fail-with-body -sS -K - -X POST "$SERVER$1" 2>&1); then
    echo "demo_reset: $1 failed: $out" >&2
    return 1
  fi
  printf '%s\n' "$out"
}

site=$(admin_post /v1/site/admin/reset-demo)     # an assignment, so set -e stops on a failed call
relay=$(admin_post /v1/relay/admin/reset-demo)
echo "site:  $site"
echo "relay: $relay"
curl -fsS "$SERVER/v1/site/info" | python3 -c '
import json, sys
info = json.load(sys.stdin)
print("stations: %s" % (", ".join(s["station_id"] for s in info["stations"]) or "none (register the station first)"))
'
curl -fsS "$SERVER/v1/site/status" | python3 -c '
import json, sys
s = json.load(sys.stdin)
print("teams: " + ", ".join("%s %s" % (t["name"], t["state"]) for t in s["teams"]))
'
echo "Next: pair the badge again with its sticker, then start a new shift in the wallet."
