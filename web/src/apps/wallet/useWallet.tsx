// SPDX-License-Identifier: AGPL-3.0-or-later
// The wallet's state for the screens: opens IndexedDB, runs the §9.3 sync every 5 s while the page is
// visible (and at once when it becomes visible), and exposes the actions.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { hexToBytes } from "../../core/bytes";
import { ROOT_PUB_HEX } from "../../core/root_pub";
import type { SoundPreview } from "./soundPreview";
import { idbStore } from "./idbStore";
import { type Deps, syncOnce, todayModel, type TodayModel, WalletError } from "./logic";
import type { DayRow, ShareRow, Store } from "./store";

export interface WalletState {
  deps: Deps;
  sound?: SoundPreview;
  today: TodayModel;
  days: DayRow[];
  shares: ShareRow[];
  online: boolean;
  lastSync: number | null;
  invalid: number;
  demoOffsetC: number;
  /** runs an action, then refreshes; returns the i18n reason of a failure or null */
  run: (action: (deps: Deps) => Promise<unknown>) => Promise<string | null>;
  syncNow: () => Promise<void>;
}

/** Another page of this origin changed the wallet's data: re-read it. */
export const WALLET_CHANNEL = "pasport-wallet";
/** The wallet finished a sync: pages that only watch it (the stage) re-read now. */
export const WALLET_SYNCED = "pasport-wallet-synced";

function announceSync(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const c = new BroadcastChannel(WALLET_SYNCED);
  c.postMessage("synced");
  c.close();
}

const Ctx = createContext<WalletState | null>(null);
export const useWallet = (): WalletState => {
  const v = useContext(Ctx);
  if (!v) throw new Error("WalletProvider is missing");
  return v;
};

const now = () => Math.floor(Date.now() / 1000);
const EMPTY: TodayModel = { paired: false, badgeId: null, demo: false, shift: null, dosePercent: null, lex8h: null, band: null, laeqNow: null, laeqBand: null, heat: null, lastBadgeTime: null, lastStationTime: null, soundless: false, uncalibrated: false, levelDbfs: null, estimated: false };

export function WalletProvider({ children, fallback, failed }: { children: ReactNode; fallback: ReactNode; failed: ReactNode }) {
  const [store, setStore] = useState<Store | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const [today, setToday] = useState<TodayModel>(EMPTY);
  const [sound, setSound] = useState<SoundPreview>();
  const [days, setDays] = useState<DayRow[]>([]);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [online, setOnline] = useState(true);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(0);
  const [demoOffsetC, setDemoOffsetC] = useState(0);
  const busy = useRef(false);
  const offset = useRef(0);

  useEffect(() => {
    idbStore().then(setStore, () => setOpenFailed(true));
    navigator.storage?.persist?.().catch(() => undefined); // R-08: ask the browser not to evict the passport
  }, []);

  const deps = useMemo<Deps | null>(() => (store ? { store, api, rootPub: hexToBytes(ROOT_PUB_HEX), now } : null), [store]);

  const refresh = useCallback(async () => {
    if (!deps) return;
    setToday(await todayModel(deps, offset.current));
    setDays(await deps.store.days());
    setShares(await deps.store.shares());
  }, [deps]);

  const syncNow = useCallback(async () => {
    if (!deps || busy.current) return;
    busy.current = true;
    try {
      const report = await syncOnce(deps);
      setOnline(report.online);
      setSound(report.online ? report.sound : undefined);
      if (report.online) setLastSync(now());
      if (report.invalid) setInvalid((n) => n + report.invalid);
    } catch {
      setOnline(false);
      setSound(undefined);
    } finally {
      busy.current = false;
      await refresh();
      announceSync();
    }
  }, [deps, refresh]);

  useEffect(() => {
    if (!deps) return;
    const tick = () => {
      if (document.visibilityState === "visible") void syncNow();
    };
    const info = () =>
      api.siteInfo().then((i) => {
        offset.current = i.demo_offset_c;
        setDemoOffsetC(i.demo_offset_c);
      }).catch(() => undefined);
    refresh().then(tick);
    info();
    const a = setInterval(tick, 5000);
    const b = setInterval(info, 30000);
    document.addEventListener("visibilitychange", tick);
    // the stage (D-11) acts on the same wallet from the page around this frame and says so here
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(WALLET_CHANNEL);
    if (channel) channel.onmessage = () => void refresh().then(tick);
    return () => {
      clearInterval(a);
      clearInterval(b);
      document.removeEventListener("visibilitychange", tick);
      channel?.close();
    };
  }, [deps, refresh, syncNow]);

  const run = useCallback<WalletState["run"]>(async (action) => {
    if (!deps) return "not_ready";
    try {
      await action(deps);
      return null;
    } catch (e) {
      return e instanceof WalletError ? e.reason : "unexpected";
    } finally {
      await refresh();
    }
  }, [deps, refresh]);

  if (openFailed) return <>{failed}</>;
  if (!deps) return <>{fallback}</>;
  return <Ctx.Provider value={{ deps, today, sound, days, shares, online, lastSync, invalid, demoOffsetC, run, syncNow }}>{children}</Ctx.Provider>;
}

/** The wallet's screens over a state that is given, not read and synced: the pitch's walk-through (D-14). */
export function StaticWallet({ value, children }: { value: WalletState; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
