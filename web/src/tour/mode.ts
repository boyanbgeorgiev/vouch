// SPDX-License-Identifier: AGPL-3.0-or-later
// The pitch's walk-through (D-14): the real pages of the app, shown on slide 7 in a phone and a laptop, fed with a
// simulated shift (data.ts) instead of the network and the phone's database. A page is in the walk-through when
// its address has ?tour=<beat>. The deck keeps the shift and sends it whole with postMessage from the same origin,
// several times a second; a page opened on its own (the QR code) shows the story at its beat.
import { useSyncExternalStore } from "react";
import type { TourState } from "./data";

const query = typeof location === "undefined" ? null : new URLSearchParams(location.search);

/** true only for a page opened with ?tour: everything else in the app runs as always */
export const TOUR = !!query?.has("tour");
/** the beat in the page's address */
export const TOUR_BEAT = Number(query?.get("tour")) || 0;

let state: TourState | null = null;
const listeners = new Set<() => void>();

/** net.ts sets the first state before the app renders; the deck's messages replace it */
export function setTourState(next: TourState): void {
  state = next;
  for (const f of listeners) f();
}

if (TOUR) {
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || typeof e.data?.tourState?.beat !== "number") return;
    setTourState(e.data.tourState as TourState);
  });
}

export function tourState(): TourState {
  if (!state) throw new Error("the walk-through has no state yet");
  return state;
}

/** f runs on every change of the shift: a new beat, a new reading, the fast clock */
export function onTour(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function useTourState(): TourState {
  return useSyncExternalStore(onTour, tourState);
}
