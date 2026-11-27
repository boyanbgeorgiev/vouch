// SPDX-License-Identifier: AGPL-3.0-or-later
import type { BundleResult } from "../../core/bundle";

type Progress = (done: number, total: number) => void;
let worker: Worker | null | undefined;
let nextId = 1;

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    worker = null;
  }
  return worker;
}

async function onPage(json: string, onProgress?: Progress): Promise<BundleResult> {
  const { verifyJson } = await import("./run");
  return verifyJson(json, onProgress);
}

/** Verifies a decrypted bundle in a Web Worker; falls back to the page itself if the worker cannot start. */
export function verifyInWorker(json: string, onProgress?: Progress): Promise<BundleResult> {
  const w = getWorker();
  if (!w) return onPage(json, onProgress);
  const id = nextId++;
  return new Promise<BundleResult>((resolve, reject) => {
    const done = () => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.data?.id !== id) return;
      if (e.data.progress) return onProgress?.(e.data.progress.done, e.data.progress.total);
      done();
      if (e.data.result) resolve(e.data.result as BundleResult);
      else reject(new Error(e.data.error ?? "worker failed"));
    };
    const onError = () => {
      done();
      worker = null; // do not try the worker again
      onPage(json, onProgress).then(resolve, reject);
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    w.postMessage({ id, json });
  });
}
