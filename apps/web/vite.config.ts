import { defineConfig, defaultClientConditions } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// The version built into the page: it is compared with the computer's, to load again after an update.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// In development the UI runs on Vite (port 5173) and talks to the core
// server (port 7420) through this proxy. In production the core server
// serves the built UI itself, so the same relative URLs work.
export default defineConfig({
  plugins: [react()],
  // "source" makes workspace packages resolve to their TypeScript sources,
  // so editing @kesher/shared reloads the UI without a build step.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:7420",
      "/v1": "http://127.0.0.1:7420",
    },
  },
  define: { __APP_VERSION__: JSON.stringify(version) },
  base: "./",
  // dist/.vite/manifest.json lists every chunk and what it loads: scripts/measure-surfaces.mjs reads it.
  build: { manifest: true },
});
