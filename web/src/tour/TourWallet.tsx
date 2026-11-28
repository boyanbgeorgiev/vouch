// SPDX-License-Identifier: AGPL-3.0-or-later
// The wallet's real screens over the simulated shift (D-14). Nothing is synced and nothing is stored: the state
// that WalletProvider would read from IndexedDB is computed from the deck's shift, and the actions do nothing.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { hexToBytes } from "../core/bytes";
import { ROOT_PUB_HEX } from "../core/root_pub";
import type { Deps } from "../apps/wallet/logic";
import { memoryStore, type ShareRow } from "../apps/wallet/store";
import { StaticWallet, type WalletState } from "../apps/wallet/useWallet";
import { BADGE, BANKRUPT_BEAT, END_BEAT, HOLDER, SHARE_BEAT, tourDays, tourShare, tourToday } from "./data";
import { useTourState } from "./mode";

export type TourTab = "today" | "passport" | "share";

const unix = () => Math.floor(Date.now() / 1000);

export function TourWallet({ children }: { children: (tab: TourTab, qr: ShareRow | null) => ReactNode }) {
  const shift = useTourState();
  const [now, setNow] = useState(unix);
  const [deps, setDeps] = useState<Deps | null>(null);

  // the passport's holder panel reads the pairing and the holder card from the store
  useEffect(() => {
    const store = memoryStore();
    void (async () => {
      await store.setPairing({ device_id: BADGE, inbox_id: "tour", inbox_token: "tour", after_seq: 0 });
      await store.setSetting("holders", { [BADGE]: { att: "", salt: "", name: HOLDER.name, issuer: HOLDER.issuer, issued_at: unix() - 61 * 86400 } });
      setDeps({ store, api, rootPub: hexToBytes(ROOT_PUB_HEX), now: unix });
    })();
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(unix()), 1000);
    return () => clearInterval(id);
  }, []);

  const state = useMemo<WalletState | null>(() => {
    if (!deps) return null;
    const share = tourShare(shift);
    return {
      deps,
      today: tourToday(shift, now),
      days: tourDays(shift, Date.now()),
      shares: share ? [share] : [],
      online: true,
      lastSync: now - 3,
      invalid: 0,
      demoOffsetC: 0,
      run: async () => null,
      syncNow: async () => undefined,
    };
  }, [deps, shift, now]);

  if (!state) return null;
  const tab: TourTab = shift.beat < END_BEAT ? "today" : shift.beat <= BANKRUPT_BEAT ? "passport" : "share";
  return <StaticWallet value={state}>{children(tab, tab === "share" && shift.beat >= SHARE_BEAT ? state.shares[0] ?? null : null)}</StaticWallet>;
}
