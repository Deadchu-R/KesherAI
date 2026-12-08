// Vendors Spotify's Basic Pitch (audio to notes; Apache-2.0) into the sound editor, with no network at runtime:
//  - tf.js: a slim TensorFlow.js (core + graph-model converter + CPU and WebGL backends, exact versions pinned in
//    package.json) bundled by esbuild into one ES module. No wasm, so the page needs no extra CSP.
//  - model-json.js / model-weights.js: the model's graph (`model.json`) and its weights (`group1-shard1of1.bin`, base64),
//    handed to TensorFlow.js from memory (the page may not fetch files: its CSP says connect-src 'none').
// Run after changing a pinned version: node tools/vendor-basic-pitch.mjs
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = join(root, "node_modules");
const to = join(root, "plugins", "sound-editor", "ui", "vendor", "basic-pitch");
mkdirSync(to, { recursive: true });

const bp = join(nm, "@spotify", "basic-pitch");
copyFileSync(join(bp, "LICENSE"), join(to, "LICENSE"));

const note = "Spotify Basic Pitch model (Apache-2.0), made by tools/vendor-basic-pitch.mjs; do not edit.";
writeFileSync(join(to, "model-json.js"), `// ${note}\nexport default ${JSON.stringify(JSON.parse(readFileSync(join(bp, "model", "model.json"), "utf8")))};\n`);
writeFileSync(join(to, "model-weights.js"), `// ${note}\nexport default "${readFileSync(join(bp, "model", "group1-shard1of1.bin")).toString("base64")}";\n`);

buildSync({
  stdin: {
    contents: [
      'import * as tf from "@tensorflow/tfjs-core";',
      'import "@tensorflow/tfjs-backend-cpu";',
      'import "@tensorflow/tfjs-backend-webgl";',
      'import { loadGraphModel } from "@tensorflow/tfjs-converter";',
      "export { tf, loadGraphModel };",
    ].join("\n"),
    resolveDir: root,
    loader: "js",
  },
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  legalComments: "none",
  banner: { js: "// TensorFlow.js 3.21.0 (Apache-2.0: core, converter, CPU and WebGL backends), bundled by tools/vendor-basic-pitch.mjs; do not edit." },
  outfile: join(to, "tf.js"),
});
