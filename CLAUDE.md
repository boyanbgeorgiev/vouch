# CLAUDE.md — Vouch (LiberHack Ed. 2)

Source of truth: spec/SPEC.md. If code and spec disagree, the spec wins.
If the spec is unclear: write TODO(SPEC): <question>, choose the simpler option that keeps the demo (SPEC §13) working, tell Boyan.

## Hard rules
1. Read SPEC §4 (formats), §5 (crypto), §6 (algorithms) before touching any core/ code.
2. Never change D-01..D-09 layouts, context strings (PASPORT1, PSPRTCRT, PSPHOLD1, PSPHCOM1), Merkle leaf order or reason codes
   without a spec version bump and new vectors.
3. Crypto is test-first: every core function passes spec/vectors.json in C (native), Python and TypeScript.
4. Monocypher: only crypto_ed25519_* from optional/monocypher-ed25519. Never crypto_eddsa_* (BLAKE2b, incompatible).
5. @noble/curves: ed25519.verify(sig, msg, pub, { zip215: false }). @noble/* stays on ^1.
6. Never log or print: seeds, root key, inbox tokens, claim codes, share keys, Authorization headers, badge values.
   Never record or store audio.
7. No data means GREY. Never show GREEN for stale or missing data.
8. All user-facing strings go through i18n keys. Every status = colour + icon + word.
9. No new dependencies outside SPEC §10.2 without asking.
10. One module per session. A task is done only when its validation in SPEC §11 passes.
11. Code, identifiers and comments in English.

## Commands
firmware:  pio test -e native | pio run -e station -t upload | pio run -e badge -t upload | pio device monitor
server:    pytest -q | uvicorn pasport_server.main:app --host 0.0.0.0 --port 8000
web:       npm test | npm run dev | npm run build
tools:     python tools/make_vectors.py --check | python tools/sim_station.py | python tools/sim_badge.py

## Where things are
Everything above this heading is SPEC §10.4 verbatim. This section was added during pre-event setup on 2026-11-27.

- `spec/SPEC.md`: the spec, in Bulgarian. §1 scope (F-xx, N-xx) · §2 architecture · §3 hardware ·
  §4 formats D-01..D-08 · §5 crypto K-01..K-06 + reason codes · §6 algorithms A-01..A-09 · §7 firmware ·
  §8 backend (env, DB schema, API) · §9 web apps · §10 repo + stack · §11 sprints S#.# / V#.# ·
  §12 tests + KAT vectors · §13 demo · §14 risks, open questions, glossary.
- `docs/plan.md`: the original "План" tab. It is older than the spec, and the spec wins (SPEC §4.9 lists what changed).
- `docs/spec-addendum-holder.md`: SPEC v1.1, the badge holder (D-09 attestation signed by the root, `holders` in D-04,
  K-06 step j, codes E-14, W-14..W-16, I-03). The share never carries the name: the doctor types it on /v.
- `docs/decisions.md`: answers to Q-01..Q-07, team decisions D-00..D-14 and every contract change after H+3.
  D-00: we build Vouch (then called Pasport) with Black Ball as its first module. D-01: the app is served at https://passport.stampr.eu
  from this host; devices use HTTPS over the hotspot's mobile data, not LAN HTTP (deviates from SPEC §2.3 and §7.6;
  formats unchanged). D-03: the boards are on USB at the laptop in the venue. Upload, on-board tests and the serial
  monitor run from this server through an RFC 2217 tunnel (rfc2217://localhost:4000 station, :4001 badge; docs/setup.md).
  Provisioning and root.key stay on the laptop. PlatformIO on the laptop is the fallback. D-04: @vitejs/plugin-react, @types/react, @types/react-dom, @types/qrcode are approved.
  D-05: the hardware person owns the device firmware (src/common, src/station, src/badge, lib/pasport_core/wbgt,
  gen_aweight.py, calibrate.py) and works with Codex/GPT through AGENTS.md. Boyan and Claude own lib/monocypher and
  lib/pasport_core packet/cert/sha256/seal behind a C API header frozen at H+3. Do not write device application code
  here unless Boyan asks.
  D-06: devices send packets over MQTT (wss://passport.stampr.eu/mqtt) to Mosquitto on this host; spec/mqtt.md
  is the contract. The backend subscriber (S1.2) uses aiomqtt with PSP_MQTT_* from the server env file.
  D-11: `/stage` (web/src/apps/stage) is the front door on wide screens: an 8-step script, the real wallet and
  check pages in frames, and "под капака" with the real bytes. Demo devices run inside the backend
  (server/pasport_server/demo.py, /v1/demo/*, seeds in PSP_DEMO_DIR). A step is done only when the system says so.
  PRODUCT.md is the design brief. Stage texts are in web/src/i18n/stage.{bg,en}.json.
  D-12: the design system "The Protocol": DESIGN.md has the rules, web/src/tokens.css the values, PRODUCT.md the
  voice. No colour, font or radius outside the tokens; ember means "live, now" only; no cards, no shadows.
  D-13: qualified timestamps from B-Trust first (server/pasport_server/btrust.py, PHP twin in tools/btrust),
  FreeTSA and DigiCert as fallback. It is a paid service: off unless PSP_TSA_BTRUST=1, capped per day, and NEVER
  called from tests, e2e or local rehearsals (they verify a saved token).
  D-14: slide 7 of the deck is a walk-through of the real pages (wallet in a phone, board and /v in a laptop) over
  a simulated shift: the deck's control panel sets the badge's noise and the station's heat, the shift runs at
  1 s = 5 min, and the deck posts the whole state to every page with ?tour=<beat>, which reads web/src/tour/data.ts
  instead of IndexedDB and /v1 (tour/net.ts answers in the browser). Nothing there is signed or verified, and the
  slide and the pages say so.
  D-10: the product is called Vouch. The UI never says "паспорт": the worker's record is "история" / "history".
- `docs/setup.md`: the installed toolchain (Python 3.12 venv at `.venv`, PlatformIO in `~/.platformio`,
  npm cache), the proposed version locks, the applied Apache proxy and the TLS root for the firmware.
  Downloaded inputs (Monocypher 4.0.2, FreeTSA certs, TLS roots, license texts) are in `~/passport-setup/`.
- `docs/research.md`: Tab 1 (idea scoring, business, competition, roast, sources). Every number on a slide
  comes from there, from the spec or from our own measurements.
- `hardware/GUIDE.md`: the hardware person's guide (parts, wiring, assembly, HT-01..HT-14).
  `hardware/README.md`: measurement log (HT results, T90, calibration).
- The product is Vouch (D-10), but code names and formats keep the old spelling `pasport`: `pasport_server`,
  `pasport_core`, `PASPORT1`, MQTT `pasport/v1`, IndexedDB `pasport`. They are inside signed data; never rename them.
  The spec's tree is `pasport/`, and this checkout is `/var/www/passport`.

## Event rules
- LiberHack: all code is written during the event. Before H+0 this repo holds documents only: no code,
  no `vectors.json`, no lock files. The only commit before H+0 is the pre-event docs commit (2026-11-27);
  the first code commit is S0.1 at H+0.
- The repo is public on GitHub (boyanbgeorgiev/vouch). Never commit internal IPs, usernames, or details
  of other sites on this host. Those stay in local server config.
- Q-01 (may we use this spec and its precomputed vectors?) stays open until the opening. If the answer is no,
  the vectors are computed on the spot with `make_vectors.py`.
- Everything is written fresh at the event. Never read, copy or adapt code from other projects on this host.
- `secrets/root.key` never exists on this host (SPEC §5.1). `provision.py init-root` (S0.2), `provision.py device`,
  `calibrate.py` and `sim_badge.py --mic` run on the provisioning laptop that has the boards on USB (docs/decisions.md D-03).
  Claude sessions here write that code but never run it.
- passport.stampr.eu proxies everything to uvicorn on 127.0.0.1:8000; with no backend it answers 503
  (docs/setup.md). Start it with `--host 127.0.0.1 --proxy-headers --forwarded-allow-ips 127.0.0.1`.
  `secrets/`, `data/` and `.venv/` must never be web-reachable. Apache here serves other sites too, so run
  `apache2ctl configtest`, then reload, never restart.
