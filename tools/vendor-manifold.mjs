// Copies manifold-3d (exact version pinned in package.json) into the 3D editor's vendor folder.
// The editor page may not fetch files (its CSP says connect-src 'none'), so the WASM is shipped as a base64
// string in a module and handed to the library as `wasmBinary`; nothing is downloaded at runtime.
// Run after changing the pinned version: node tools/vendor-manifold.mjs
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "manifold-3d");
const to = join(root, "plugins", "model-editor", "ui", "vendor", "manifold");
mkdirSync(to, { recursive: true });
for (const f of ["manifold.js", "LICENSE"]) copyFileSync(join(from, f), join(to, f));
const wasm = readFileSync(join(from, "manifold.wasm")).toString("base64");
writeFileSync(join(to, "manifold-wasm.js"), `// manifold-3d's manifold.wasm (Apache-2.0) as base64, made by tools/vendor-manifold.mjs; do not edit.\nexport default "${wasm}";\n`);
