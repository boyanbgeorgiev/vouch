// SPDX-License-Identifier: AGPL-3.0-or-later
// The eight scenes of the stage (D-11). Each one explains a step in plain words, lets the presenter do it,
// shows what really happened, and keeps the bytes behind it one tap away ("под капака").
import QRCode from "qrcode";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import type { BundleResult } from "../../core/bundle";
import { base64UrlToBytes, bytesToHex, hexToBytes, view } from "../../core/bytes";
import { parseCert, verifyCert } from "../../core/cert";
import { applyHolders } from "../../core/holder";
import { packetHash, parsePacket } from "../../core/packet";
import { ROOT_KEY_ID_HEX, ROOT_PUB_HEX } from "../../core/root_pub";
import { openShare, parseShareFragment } from "../../core/share";
import { parseTimeStampResp } from "../../core/tsa";
import { verifyPacket } from "../../core/verify";
import { wbgt, WORKLOAD_M, type Workload } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { heatTone, Status, type Tone } from "../../ui/ui";
import { verifyInWorker } from "../verify/client";
import { addHolderCard, createShare, endShift, pairBadge, startShift, stopShare } from "../wallet/logic";
import type { DayRow } from "../wallet/store";
import { type Devices, type Live, usePoll, type WalletView } from "./data";
import { type ByteField, Bytes, Check, Facts, Framed, Hood, short, Tree } from "./parts";

export interface SceneProps {
  live: Live;
  wallet: WalletView;
  token: string;
  /** the presenter's key was accepted by the server */
  presenter: boolean;
  /** show the doctor's phone with this share */
  openDoctor: () => void;
  doctorOpened: boolean;
  /** B-04: real devices or the demo devices; every scene takes its station and badge from here */
  devices: Devices;
}

const ROOT = hexToBytes(ROOT_PUB_HEX);
const FINGERPRINT = ROOT_KEY_ID_HEX.match(/.{4}/g)?.join("-") ?? ROOT_KEY_ID_HEX;
const BAND_TONE: Record<string, Tone> = { green: "green", yellow: "yellow", orange: "orange", red: "red" };
const nowS = () => Math.floor(Date.now() / 1000);

