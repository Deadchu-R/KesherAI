import { defineConfig, defaultClientConditions, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

// The version built into the page: it is compared with the computer's, to load again after an update.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/**
 * Writes a `.br` next to what the first paint waits for (the entry script and its stylesheet), compressed as far as
 * brotli goes: about a fifth smaller than what the server can do while a phone waits. The server sends it to browsers
 * that take brotli (preCompressed in packages/core/src/server.ts); the rest it compresses as before.
 */
function firstPaintBrotli(): Plugin {
  return {
    name: "kesher-first-paint-brotli",
    apply: "build",
    // After every other plugin, on the files as written to disk.
    writeBundle: {
      order: "post",
      handler(options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk" || !(chunk.isEntry || /[\\/]i18n-(he|en)\.ts$/.test(chunk.facadeModuleId ?? ""))) continue;
          for (const file of [chunk.fileName, ...(chunk.viteMetadata?.importedCss ?? [])]) {
            const path = join(options.dir!, file);
            const data = readFileSync(path);
            writeFileSync(`${path}.br`, brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }));
          }
        }
      },
    },
  };
}

/**
 * Names the two language files in index.html, so public/boot-guard.js can ask for the one in use while the entry
 * script is still on its way (the page's policy allows no inline script).
 */
function languagePreload(): Plugin {
  return {
    name: "kesher-language-preload",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const attrs: Record<string, string> = { name: "kesher-strings" };
        for (const chunk of Object.values(ctx.bundle ?? {})) {
          const locale = chunk.type === "chunk" ? /[\\/]i18n-(he|en)\.ts$/.exec(chunk.facadeModuleId ?? "")?.[1] : undefined;
          if (locale) attrs[`data-${locale}`] = `./${chunk.fileName}`;
        }
        return [{ tag: "meta", attrs, injectTo: "head" }];
      },
    },
  };
}

// In development the UI runs on Vite (port 5173) and talks to the core
// server (port 7420) through this proxy. In production the core server
// serves the built UI itself, so the same relative URLs work.
export default defineConfig({
  plugins: [react(), languagePreload(), firstPaintBrotli()],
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
