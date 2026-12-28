/** Golden cases for parts_manifest.rs (CX6.2): parts-manifest.ts, parts-floor.ts and versions.ts. The keys are made up here. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest, canonicalManifest, manifestProblem, partMatches, planPartsUpdate, raisedFloor, signManifest, vetManifest, type InstalledParts, type PartsManifest } from "../../../packages/core/src/parts-manifest.js";
import { floorFile, readPartsFloor, rememberPartsFloor } from "../../../packages/core/src/parts-floor.js";
import { keepVersion, versionNumber, type Versioned } from "../../../packages/core/src/versions.js";
import { createPublicKey } from "node:crypto";
import { ed25519PrivateKey } from "../../../packages/core/src/parts-manifest.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
const caught = <T>(f: () => T) => {
  try {
    return { ok: f() };
  } catch (e) {
    return { err: (e as Error).message };
  }
};

const seedBytes = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const seed = seedBytes.toString("base64");
const publicKey = createPublicKey(ed25519PrivateKey(seedBytes)).export({ format: "der", type: "spki" }).subarray(12).toString("base64");
const otherKey = Buffer.alloc(32, 9).toString("base64");

const files = [["core", "core-1.2.0.zip", "core bytes"], ["ui", "ui-1.2.0.zip", "ui bytes"]] as const;
const good = buildManifest("1.2.0", "1.0.0", files.map(([name, file, text]) => ({ name, file, bytes: Buffer.from(text) })));
add("build", { version: "1.2.0", minShell: "1.0.0", files }, { ok: good });
add("build", { version: "1.2", minShell: "1.0.0", files }, caught(() => buildManifest("1.2", "1.0.0", files.map(([name, file, text]) => ({ name, file, bytes: Buffer.from(text) })))));

const part = good.parts[0]!;
const variants: unknown[] = [
  null, 5, "x", [], {}, { ...good, format: 2 }, { ...good, format: "1" }, { ...good, version: "1.2.0 " }, { ...good, version: 1 }, { ...good, minShell: "v1.0.0" },
  { ...good, parts: [] }, { ...good, parts: {} }, { ...good, parts: [null] }, { ...good, parts: [{ ...part, name: "native" }] }, { ...good, parts: [part, part] },
  ...["../x.zip", ".x.zip", "x.ZIP", ".zip", "a/b.zip", `${"a".repeat(81)}.zip`, `${"a".repeat(82)}.zip`].map((file) => ({ ...good, parts: [{ ...part, file }] })),
  ...["", "A".repeat(64), "a".repeat(63)].map((sha256) => ({ ...good, parts: [{ ...part, sha256 }] })),
  ...[0, -1, 1.5, "3", 600 * 1024 * 1024, 600 * 1024 * 1024 + 1].map((size) => ({ ...good, parts: [{ ...part, size }] })),
  good,
];
for (const v of variants) add("problem", v, manifestProblem(v) ?? null);

const signature = signManifest(good, seed);
add("sign", { manifest: good, seed }, { canonical: canonicalManifest(good), signature, publicKey });
const installed = (version: string, shell = "1.0.0", hashes: InstalledParts["hashes"] = {}): InstalledParts => ({ version, shell, hashes });
const vet = (json: string, sig: string, key: string, inst: InstalledParts, floor?: string) => {
  add("vet", { json, sig, key, installed: inst, floor: floor ?? null }, vetManifest(json, sig, key, inst, floor));
};
const json = JSON.stringify(good);
const reordered = JSON.stringify({ extra: 1, parts: good.parts.map((p) => ({ size: p.size, sha256: p.sha256, file: p.file, name: p.name })), minShell: good.minShell, version: good.version, format: 1 });
vet(json, signature, publicKey, installed("1.1.0"));
vet(reordered, signature, publicKey, installed("1.1.0", "1.0.0", { core: part.sha256 }));
vet(json, signature, publicKey, installed("1.1.0", "0.9.0"));
vet(json, signature, publicKey, installed("1.2.0"));
vet(json, signature, publicKey, installed("1.3.0"));
vet(json, signature, publicKey, installed("1.1.0"), "1.4.0");
vet(json, signature, publicKey, installed("1.1.0"), "9.9.9.9");
vet(json, signature, otherKey, installed("1.1.0"));
vet(json, signature, "short", installed("1.1.0"));
vet(json.replace("1.2.0\"", "1.2.1\""), signature, publicKey, installed("1.1.0"));
vet(json, signature.slice(0, -4), publicKey, installed("1.1.0"));
vet(json, ` ${signature}\n`, publicKey, installed("1.1.0"));
vet("not json", signature, publicKey, installed("1.1.0"));

for (const bytes of ["core bytes", "core byteS", "core"]) add("matches", { part, bytes }, partMatches(part, Buffer.from(bytes)));
add("plan", { manifest: good, installed: installed("1.0.0", "1.0.0", { core: part.sha256, ui: good.parts[1]!.sha256 }) }, planPartsUpdate(good as PartsManifest, installed("1.0.0", "1.0.0", { core: part.sha256, ui: good.parts[1]!.sha256 })));
for (const [floor, accepted] of [[null, "1.0.0"], ["2.0.0", "1.0.0"], ["1.0.0", "2.0.0"], ["junk", "1.0.0"]] as const) add("floor", [floor, accepted], raisedFloor(floor ?? undefined, accepted));

const root = mkdtempSync(join(tmpdir(), "golden-floor-"));
const steps: unknown[] = [];
for (const [write, remember] of [[null, "1.2.0"], [null, "1.1.0"], [null, "1.3.0"], [null, "1.3"], ['{"version":"x"}', "0.1.0"], ["broken", "0.2.0"]] as const) {
  if (write) writeFileSync(floorFile(root), write);
  const before = (await readPartsFloor(root)) ?? null;
  let out: unknown;
  try {
    out = { ok: await rememberPartsFloor(root, remember) };
  } catch (e) {
    out = { err: (e as Error).message };
  }
  steps.push({ write, remember, before, out });
}
rmSync(root, { recursive: true });
add("kept", null, steps);

const item: Versioned<{ rev: number; at: string; text: string; ver?: number }> = {};
const edits = [[0, false], [30, false], [61, false], [70, true], [71, false], [72, false], [200, false], ...Array.from({ length: 22 }, (_, i) => [400 + i, true] as [number, boolean])] as [number, boolean][];
const kept = edits.map(([sec, force], rev) => {
  const before = { rev, at: new Date(Date.UTC(2026, 0, 1) + sec * 1000).toISOString(), text: `t${rev}` };
  const made = keepVersion(item, before, force);
  return { before, force, made, ver: versionNumber(item), numbers: (item.versions ?? []).map((v) => v.ver), sealed: item.sealed === true };
});
add("versions", null, kept);

writeGolden("parts-manifest", cases);
