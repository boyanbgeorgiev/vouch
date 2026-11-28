// SPDX-License-Identifier: AGPL-3.0-or-later
// The network of the walk-through (D-14): the app's own api.ts runs unchanged, and its calls to /v1 are answered
// here from the simulated shift as it is now. Anything the walk-through does not show gets a 503, so a page that
// asks for more says "no connection" instead of reaching the live server.
import { defaultState, tourLabel, tourSiteInfo, tourSiteStatus } from "./data";
import { setTourState, TOUR_BEAT, tourState } from "./mode";

function answer(path: string, now: number): unknown {
  if (path === "/v1/site/status") return tourSiteStatus(tourState(), now);
  if (path === "/v1/site/info") return tourSiteInfo(tourState(), now);
  const cert = /^\/v1\/registry\/certs\/([0-9a-f]{16})$/.exec(path);
  if (cert) return { label: tourLabel(cert[1]!) };
  return undefined;
}

export function installTourFetch(): void {
  setTourState(defaultState(TOUR_BEAT, Math.floor(Date.now() / 1000)));
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/v1/")) return real(input, init);
    const body = answer(url.pathname, Math.floor(Date.now() / 1000));
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    return body === undefined ? json(503, { code: "tour", message: "not part of the walk-through" }) : json(200, body);
  };
}
