// SPDX-License-Identifier: AGPL-3.0-or-later
// tools/e2e.sh only: the same web app, but trusting the KAT root (root_pub.kat.ts). The build goes to E2E_DIST
// and is served only by the throwaway backend of e2e.sh.
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import base from "../../web/vite.config";

const kat = fileURLToPath(new URL("./root_pub.kat.ts", import.meta.url));

export default mergeConfig(base, {
  root: fileURLToPath(new URL("../../web", import.meta.url)),
  resolve: {
    alias: [
      { find: /^(\.\.?\/)+core\/root_pub$/, replacement: kat },
      { find: "./root_pub", replacement: kat },
    ],
  },
  build: { outDir: process.env.E2E_DIST, emptyOutDir: true },
});
