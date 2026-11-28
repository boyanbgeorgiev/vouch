// SPDX-License-Identifier: AGPL-3.0-or-later
// "Share" (F-21, F-22): choose whole days, a term and optionally a cap on views. The doctor gets a QR and a link;
// the relay holds only ciphertext and the key stays after "#".
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { Banner, Card, Seal } from "../../ui/ui";
import { createShare, stopShare, type Streams } from "./logic";
import type { ShareRow } from "./store";
import { useWallet } from "./useWallet";

/** `show`: a share whose QR code is open from the start (the pitch's walk-through, D-14) */
export function Share({ show = null }: { show?: ShareRow | null }) {
  const { t, date, time, dateTime } = useI18n();
  const { days, shares, run } = useWallet();
  const ready = days.filter((d) => d.status !== "closing" && d.leaf_count > 0);
  const [picked, setPicked] = useState<string[]>([]);
  const [streams, setStreams] = useState<Streams>("both");
  const [ttl, setTtl] = useState(7);
  const [maxViews, setMaxViews] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showing, setShowing] = useState<ShareRow | null>(show);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const create = async () => {
    setBusy(true);
    let made: ShareRow | null = null;
    const views = Number.parseInt(maxViews, 10);
    const err = await run(async (d) => {
      made = await createShare(d, picked, streams, ttl, Number.isFinite(views) && views > 0 ? views : undefined, window.location.origin);
    });
    setBusy(false);
    setError(err);
    if (!err && made) {
      setShowing(made);
      setPicked([]);
    }
  };

  if (showing) return <ShareQr share={showing} onClose={() => setShowing(null)} />;

  return (
    <>
      {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
      <Card title={t("share.days")}>
        {ready.length === 0 ? <p>{t("share.none")}</p> : null}
        {ready.map((d) => (
          <label key={d.day_id} className={picked.includes(d.day_id) ? "check pick pick-on" : "check pick"}>
            <input type="checkbox" checked={picked.includes(d.day_id)} onChange={() => toggle(d.day_id)} />
            <span className="grow"><strong>{date(d.t_start)}</strong> <span className="muted">{time(d.t_start)}–{time(d.t_end)} · {d.decl.site_code}</span></span>
            <Seal none={d.status !== "sealed"}>{d.status === "sealed" ? t("passport.sealed.short") : t("passport.no_tsa")}</Seal>
          </label>
        ))}
      </Card>
      <Card title={t("share.options")}>
        <label>{t("share.streams")}
          <select value={streams} onChange={(e) => setStreams(e.target.value as Streams)}>
            {(["both", "noise", "heat"] as const).map((s) => <option key={s} value={s}>{t(`share.streams.${s}`)}</option>)}
          </select>
        </label>
        <label>{t("share.ttl")}
          <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
            {[1, 7, 30].map((d) => <option key={d} value={d}>{t("share.ttl.days", { n: d })}</option>)}
          </select>
        </label>
        <label>{t("share.views")}
          <input value={maxViews} onChange={(e) => setMaxViews(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder={t("share.views.none")} />
        </label>
        <p className="share-sum">{t("share.sentence", { n: picked.length, what: t(`share.streams.${streams}`), days: ttl })}</p>
        <button type="button" className="btn btn-primary btn-huge" disabled={picked.length === 0 || busy} onClick={() => void create()}>
          {busy ? t("common.loading") : t("share.create")}
        </button>
      </Card>
      {shares.length > 0 ? (
        <Card title={t("share.active")}>
          {shares.map((s) => (
            <div key={s.share_id} className="share-row">
              <span>{t("share.row", { n: s.day_ids.length, until: dateTime(s.expires_at) })}</span>
              <span className="row">
                <button type="button" className="btn" onClick={() => setShowing(s)}>{t("share.show")}</button>
                <button type="button" className="btn btn-danger" onClick={async () => setError(await run((d) => stopShare(d, s.share_id)))}>{t("share.stop")}</button>
              </span>
            </div>
          ))}
        </Card>
      ) : null}
    </>
  );
}

function ShareQr({ share, onClose }: { share: ShareRow; onClose: () => void }) {
  const { t, dateTime } = useI18n();
  const [src, setSrc] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    QRCode.toDataURL(share.url, { errorCorrectionLevel: "M", margin: 2, width: 720 }).then(setSrc, () => setSrc(""));
  }, [share.url]);
  return (
    <div className="qr-full">
      {src ? <img src={src} alt={t("share.qr.alt")} /> : <p role="status">{t("common.loading")}</p>}
      <p className="qr-until">{t("share.qr.until", { until: dateTime(share.expires_at) })}</p>
      <p className="muted">{t("share.qr.help")}</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(share.url).then(() => setCopied(true), () => setCopied(false))}>
          {copied ? t("share.copied") : t("share.copy")}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>{t("common.close")}</button>
      </div>
    </div>
  );
}