function useNow(): number {
  const [now, setNow] = useState(nowS);
  useEffect(() => {
    const id = setInterval(() => setNow(nowS()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** A button action with a busy state and a readable failure. */
function useAction(): { busy: boolean; error: string | null; run: (fn: () => Promise<unknown>) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const reason = (e as { reason?: string; status?: number; code?: string }) ?? {};
      setError(reason.reason ?? (reason.status === 401 ? "key" : reason.code ?? "unexpected"));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function Problem({ error }: { error: string | null }) {
  const { t } = useI18n();
  if (!error) return null;
  const key = `stage.error.${error}`;
  const text = t(key);
  return <p className="stage-problem" role="alert">{text === key ? t("stage.error.unexpected", { code: error }) : text}</p>;
}

function NeedKey({ presenter }: { presenter: boolean }) {
  const { t } = useI18n();
  return presenter ? null : <p className="stage-needkey">{t("stage.needkey")}</p>;
}

/** The wallet holds a badge of the other mode: say so, never mix a real badge with the demo station or back. */
function Mismatch({ devices }: { devices: Devices }) {
  const { t } = useI18n();
  return devices.mismatch ? <p className="stage-problem" role="alert">{t(devices.mode === "sim" ? "stage.mismatch.sim" : "stage.mismatch.hw")}</p> : null;
}

function Lede({ children }: { children: ReactNode }) {
  return <p className="scene-lede">{children}</p>;
}

/** One choice out of a few, always with the number it stands for. */
function Choice({ label, value, options, onPick, disabled }: { label: string; value: string; options: { id: string; text: string }[]; onPick: (id: string) => void; disabled?: boolean }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      <span className="choice-label">{label}</span>
      {options.map((o) => (
        <button key={o.id} type="button" className={o.id === value ? "choice-btn choice-on" : "choice-btn"} aria-pressed={o.id === value} disabled={disabled} onClick={() => onPick(o.id)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}

/** The presenter changes the world around the demo devices: how loud, how hot. */
export function World({ live, token, presenter }: Pick<SceneProps, "live" | "token" | "presenter">) {
  const { t } = useI18n();
  const act = useAction();
  const demo = live.demo;
  if (!demo?.configured) return null;
  const set = (body: { noise?: string; heat?: string }) => act.run(() => api.demoLevels(token, body).then(live.refresh));
  return (
    <div className="world">
      <Choice label={t("stage.world.noise")} value={demo.noise} disabled={!presenter || act.busy} onPick={(noise) => void set({ noise })}
        options={["quiet", "site", "hammer"].map((id) => ({ id, text: t(`stage.world.noise.${id}`, { db: demo.noise_levels[id] ?? 0 }) }))} />
      <Choice label={t("stage.world.heat")} value={demo.heat} disabled={!presenter || act.busy} onPick={(heat) => void set({ heat })}
        options={["room", "hot", "extreme"].map((id) => ({ id, text: t(`stage.world.heat.${id}`) }))} />
      <Problem error={act.error} />
    </div>
  );
}

// ---- 1. the devices ---------------------------------------------------------------------------------

const CERT_FIELDS = (t: (k: string) => string, c: ReturnType<typeof parseCert>, date: (u: number) => string): ByteField[] => [
  { key: "ver", from: 0, to: 1, label: t("stage.f.version"), value: String(c.certVersion) },
  { key: "type", from: 1, to: 2, label: t("stage.f.type"), value: t(c.deviceType === 1 ? "device.station" : "device.badge") },
  { key: "flags", from: 2, to: 4, label: t("stage.f.flags"), value: [c.demo ? "DEMO" : null, c.outdoor ? "OUTDOOR" : null, c.uncalibrated ? "UNCALIBRATED" : null].filter(Boolean).join(", ") || "0" },
  { key: "pub", from: 4, to: 36, label: t("stage.f.device_pub") },
  { key: "site", from: 36, to: 44, label: t("stage.f.site"), value: c.siteCode || "—" },
  { key: "issued", from: 44, to: 48, label: t("stage.f.issued"), value: date(c.issuedAt) },
  { key: "timing", from: 48, to: 54, label: t("stage.f.timing"), value: `${c.intervalS} s · ×${c.timeScale}` },
  { key: "root", from: 54, to: 66, label: t("stage.f.root_id"), value: <span className="mono">{bytesToHex(c.rootKeyId)}</span> },
  { key: "sig", from: 66, to: 130, label: t("stage.f.root_sig") },
];

export function SceneDevices({ live, wallet, token, presenter, devices }: SceneProps) {
  const { t, time, dateTime } = useI18n();
  const act = useAction();
  const now = useNow();
  const demo = live.demo;
  const sim = devices.mode === "sim";
  const stationId = devices.station?.id ?? null;
  const latest = usePoll(() => (stationId ? api.stationLatest(stationId) : Promise.reject(new Error("no station"))), 3000);
  const badgeRow = wallet.snap.packets.find((p) => p.type === 2 && p.device_id === devices.badgeId) ?? null;
  const badgeAge = badgeRow ? Math.max(0, now - badgeRow.time) : null;
  const [cert, setCert] = useState<Uint8Array | null>(null);
  useEffect(() => {
    setCert(null);
    if (stationId) api.cert(stationId).then(setCert, () => undefined);
  }, [stationId]);
  const parsed = useMemo(() => (cert ? parseCert(cert) : null), [cert]);
  const certOk = cert ? verifyCert(cert, ROOT) === null : null;
  const last = devices.station?.lastTime ?? null;
  const age = last === null ? null : Math.max(0, now - last);
  const wbgtNow = devices.station?.fresh && latest.data?.derived.wbgt != null ? latest.data.derived.wbgt + (live.status?.demo_offset_c ?? 0) : null;

  return (
    <>
      <Lede>{t("stage.s1.lede")}</Lede>
      <div className="duo">
        <section>
          <h2>{t("stage.s1.station")}</h2>
          <p>{t("stage.s1.station.text")}</p>
          <Facts rows={[
            [t("stage.id"), <span className="mono">{stationId ?? "—"}</span>],
            [t("stage.s1.state"), devices.station?.fresh ? <Status tone="green">{t("stage.s1.sending", { s: age ?? 0 })}</Status> : <Status tone="grey">{t("stage.s1.silent")}</Status>],
            ["WBGT", wbgtNow !== null ? `${wbgtNow.toFixed(1)} °C` : "—"],
          ]} />
        </section>
        <section>
          <h2>{t("stage.s1.badge")}</h2>
          <p>{t("stage.s1.badge.text")}</p>
          {sim ? (
            <Facts rows={[
              [t("stage.id"), <span className="mono">{demo?.badge_id ?? "—"}</span>],
              [t("stage.s1.state"), demo?.running ? (demo.badge_paired ? <Status tone="green">{t("stage.s1.badge.sending")}</Status> : <Status tone="yellow">{t("stage.s1.badge.waiting")}</Status>) : <Status tone="grey">{t("stage.s1.silent")}</Status>],
              [t("stage.world.noise"), demo ? `${demo.noise_levels[demo.noise] ?? "—"} dB(A)` : "—"],
            ]} />
          ) : (
            <Facts rows={[
              [t("stage.id"), <span className="mono">{devices.badgeId ?? "—"}</span>],
              [t("stage.s1.state"), !devices.badgeId ? <Status tone="yellow">{t("stage.s1.badge.hw.unpaired")}</Status>
                : badgeAge !== null && badgeAge <= 180 ? <Status tone="green">{t("stage.s1.badge.hw.sending", { s: badgeAge })}</Status>
                : <Status tone="grey">{t("stage.s1.silent")}</Status>],
            ]} />
          )}
        </section>
      </div>

      {!sim && devices.realStations.length > 1 ? (
        <div className="choice" role="group" aria-label={t("stage.s1.pick")}>
          <span className="choice-label">{t("stage.s1.pick")}</span>
          {devices.realStations.map((s) => (
            <button key={s.id} type="button" className={s.id === stationId ? "choice-btn choice-on" : "choice-btn"} aria-pressed={s.id === stationId} onClick={() => devices.pickStation(s.id)}>
              {s.label} <span className="mono">{s.id.slice(0, 6)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {!sim && devices.realStations.length === 0 ? <p className="stage-note">{t("stage.s1.hw.none")}</p> : null}
      <Mismatch devices={devices} />

      {sim && demo && !demo.configured ? (
        <div className="stage-note">
          <strong>{t("stage.s1.unconfigured")}</strong>
          <ul>{demo.missing.map((m) => <li key={m}>{t(`stage.s1.missing.${m}`)}</li>)}</ul>
          <p>{t("stage.s1.unconfigured.how")}</p>
        </div>
      ) : null}

      {sim && demo?.configured ? (
        <div className="stage-actions">
          {demo.running ? (
            <button type="button" className="btn" disabled={!presenter || act.busy} onClick={() => void act.run(() => api.demoStop(token).then(live.refresh))}>{t("stage.s1.stop")}</button>
          ) : (
            <button type="button" className="btn btn-primary btn-go" disabled={!presenter || act.busy} onClick={() => void act.run(() => api.demoStart(token, {}).then(live.refresh))}>{t("stage.s1.start")}</button>
          )}
          {demo.running && demo.until ? <span className="muted">{t("stage.s1.until", { at: time(demo.until) })}</span> : null}
          {demo.running && !demo.station_on_site ? <span className="stage-problem">{t("stage.s1.offsite")}</span> : null}
        </div>
      ) : null}
      {sim ? <NeedKey presenter={presenter} /> : null}
      <Problem error={act.error} />
      {sim ? <World live={live} token={token} presenter={presenter} /> : null}
      <p className="scene-honest">{t(sim ? "stage.s1.honest" : "stage.s1.hw.honest")}</p>

      <Hood label={t("stage.hood.cert")}>
        {cert && parsed ? (
          <>
            <ul className="checks">
              <Check state={certOk ? "ok" : "fail"} detail={<>{t("stage.root")} <span className="mono">{FINGERPRINT}</span></>}>{t("stage.s1.cert.ok")}</Check>
            </ul>
            <Bytes bytes={cert} fields={CERT_FIELDS(t, parsed, dateTime)} />
            <p className="muted">{t("stage.s1.cert.note")}</p>
          </>
        ) : <p className="muted">{t("stage.nodata")}</p>}
      </Hood>
    </>
  );
}

// ---- 2. a signed record -----------------------------------------------------------------------------

export function ScenePacket({ devices }: SceneProps) {
  const { t, time, num } = useI18n();
  const stationId = devices.station?.id ?? null;
  const latest = usePoll(() => (stationId ? api.stationLatest(stationId) : Promise.reject(new Error("no station"))), 2000);
  const [cert, setCert] = useState<Uint8Array | null>(null);
  const [forged, setForged] = useState(false);
  useEffect(() => {
    if (stationId) api.cert(stationId).then(setCert, () => undefined);
  }, [stationId]);

  const real = useMemo(() => (latest.data ? hexToBytes(latest.data.packet) : null), [latest.data]);
  // the forgery: someone lowers the globe temperature by 10 °C after the device signed the record
  const shown = useMemo(() => {
    if (!real || !forged) return real;
    const copy = real.slice();
    view(copy).setFloat32(18, view(copy).getFloat32(18, true) - 10, true);
    return copy;
  }, [real, forged]);
  const p = shown ? parsePacket(shown) : null;
  const code = shown && cert ? verifyPacket(shown, () => cert, ROOT) : null;
  const outdoor = cert ? parseCert(cert).outdoor : false;
  const index = p ? wbgt(p.values[0], p.values[1], p.values[2], outdoor) : null;
  const ok = !!shown && !!cert && code === null;
  const changedByte = forged && real && shown ? [18, 19, 20, 21].find((i) => real[i] !== shown[i]) : undefined;

  if (!stationId || !p || !shown) return (<><Lede>{t("stage.s2.lede")}</Lede><p className="stage-note">{t("stage.s2.none")}</p></>);
  const fields: ByteField[] = [
    { key: "ver", from: 0, to: 1, label: t("stage.f.version"), value: String(p.version) },
    { key: "type", from: 1, to: 2, label: t("stage.f.type"), value: t("device.station") },
    { key: "id", from: 2, to: 10, label: t("stage.f.device_id") },
    { key: "counter", from: 10, to: 14, label: t("stage.f.counter"), value: String(p.counter) },
    { key: "time", from: 14, to: 18, label: t("stage.f.time"), value: time(p.time) },
    { key: "values", from: 18, to: 34, label: t("stage.f.values"), value: `Tg ${num(p.values[0])} · Tnwb ${num(p.values[1])} · Ta ${num(p.values[2])} · RH ${num(p.values[3], 0)}` },
    { key: "link", from: 34, to: 66, label: t("stage.f.linked") },
    { key: "sig", from: 66, to: 130, label: t("stage.f.signature") },
  ];

  return (
    <>
      <Lede>{t("stage.s2.lede")}</Lede>
      <div className={`record ${ok ? "record-ok" : "record-bad"}`} aria-live="polite">
        <div className="record-head">
          <span>{t("stage.s2.record", { n: p.counter, at: time(p.time) })}</span>
          {ok ? <Status tone="green">{t("stage.s2.genuine")}</Status> : <Status tone="red">{t("stage.s2.forged")}</Status>}
        </div>
        <div className="reading">
          <div><span className="reading-k">{t("stage.s2.tg")}</span><span className={`reading-v ${forged ? "reading-forged" : ""}`}>{num(p.values[0])} °C</span></div>
          <div><span className="reading-k">{t("stage.s2.tnwb")}</span><span className="reading-v">{num(p.values[1])} °C</span></div>
          <div><span className="reading-k">{t("stage.s2.ta")}</span><span className="reading-v">{num(p.values[2])} °C</span></div>
          <div><span className="reading-k">{t("stage.s2.rh")}</span><span className="reading-v">{num(p.values[3], 0)} %</span></div>
          <div className="reading-sum"><span className="reading-k">WBGT</span><span className="reading-v">{index === null ? "—" : `${num(index)} °C`}</span></div>
        </div>
        <p className="muted">{t(outdoor ? "stage.s2.formula.out" : "stage.s2.formula.in")}</p>
        <ul className="checks">
          <Check state={ok ? "ok" : "fail"} detail={ok ? t("stage.s2.sig.detail") : `E-05 ${t("code.E-05")}`}>{t(ok ? "stage.s2.sig" : "stage.s2.sig.bad")}</Check>
          <Check state={cert && verifyCert(cert, ROOT) === null ? "ok" : "fail"} detail={<>{t("stage.root")} <span className="mono">{FINGERPRINT}</span></>}>{t("stage.s2.cert")}</Check>
        </ul>
        <div className="stage-actions">
          {forged ? (
            <button type="button" className="btn" onClick={() => setForged(false)}>{t("stage.s2.restore")}</button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={() => setForged(true)}>{t("stage.s2.forge")}</button>
          )}
          <span className="muted">{t("stage.s2.forge.help")}</span>
        </div>
      </div>

      <h2>{t("stage.s2.board")}</h2>
      <Framed src="/board" title={t("stage.s2.board")} base={1100} wide />

      <Hood label={t("stage.hood.packet")}>
        <Bytes bytes={shown} fields={fields} changed={changedByte} />
        <p className="muted">{t("stage.s2.hood.note")}</p>
      </Hood>
    </>
  );
}

// ---- 3. pairing -------------------------------------------------------------------------------------

export function ScenePair({ live, wallet, token, presenter, devices }: SceneProps) {
  const { t } = useI18n();
  const act = useAction();
  const [qr, setQr] = useState<string | null>(null);
  const pairing = wallet.snap.pairing;
  const holder = wallet.snap.holder;

  const pairHere = () => act.run(async () => {
    const claim = await api.demoClaim(token);
    await wallet.act((deps) => pairBadge(deps, claim.device_id, claim.claim_code));
    try {
      const card = await api.demoHolderCard(token);
      await wallet.act((deps) => addHolderCard(deps, card.card));
    } catch {
      /* no holder card on the server: the wallet asks for it, the days are yellow (W-15) */
    }
    live.refresh();
  });
  // the holder card is a QR picture made on the provisioning laptop; reading it here keeps the name off the server
  const loadCard = (file: File) => act.run(async () => {
    const { default: QrScanner } = await import("qr-scanner");
    let text: string;
    try {
      text = (await QrScanner.scanImage(file, { returnDetailedScanResult: true })).data;
    } catch {
      throw { reason: "card_unreadable" };
    }
    await wallet.act((deps) => addHolderCard(deps, text));
  });
  const showQr = () => act.run(async () => {
    const claim = await api.demoClaim(token);
    setQr(await QRCode.toDataURL(claim.payload, { errorCorrectionLevel: "M", margin: 2, width: 520 }));
  });

  return (
    <>
      <Lede>{t("stage.s3.lede")}</Lede>
      <ul className="checks">
        <Check state={pairing ? "ok" : "todo"} detail={pairing ? <span className="mono">{pairing.device_id}</span> : t("stage.s3.pair.todo")}>{t("stage.s3.pair")}</Check>
        <Check state={pairing ? "ok" : "todo"} detail={pairing ? t("stage.s3.inbox.detail", { id: short(pairing.inbox_id, 4, 2) }) : null}>{t("stage.s3.inbox")}</Check>
        <Check state={holder ? "ok" : pairing ? "wait" : "todo"} detail={holder ? t("stage.s3.holder.detail", { name: holder.name, issuer: holder.issuer }) : t("stage.s3.holder.none")}>{t("stage.s3.holder")}</Check>
      </ul>
      <Mismatch devices={devices} />
      {devices.mode === "hardware" ? <p className="stage-note">{t("stage.s3.hw.how")}</p> : null}
      <div className="stage-actions">
        {devices.mode === "sim" ? (
          <>
            <button type="button" className={pairing ? "btn" : "btn btn-primary btn-go"} disabled={!presenter || act.busy || !live.demo?.configured} onClick={() => void pairHere()}>
              {t(pairing ? "stage.s3.again" : "stage.s3.here")}
            </button>
            <button type="button" className="btn" disabled={!presenter || act.busy || !live.demo?.configured} onClick={() => void showQr()}>{t("stage.s3.qr")}</button>
          </>
        ) : null}
        {pairing && !holder ? (
          <label className="btn stage-file">
            {t("stage.s3.card")}
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadCard(f); e.target.value = ""; }} />
          </label>
        ) : null}
      </div>
      {devices.mode === "sim" ? <NeedKey presenter={presenter} /> : null}
      <Problem error={act.error} />
      {qr ? (
        <div className="qr-block">
          <img src={qr} alt={t("stage.s3.qr.alt")} />
          <p>{t("stage.s3.qr.help")}</p>
        </div>
      ) : null}

      <h2>{t("stage.who")}</h2>
      <Facts rows={[
        [t("stage.party.phone"), t("stage.s3.who.phone")],
        [t("stage.party.relay"), t("stage.s3.who.relay")],
        [t("stage.party.site"), t("stage.s3.who.site")],
      ]} />

      <Hood label={t("stage.hood.pair")}>
        <pre className="mono code">{`POST /v1/relay/pair
{ "device_id": "${pairing?.device_id ?? "…"}",
  "claim_code": "•••• •••• ••••",
  "recipient_pub": "${pairing?.x25519_pub ? short(pairing.x25519_pub) : "X25519 …"}" }`}</pre>
        <p className="muted">{t("stage.s3.hood.note")}</p>
      </Hood>
    </>
  );
}

// ---- 4. the shift -----------------------------------------------------------------------------------

export function SceneShift({ live, wallet, token, presenter, devices }: SceneProps) {
  const { t, time, num } = useI18n();
  const act = useAction();
  const [workload, setWorkload] = useState<Workload>("heavy");
  const [acclimatized, setAcclimatized] = useState(true);
  const { snap } = wallet;
  const today = snap.today;
  const stationId = devices.station?.id ?? null;
  const shift = snap.shift;
  const since = shift?.t_start ?? 0;
  const rows = snap.packets.filter((p) => p.time >= since).slice(0, 8);
  const stationHashes = useMemo(() => new Set(snap.packets.filter((p) => p.type === 1).map((p) => p.hash)), [snap.packets]);
  const newestBadge = snap.packets.find((p) => p.type === 2) ?? null;
  const linked = newestBadge ? bytesToHex(parsePacket(newestBadge.raw).linkedHash) : null;
  const inShift = snap.packets.filter((p) => p.time >= since);

  return (
    <>
      <Lede>{t("stage.s4.lede")}</Lede>
      {!shift ? (
        <div className="stage-form">
          <Choice label={t("stage.s4.workload")} value={workload} onPick={(w) => setWorkload(w as Workload)}
            options={(Object.keys(WORKLOAD_M) as Workload[]).filter((w) => w !== "rest").map((id) => ({ id, text: t(`workload.${id}`) }))} />
          <Choice label={t("stage.s4.acclimatized")} value={acclimatized ? "yes" : "no"} onPick={(v) => setAcclimatized(v === "yes")}
            options={[{ id: "yes", text: t("decl.acclimatized") }, { id: "no", text: t("decl.unacclimatized") }]} />
          <div className="stage-actions">
            <Mismatch devices={devices} />
            <button type="button" className="btn btn-primary btn-go" disabled={act.busy || !snap.pairing || !stationId || devices.mismatch}
              onClick={() => void act.run(() => wallet.act((deps) => startShift(deps, stationId!, { workload, clothing: "work", acclimatized })))}>
              {t("stage.s4.start")}
            </button>
            {!snap.pairing ? <span className="muted">{t("stage.s4.pairfirst")}</span> : null}
            {devices.station ? <span className="muted">{t("stage.s4.at", { station: devices.station.label })}</span> : null}
          </div>
          <p className="scene-honest">{t("code.I-02")}</p>
        </div>
      ) : (
        <div className="meters" aria-live="polite">
          <div className="meter">
            <span className="meter-k">{t("stage.s4.dose")}</span>
            <span className="meter-v">{today?.dosePercent == null ? "—" : <>{num(today.dosePercent, 0)}<small> %</small></>}</span>
            <div className="dose-bar"><div className={`dose-fill tone-bg-${today?.band ? BAND_TONE[today.band] : "grey"}`} style={{ width: `${Math.min(100, today?.dosePercent ?? 0)}%` }} /></div>
            <span className="muted">{t("stage.s4.dose.help")}</span>
          </div>
          <div className="meter">
            <span className="meter-k">{t("stage.s4.now")}</span>
            <span className="meter-v">{today?.laeqNow == null ? "—" : <>{num(today.laeqNow)}<small> dB(A)</small></>}</span>
            {today?.laeqBand ? <Status tone={BAND_TONE[today.laeqBand]!}>{t(`noise.band.${today.laeqBand}`)}</Status> : null}
          </div>
          <div className="meter">
            <span className="meter-k">{t("stage.s4.heat")}</span>
            <span className="meter-v">{today?.heat?.wbgt == null ? "—" : <>{num(today.heat.wbgt + (live.status?.demo_offset_c ?? 0))}<small> °C</small></>}</span>
            {today?.heat ? <Status tone={heatTone(today.heat.status.state)}>{t(today.heat.status.messageKey)}</Status> : null}
          </div>
        </div>
      )}
      <Problem error={act.error} />
      {shift && devices.mode === "sim" ? <World live={live} token={token} presenter={presenter} /> : null}

      {shift ? (
        <>
          <h2>{t("stage.s4.feed", { badge: inShift.filter((p) => p.type === 2).length, station: inShift.filter((p) => p.type === 1).length })}</h2>
          <table className="feed">
            <thead><tr><th>{t("stage.s4.col.time")}</th><th>{t("stage.s4.col.from")}</th><th>{t("stage.s4.col.value")}</th><th>{t("stage.s4.col.proof")}</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const p = parsePacket(r.raw);
                const link = r.type === 2 && stationHashes.has(bytesToHex(p.linkedHash));
                return (
                  <tr key={r.hash}>
                    <td className="mono">{time(r.time)}</td>
                    <td>{t(r.type === 1 ? "stage.s4.from.station" : "stage.s4.from.badge")}</td>
                    <td>{r.type === 1 ? `Tg ${num(p.values[0])} °C · Tnwb ${num(p.values[1])} °C` : `${num(p.values[0])} dB(A)`}</td>
                    <td>✓ {t("stage.s4.signed")}{link ? ` · ${t("stage.s4.linked")}` : ""}</td>
                  </tr>
                );
              })}
              {rows.length === 0 ? <tr><td colSpan={4} className="muted">{t("stage.s4.feed.wait")}</td></tr> : null}
            </tbody>
          </table>
          <p className="muted">{t("stage.s4.feed.note")}</p>
        </>
      ) : null}

      <Hood label={t("stage.hood.shift")}>
        <ul className="checks">
          <Check state={linked && stationHashes.has(linked) ? "ok" : "wait"} detail={linked ? <span className="mono">{short(linked)}</span> : null}>{t("stage.s4.hood.link")}</Check>
        </ul>
        <p className="muted">{t("stage.s4.hood.dose")}</p>
        <p className="muted">{t("stage.s4.hood.relay")}</p>
      </Hood>
    </>
  );
}

// ---- 5. sealing the day -----------------------------------------------------------------------------

function useDayLeaves(wallet: WalletView, day: DayRow | null): Uint8Array[] {
  const [leaves, setLeaves] = useState<Uint8Array[]>([]);
  const key = day ? `${day.day_id}:${day.root}` : "";
  useEffect(() => {
    let alive = true;
    if (!day || !wallet.deps || day.leaves.length === 0) return setLeaves([]);
    wallet.deps.store.packetsByHash(day.leaves).then((rows) => {
      const by = new Map(rows.map((r) => [r.hash, r.raw]));
      if (alive) setLeaves(day.leaves.map((h) => by.get(h)).filter((x): x is Uint8Array => !!x));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, wallet.deps]);
  return leaves;
}

export function SceneSeal({ live, wallet, devices }: SceneProps) {
  const { t, date, dateTimeUtc } = useI18n();
  const act = useAction();
  const now = useNow();
  const { snap } = wallet;
  const day = snap.days[0] ?? null;
  const leaves = useDayLeaves(wallet, day);
  const interval = devices.station?.intervalS ?? live.demo?.interval_s ?? 10;
  const closing = day?.status === "closing";
  const sealed = day?.status === "sealed";
  const waitLeft = day && closing ? Math.max(0, day.t_end + 2 * interval - now) : 0;
  const station = leaves.filter((l) => l[1] === 1).length;
  const token = useMemo(() => {
    const tsr = day?.tsa[0]?.tsr;
    if (!tsr) return null;
    try {
      const der = base64UrlToBytes(tsr);
      return { info: parseTimeStampResp(der), size: der.length };
    } catch {
      return null;
    }
  }, [day?.tsa]);
  const imprintOk = !!token && !!day && bytesToHex(token.info.imprint) === day.root;

  return (
    <>
      <Lede>{t("stage.s5.lede")}</Lede>
      {snap.shift ? (
        <div className="stage-actions">
          <button type="button" className="btn btn-primary btn-go" disabled={act.busy}
            onClick={() => void act.run(() => wallet.act((deps) => endShift(deps, date(snap.shift!.t_start))))}>
            {t("stage.s5.end")}
          </button>
          <span className="muted">{t("stage.s5.end.help")}</span>
        </div>
      ) : null}
      <Problem error={act.error} />

      {day ? (
        <>
          <h2>{t("stage.s5.process", { day: day.label })}</h2>
          <ol className="checks checks-steps" aria-live="polite">
            <Check state={closing ? "wait" : "ok"} detail={closing ? t("stage.s5.wait.detail", { s: waitLeft }) : null}>{t("stage.s5.wait")}</Check>
            <Check state={closing ? "todo" : "ok"} detail={closing ? null : t("stage.s5.order.detail", { n: day.leaf_count, station, badge: Math.max(0, day.leaf_count - station) })}>{t("stage.s5.order")}</Check>
            <Check state={day.root ? "ok" : "todo"} detail={day.root ? <span className="mono">{day.root}</span> : null}>{t("stage.s5.root")}</Check>
            <Check state={sealed ? "ok" : day.status === "sealed_no_tsa" ? "fail" : "todo"}
              detail={sealed && day.tsa[0] ? t("stage.s5.tsa.detail", { tsa: t(`tsa.${day.tsa[0].tsa}`), at: dateTimeUtc(day.tsa[0].gen_time) }) : day.status === "sealed_no_tsa" ? t("stage.s5.tsa.none") : null}>
              {t("stage.s5.tsa")}
            </Check>
          </ol>
          {leaves.length > 0 ? (
            <>
              <h2>{t("stage.s5.tree")}</h2>
              <Tree leaves={leaves} labels={{ root: t("stage.s5.tree.root"), records: (n) => t("stage.s5.tree.records", { n }), more: t("stage.s5.tree.more", { n: leaves.length }) }} />
              <p className="muted">{t("stage.s5.tree.note")}</p>
            </>
          ) : null}
          {sealed ? <p className="scene-honest">{t("stage.s5.sent")}</p> : null}
        </>
      ) : !snap.shift ? <p className="stage-note">{t("stage.s5.none")}</p> : null}

      <Hood label={t("stage.hood.seal")}>
        {token && day ? (
          <>
            <ul className="checks">
              <Check state={imprintOk ? "ok" : "fail"} detail={<span className="mono">{bytesToHex(token.info.imprint)}</span>}>{t("stage.s5.hood.imprint")}</Check>
            </ul>
            <Facts rows={[
              [t("stage.s5.hood.gentime"), `${dateTimeUtc(token.info.genTime)} UTC`],
              [t("stage.s5.hood.serial"), <span className="mono">{short(token.info.serial, 10, 4)}</span>],
              [t("stage.s5.hood.alg"), <span className="mono">SHA-256 ({token.info.hashAlgorithm})</span>],
              [t("stage.s5.hood.size"), `${token.size} B`],
            ]} />
          </>
        ) : null}
        <p className="muted">{t("stage.s5.hood.rule")}</p>
      </Hood>
    </>
  );
}

// ---- 6. sharing -------------------------------------------------------------------------------------

export function SceneShare({ wallet }: SceneProps) {
  const { t, dateTime } = useI18n();
  const act = useAction();
  const { snap } = wallet;
  const share = snap.shares[0] ?? null;
  const sealedDays = snap.days.filter((d) => d.status === "sealed" || d.status === "sealed_no_tsa").slice(0, 5);
  const [qr, setQr] = useState("");
  const [envelope, setEnvelope] = useState<Uint8Array | null>(null);
  useEffect(() => {
    setQr("");
    setEnvelope(null);
    if (!share) return;
    QRCode.toDataURL(share.url, { errorCorrectionLevel: "M", margin: 2, width: 640 }).then(setQr, () => setQr(""));
    api.readShare(share.share_id).then(setEnvelope, () => undefined);
  }, [share?.share_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [base, key] = share ? share.url.split("&k=") : ["", ""];

  return (
    <>
      <Lede>{t("stage.s6.lede")}</Lede>
      {!share ? (
        <div className="stage-actions">
          <button type="button" className="btn btn-primary btn-go" disabled={act.busy || sealedDays.length === 0}
            onClick={() => void act.run(() => wallet.act((deps) => createShare(deps, sealedDays.map((d) => d.day_id), "both", 7, undefined, window.location.origin)))}>
            {t("stage.s6.create", { n: sealedDays.length })}
          </button>
          {sealedDays.length === 0 ? <span className="muted">{t("stage.s6.nodays")}</span> : <span className="muted">{t("stage.s6.create.help")}</span>}
        </div>
      ) : (
        <div className="share-show">
          {qr ? <img className="share-qr" src={qr} alt={t("share.qr.alt")} /> : null}
          <div>
            <h2>{t("stage.s6.link")}</h2>
            <p className="link-anatomy mono"><span className="link-open">{base}</span><span className="link-secret">&amp;k={key}</span></p>
            <ul className="legend">
              <li><span className="swatch link-open" aria-hidden="true" />{t("stage.s6.link.open")}</li>
              <li><span className="swatch link-secret" aria-hidden="true" />{t("stage.s6.link.secret")}</li>
            </ul>
            <p>{t("stage.s6.until", { n: share.day_ids.length, until: dateTime(share.expires_at) })}</p>
            <button type="button" className="btn btn-danger" disabled={act.busy} onClick={() => void act.run(() => wallet.act((deps) => stopShare(deps, share.share_id)))}>{t("share.stop")}</button>
          </div>
        </div>
      )}
      <Problem error={act.error} />

      {share && envelope ? (
        <>
          <h2>{t("stage.s6.server")}</h2>
          <p className="mono cipher">{bytesToHex(envelope.slice(0, 120))}…</p>
          <p className="muted">{t("stage.s6.server.note", { size: envelope.length })}</p>
        </>
      ) : null}

      <Hood label={t("stage.hood.share")}>
        <Facts rows={[
          [t("stage.s6.hood.format"), <span className="mono">PSH1 · flags · nonce 24 B · XChaCha20-Poly1305</span>],
          [t("stage.s6.hood.inside"), t("stage.s6.hood.inside.text")],
          [t("stage.s6.hood.key"), t("stage.s6.hood.key.text")],
        ]} />
      </Hood>
    </>
  );
}

// ---- 7. the doctor's check --------------------------------------------------------------------------

interface Verified {
  result: BundleResult;
  bytes: number;
  ms: number;
}

export function SceneVerify({ wallet, openDoctor, doctorOpened }: SceneProps) {
  const { t, dateTimeUtc } = useI18n();
  const share = wallet.snap.shares[0] ?? null;
  const [verified, setVerified] = useState<Verified | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setVerified(null);
    setFailed(false);
    if (!share) return;
    let alive = true;
    (async () => {
      const link = parseShareFragment(new URL(share.url).hash);
      if (!link) throw new Error("link");
      const t0 = performance.now();
      const envelope = await api.readShare(link.shareId);
      const json = await openShare(envelope, link.key);
      const result = await verifyInWorker(json);
      // step j of K-06 as the doctor's page does it, before any name is typed
      if (alive) setVerified({ result: applyHolders(result, ROOT, null), bytes: envelope.length, ms: Math.round(performance.now() - t0) });
    })().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [share?.share_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const days = verified?.result.days ?? [];
  const total = days.reduce((n, d) => n + d.packetCount, 0);
  const valid = days.reduce((n, d) => n + d.validCount, 0);
  const has = (code: string) => days.some((d) => d.codes.includes(code as never));
  const stamped = days.length > 0 && days.every((d) => d.genTime !== null);
  const attested = days.length > 0 && days.every((d) => d.holders.length > 0 && d.holders.every((h) => h.state === "unconfirmed" || h.state === "confirmed"));
  const issuer = days[0]?.holders[0]?.issuer ?? "";
  const wait = !verified && !failed;
  const state = (ok: boolean) => (wait ? "wait" : ok ? "ok" : "fail") as "wait" | "ok" | "fail";
  const TONE: Record<string, Tone> = { green: "green", yellow: "yellow", red: "red" };

  return (
    <>
      <Lede>{t("stage.s7.lede")}</Lede>
      {!share ? <p className="stage-note">{t("stage.s7.none")}</p> : (
        <>
          <div className="stage-actions">
            <button type="button" className={doctorOpened ? "btn" : "btn btn-primary btn-go"} onClick={openDoctor}>{t("stage.s7.open")}</button>
            <span className="muted">{t("stage.s7.open.help")}</span>
          </div>
          <h2>{t("stage.s7.checks")}</h2>
          <ol className="checks checks-steps" aria-live="polite">
            <Check state={state(!!verified)} detail={verified ? t("stage.s7.open.detail", { size: verified.bytes }) : failed ? t("stage.s7.failed") : null}>{t("stage.s7.c.open")}</Check>
            <Check state={state(valid === total && total > 0)} detail={verified ? t("stage.s7.c.sig.detail", { valid, total }) : null}>{t("stage.s7.c.sig")}</Check>
            <Check state={state(!has("E-03") && !has("E-04") && total > 0)} detail={<>{t("stage.root")} <span className="mono">{FINGERPRINT}</span></>}>{t("stage.s7.c.cert")}</Check>
            <Check state={state(!has("E-06") && !has("E-07") && total > 0)} detail={verified ? t("stage.s7.c.root.detail", { n: days.length }) : null}>{t("stage.s7.c.root")}</Check>
            <Check state={state(stamped && !has("E-08"))} detail={stamped && days[0]?.genTime ? `${days[0].tsaNames.map((n) => t(`tsa.${n}`)).join(", ")} · ${dateTimeUtc(days[0].genTime)} UTC${has("W-10") ? ` · ${t("code.W-10")}` : ""}` : verified ? t("code.W-03") : null}>{t("stage.s7.c.tsa")}</Check>
            <Check state={wait ? "wait" : attested ? "ok" : "fail"} detail={verified ? (attested ? t("stage.s7.c.holder.detail", { issuer }) : `W-15 ${t("code.W-15")}`) : null}>{t("stage.s7.c.holder")}</Check>
          </ol>
          {verified ? (
            <>
              <h2>{t("stage.s7.result", { ms: verified.ms })}</h2>
              <ul className="verdicts">
                {days.map((d) => (
                  <li key={d.dayId}>
                    <span>{d.label}</span>
                    <Status tone={TONE[d.status] ?? "grey"}>{t(`verify.status.${d.status}`)}</Status>
                    <span className="muted mono">{d.codes.filter((c) => !c.startsWith("I-")).join(" ") || "—"}</span>
                  </li>
                ))}
              </ul>
              {has("W-16") ? <p className="scene-honest">{t("stage.s7.holder")}{wallet.snap.holder ? ` ${t("stage.s7.holder.demo", { name: wallet.snap.holder.name })}` : ""}</p> : null}
              <p className="scene-honest">{t("stage.s7.tamper")}</p>
            </>
          ) : null}
        </>
      )}
      <Hood label={t("stage.hood.verify")}>
        <p className="muted">{t("stage.s7.hood.note")}</p>
        {verified ? (
          <ul className="plain">
            {[...new Set(days.flatMap((d) => d.codes))].sort().map((c) => <li key={c}><span className="mono">{c}</span> {t(`code.${c}`)}</li>)}
          </ul>
        ) : null}
      </Hood>
    </>
  );
}

// ---- 8. the bankruptcy ------------------------------------------------------------------------------

export function SceneBankrupt({ live, wallet, token, presenter }: SceneProps) {
  const { t } = useI18n();
  const act = useAction();
  const [confirm, setConfirm] = useState(false);
  const gone = !!live.info && live.info.stations.length === 0;
  const count = live.info?.stations.reduce((n, s) => n + (s.packets ?? 0), 0) ?? 0;
  // the number that was there before the deletion stays on screen after it
  const [stored, setStored] = useState(0);
  useEffect(() => {
    if (count > 0) setStored(count);
  }, [count]);
  const sealed = wallet.snap.days.filter((d) => d.status === "sealed").length;

  const reset = () => act.run(async () => {
    await api.resetDemo(token);
    live.refresh();
  });
  const fresh = () => act.run(async () => {
    await api.demoStop(token);
    await api.resetDemo(token);
    await api.relayReset(token);
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase("pasport");
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
    window.location.reload();
  });

  return (
    <>
      <Lede>{t("stage.s8.lede")}</Lede>
      <div className="duo">
        <section className={gone ? "fate fate-gone" : "fate"}>
          <h2>{t(gone ? "stage.s8.gone.done" : "stage.s8.gone")}</h2>
          <ul className="plain">
            <li>{t("stage.s8.gone.db", { n: stored })}</li>
            <li>{t("stage.s8.gone.teams")}</li>
            <li>{t("stage.s8.gone.board")}</li>
          </ul>
        </section>
        <section className="fate fate-stays">
          <h2>{t("stage.s8.stays")}</h2>
          <ul className="plain">
            <li>{t("stage.s8.stays.days", { n: sealed })}</li>
            <li>{t("stage.s8.stays.stamp")}</li>
            <li>{t("stage.s8.stays.share")}</li>
          </ul>
        </section>
      </div>
      <div className="stage-actions">
        {gone ? (
          <button type="button" className="btn btn-primary" disabled={!presenter || act.busy} onClick={() => void reset()}>{t("stage.s8.restore")}</button>
        ) : confirm ? (
          <>
            <button type="button" className="btn btn-danger btn-go" disabled={!presenter || act.busy} onClick={() => void act.run(async () => { await api.bankrupt(token); setConfirm(false); live.refresh(); })}>{t("stage.s8.confirm")}</button>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>{t("common.back")}</button>
          </>
        ) : (
          <button type="button" className="btn btn-danger" disabled={!presenter} onClick={() => setConfirm(true)}>{t("stage.s8.bankrupt")}</button>
        )}
      </div>
      <NeedKey presenter={presenter} />
      <Problem error={act.error} />
      {gone ? <p className="scene-honest">{t("stage.s8.after")}</p> : null}

      <h2>{t("stage.s2.board")}</h2>
      <Framed src="/board" title={t("stage.s2.board")} base={1100} wide />

      <Hood label={t("stage.hood.reset")}>
        <p className="muted">{t("stage.s8.hood.note")}</p>
        <button type="button" className="btn btn-danger" disabled={!presenter || act.busy} onClick={() => { if (window.confirm(t("stage.s8.fresh.confirm"))) void fresh(); }}>{t("stage.s8.fresh")}</button>
      </Hood>
    </>
  );
}
