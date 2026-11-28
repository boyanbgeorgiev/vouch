import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    react(),
    // F-24: the wallet opens and shows what is saved without a network. API calls are never cached.
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "script",
      includeAssets: ["icon.svg", "favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "brand/*.svg"],
      manifest: {
        name: "Vouch",
        short_name: "Vouch",
        description: "Подписан запис за шума и топлината на работното място.",
        lang: "bg",
        start_url: "/wallet",
        scope: "/",
        display: "standalone",
        background_color: "#0e0f12",
        theme_color: "#f6f4ef",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        navigateFallback: "/index.html",
        // /q/<code> must reach the server even when the app is installed: it counts the scan and redirects
        navigateFallbackDenylist: [/^\/v1\//, /^\/mqtt/, /^\/_tunnel/, /^\/q\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: { target: "es2022", sourcemap: false },
  worker: { format: "es" },
  server: { proxy: { "/v1": "http://127.0.0.1:8000" } },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
