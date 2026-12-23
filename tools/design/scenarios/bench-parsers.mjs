#!/usr/bin/env node
/* global Buffer, setTimeout, console, process */
// bench-parsers.mjs — measures the event-loop stall of the engine and log
// parsers (K-G7). Generates input in a temp folder, runs each parser 5 times,
// reports the median wall time and the longest event-loop stall
// (perf_hooks monitorEventLoopDelay). No new dependencies.
// Run: node tools/design/scenarios/bench-parsers.mjs   (build first: pnpm build)

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { readUnityScene, sceneView } from "../../../packages/core/dist/unity-scene.js";
import { parseUassetHeader } from "../../../packages/core/dist/uasset.js";
import { groupPatterns } from "../../../packages/core/dist/log-patterns.js";

const RUNS = 5;
const STALL_WARN_MS = 50;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// --- input generators -------------------------------------------------------

function unitySceneText(n) {
  // n GameObjects, each with a Transform doc (the shape readUnityScene parses).
  let out = "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n";
  for (let i = 1; i <= n; i++) {
    out += `--- !u!1 &${1000 + i}\nGameObject:\n  m_Name: Obj${i}\n  m_IsActive: 1\n`;
    out += `--- !u!4 &${2000 + i}\nTransform:\n  m_GameObject: {fileID: ${1000 + i}}\n  m_LocalPosition: {x: ${i % 7}, y: 0, z: ${i % 5}}\n  m_Father: {fileID: 0}\n`;
  }
  return out;
}

function uassetHeaderBytes() {
  // Minimal header: magic, version, total size, then zero padding.
  const buf = Buffer.alloc(64);
  buf.writeUInt32LE(0x9e2a83c1, 0); // UAsset magic
  buf.writeInt32LE(522, 4); // version
  buf.writeInt32LE(64, 8); // total size
  return buf;
}

function logEntries(n) {
  // Entries with a few distinct patterns (numbers/ids vary) so grouping
  // has to normalize and merge, like a real log.
  const kinds = [
    (i) => `2026-12-23 16:10:${String(i % 60).padStart(2, "0")} [INFO] Loading asset ${i} from cache`,
    (i) => `2026-12-23 16:10:${String(i % 60).padStart(2, "0")} [WARN] Frame ${i} took ${100 + (i % 50)} ms`,
    (i) => `2026-12-23 16:10:${String(i % 60).padStart(2, "0")} [ERROR] Failed to open file ${i}.uasset (code ${i % 9})`,
    (i) => `2026-12-23 16:10:${String(i % 60).padStart(2, "0")} [INFO] Player ${i} joined at ${i % 100},${i % 80}`,
  ];
  const entries = [];
  for (let i = 0; i < n; i++) {
    const text = kinds[i % kinds.length](i);
    entries.push({ msg: text, level: text.includes("[ERROR]") ? "error" : text.includes("[WARN]") ? "warn" : "info", t: i * 1000 });
  }
  return entries;
}

// --- measurement ------------------------------------------------------------

async function measure(label, fn) {
  const times = [];
  const stalls = [];
  for (let r = 0; r < RUNS; r++) {
    const mon = monitorEventLoopDelay({ resolution: 10 });
    mon.enable();
    const t0 = performance.now();
    fn();
    const dt = performance.now() - t0;
    // The monitor only samples on loop turns: give it a turn, then read.
    await new Promise((res) => setTimeout(res, 50));
    times.push(dt);
    stalls.push(mon.max / 1e6);
    mon.disable();
  }
  const med = median(times);
  const stall = median(stalls);
  const flag = stall > STALL_WARN_MS ? "  <-- stall over 50 ms" : "";
  console.log(`${label.padEnd(34)} median ${med.toFixed(2).padStart(9)} ms   max stall ${stall.toFixed(2).padStart(9)} ms${flag}`);
  return { label, median: med, stall };
}

const sizes = [
  { name: "small", unity: 20, uasset: 200, log: 200 },
  { name: "medium", unity: 200, uasset: 1000, log: 2000 },
  { name: "large", unity: 2000, uasset: 2000, log: 20000 },
];

const dir = mkdtempSync(join(tmpdir(), "bench-parsers-"));
try {
  console.log(`machine: ${process.platform} ${process.arch} node ${process.version}  (input in ${dir})`);
  const results = [];
  for (const s of sizes) {
    const sceneText = unitySceneText(s.unity);
    const scenePath = join(dir, `scene-${s.name}.unity`);
    writeFileSync(scenePath, sceneText);
    const header = uassetHeaderBytes();
    const entries = logEntries(s.log);

    results.push(await measure(`unity readUnityScene+sceneView (${s.name}, ${s.unity} objs)`, () => {
      const objs = readUnityScene(sceneText);
      sceneView(objs);
    }));
    results.push(await measure(`uasset parseUassetHeader x${s.uasset} (${s.name})`, () => {
      for (let i = 0; i < s.uasset; i++) parseUassetHeader(header);
    }));
    results.push(await measure(`log groupPatterns (${s.name}, ${s.log} entries)`, () => {
      groupPatterns("bench", entries);
    }));
  }
  const worst = results.filter((r) => r.stall > STALL_WARN_MS);
  console.log(
    worst.length
      ? `worth moving to Rust (stall > ${STALL_WARN_MS} ms): ${[...new Set(worst.map((r) => r.label.split(" ")[0]))].join(", ")}`
      : `no parser stalls over ${STALL_WARN_MS} ms at these sizes — keep in JS for now`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
