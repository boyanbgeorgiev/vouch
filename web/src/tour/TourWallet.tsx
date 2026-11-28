// SPDX-License-Identifier: AGPL-3.0-or-later
// The wallet's real screens over the prepared shift (D-14). Nothing is synced and nothing is stored: the state
// that WalletProvider would read from IndexedDB is computed from the beat, and the actions do nothing.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { hexToBytes } from "../core/bytes";
import { ROOT_PUB_HEX } from "../core/root_pub";
import type { Deps } from "../apps/wallet/logic";
import { memoryStore, type ShareRow } from "../apps/wallet/store";
import { StaticWallet, type WalletState } from "../apps/wallet/useWallet";
import { BADGE, HOLDER, tourDays, tourShare, tourToday } from "./data";
import { useTourBeat } from "./mode";

export type TourTab = "today" | "passport" | "share";

const unix = () => Math.floor(Date.now() / 1000);
/** one and a half hours of hammer drilling, shown in this many milliseconds */
const HAMMER_MS = 6000;
/** the day closes at once; the timestamp comes back a moment later, as from the TSA */
const SEAL_MS = 1600;

export function TourWallet({ children }: { children: (tab: TourTab, qr: ShareRow | null) => ReactNode }) {
  const beat = useTourBeat();
  const [t0] = useState(unix);
  const [now, setNow] = useState(unix);
  const [deps, setDeps] = useState<Deps | null>(null);
  const [hammer, setHammer] = useState(beat > 1 ? 1 : 0);
  const [sealed, setSealed] = useState(beat > 3);

  // the passport's holder panel reads the pairing and the holder card from the store
  useEffect(() => {
    const store = memoryStore();
    void (async () => {
      await store.setPairing({ device_id: BADGE, inbox_id: "tour", inbox_token: "tour", after_seq: 0 });
      await store.setSetting("holders", { [BADGE]: { att: "", salt: "", name: HOLDER.name, issuer: HOLDER.issuer, issued_at: t0 - 61 * 86400 } });
      setDeps({ store, api, rootPub: hexToBytes(ROOT_PUB_HEX), now: unix });
    })();
  }, [t0]);

  useEffect(() => {
    const id = setInterval(() => setNow(unix()), 5000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (beat !== 1) return setHammer(beat > 1 ? 1 : 0);
    const from = performance.now();
    setHammer(0);
    const id = setInterval(() => {
      const k = Math.min(1, (performance.now() - from) / HAMMER_MS);
      setHammer(k);
      if (k >= 1) clearInterval(id);
    }, 300);
    return () => clearInterval(id);
  }, [beat]);

  useEffect(() => {
    if (beat !== 3) return setSealed(beat > 3);
    setSealed(false);
    const id = setTimeout(() => setSealed(true), SEAL_MS);
    return () => clearTimeout(id);
  }, [beat]);

  const state = useMemo<WalletState | null>(() => {
    if (!deps) return null;
    return {
      deps,
      today: tourToday(beat, t0, now, hammer),
      days: tourDays(beat, t0, sealed),
      shares: beat >= 5 ? [tourShare(t0)] : [],
      online: true,
      lastSync: now - 3,
      invalid: 0,
      demoOffsetC: 0,
      run: async () => null,
      syncNow: async () => undefined,
    };
  }, [deps, beat, t0, now, hammer, sealed]);

  if (!state) return null;
  const tab: TourTab = beat <= 2 ? "today" : beat <= 4 ? "passport" : "share";
  return <StaticWallet value={state}>{children(tab, tab === "share" ? state.shares[0] ?? null : null)}</StaticWallet>;
}
