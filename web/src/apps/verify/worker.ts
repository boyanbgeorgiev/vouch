// SPDX-License-Identifier: AGPL-3.0-or-later
// Signature checks off the main thread, so the screen stays responsive on a slow phone (SPEC §9.1, R-14).
import { verifyJson } from "./run";

interface Job {
  id: number;
  json: string;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const { id, json } = e.data;
  try {
    const result = await verifyJson(json, (done, total) => self.postMessage({ id, progress: { done, total } }));
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
