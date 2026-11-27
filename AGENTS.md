# AGENTS.md — Pasport firmware (LiberHack Ed. 2)

For Codex, GPT or any other coding agent working on the device firmware. Claude sessions read CLAUDE.md;
the hard rules here are the same.

Source of truth: spec/SPEC.md. If code and spec disagree, the spec wins.
If the spec is unclear: write TODO(SPEC): <question>, choose the simpler option that keeps the demo (SPEC §13)
working, and tell the team.

## Scope (docs/decisions.md D-05, changed 2026-11-27 22:45, see D-08)
The device application is written: `firmware/src/common`, `src/station`, `src/badge`, `include/config.h`,
`lib/pasport_core` wbgt/noise/counter, `tools/gen_aweight.py` and `tools/calibrate.py` (commits da149ad, be2b008,
de94a2e). It builds for both boards and the native tests pass, but it has **not run on a board yet**.
Bring-up steps and what to expect: `firmware/README.md`.

Your job now is bring-up on the real hardware, not a rewrite:
- flash, read the serial log, fix what the hardware shows. Keep changes small and say what you changed.
- pins, sensor quirks and timing in `firmware/include/config.h`, `src/station`, `src/badge`.
- `firmware/include/secrets.h` (local only).
Do not restructure `src/common` (state machine, queue, MQTT stop-and-wait): tell Boyan first.

You do not touch (owned by Boyan): `firmware/lib/monocypher`, `firmware/lib/pasport_core` packet, cert, sha256 and
seal, `spec/vectors.json`, `server/`, `web/`, and the other `tools/`. Packets and certificates are built,
signed and checked only through the functions declared in the pasport_core C API header. Never assemble D-01 or
D-02 bytes by hand. If you need something the header does not offer, ask Boyan.

## Read first
SPEC §3 (hardware and pins), §4.1–4.3 (formats, read-only for you), §5.1–5.2 (keys, serial protocol), §6 (algorithms),
§7 (firmware), §8.3 (API), §12.2 (numeric vectors), and spec/mqtt.md (the MQTT contract). Wiring and bench tests: hardware/GUIDE.md.

## Hard rules
1. Never change D-01..D-09 layouts, context strings (PASPORT1, PSPRTCRT, PSPHOLD1, PSPHCOM1) or reason codes.
2. Monocypher: only `crypto_ed25519_*` from optional/monocypher-ed25519. Never `crypto_eddsa_*` (BLAKE2b, incompatible).
3. Never log or print seeds, the root key, claim codes, Wi-Fi passwords or badge values. Packet hex only with
   `-DPSP_DEBUG`. Never record, store or send audio: only the numbers from A-07 leave the badge.
4. `KEYGEN` uses `esp_fill_random` with Wi-Fi on. The device seed never leaves NVS and there is no export command.
5. A device without synced time does not sign (N-11). A sensor error gives NaN and a warning, never 0 (N-04).
6. No new libraries outside SPEC §10.2 without asking. Code, identifiers and comments in English.
7. Pins: DOIT ESP32 DevKit V1 as in SPEC §3 / hardware/GUIDE.md. No other pins without telling Boyan.
   Those pins do not apply to the Arduino Nano ESP32 (ESP32-S3).
8. A task is done only when its validation in SPEC §11 passes.

## Network (D-01 and D-06, deviates from SPEC §2.3 and §7.6)
Devices reach the server over the hotspot's mobile data, not LAN HTTP. MQTT and HTTPS both use TLS with the
ISRG Root X1 certificate as the only trust anchor: https://letsencrypt.org/certs/isrgrootx1.pem
(SHA-256 `22b557a27055b33606b6559f37703928d3e4ad79f110b407d04986e1843543d1`).
- Packets go over MQTT: `wss://passport.stampr.eu/mqtt` with the esp-mqtt client built into the core, client id =
  device_id, user `pasport-device`, password `PSP_MQTT_PASS` in `include/secrets.h` (from Boyan, never in git).
  Topics, batches, acks, status/LWT and the client settings are defined only in spec/mqtt.md.
- HTTPS to `https://passport.stampr.eu` (NVS key `url`) stays for the cases in spec/mqtt.md §5. Plain HTTP gets a
  308 redirect, which `HTTPClient` does not follow for POST, so use `WiFiClientSecure`. Details: docs/setup.md.

## Commands
```
cd firmware
pio test -e native                  # host tests, including the wbgt numeric vectors
pio run -e station -t upload        # or -e badge
pio device monitor -b 115200
```
`firmware/include/secrets.h` (Wi-Fi) is gitignored: copy `secrets.h.example` and fill it in locally.

## Git
The repo is public. Never commit secrets, internal IP addresses or credentials. Small commits, `git pull --rebase`
before every push, and only your own files (scope above).
