// SPDX-License-Identifier: AGPL-3.0-or-later
// The pitch's walk-through (D-14): the real pages of the app, shown on slide 7 in a phone and a laptop, fed with a
// prepared shift (data.ts) instead of the network and the phone's database. A page is in the walk-through when
// its address has ?tour=<beat>; the deck moves it to the next beat with postMessage from the same origin.
import { useSyncExternalStore } from "react";

const query = typeof location === "undefined" ? null : new URLSearchParams(location.search);

/** true only for a page opened with ?tour: everything else in the app runs as always */
export const TOUR = !!query?.has("tour");

let beat = Number(query?.get("tour")) || 0;
const listeners = new Set<() => void>();

if (TOUR) {
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || typeof e.data?.tourBeat !== "number" || e.data.tourBeat === beat) return;
    beat = e.data.tourBeat;
    for (const f of listeners) f();
  });
}

export const tourBeat = (): number => beat;

export function onTourBeat(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function useTourBeat(): number {
  return useSyncExternalStore(onTourBeat, tourBeat);
}
