// CI helper of "updates in parts": writes manifest.json (and manifest.sig when PARTS_SIGNING_KEY is set) for the
// packed part zips. The signing key is the raw 32-byte Ed25519 seed in base64, kept only in GitHub's secrets.
//   node --conditions=source --import tsx scripts/parts-manifest.ts <version> <minShell> <outDir> core=core-X.zip ui=ui-X.zip
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { buildManifest, PART_NAMES, signManifest, type PartName } from "../packages/core/src/parts-manifest.js";

const [version = "", minShell = "", outDir = ".", ...pairs] = process.argv.slice(2);
const files = pairs.map((pair) => {
  const [name, path = ""] = pair.split("=");
  if (!PART_NAMES.includes(name as PartName)) throw new Error(`unknown part: ${name}`);
  return { name: name as PartName, file: basename(path), bytes: readFileSync(path) };
});
const manifest = buildManifest(version, minShell, files);
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
const key = process.env.PARTS_SIGNING_KEY;
if (key) writeFileSync(join(outDir, "manifest.sig"), signManifest(manifest, key));
else console.warn("PARTS_SIGNING_KEY not set: manifest.sig not written");
console.log(`manifest.json: ${manifest.parts.length} parts for ${version}${key ? ", signed" : ""}`);
