// KesherAI baseline benchmark (S1; Rust migration research #16): RAM per process, cold start,
// RAG search time and bundle size, as one JSON report for CI (macOS and Windows) to upload.
//
// Run after a build (`pnpm build:packages`; the cold-start measurement needs the built packages):
//   node docs/benchmark/baseline.mjs            (report to stdout + docs/benchmark/baseline-report.json)
// Flags: --runs=N (cold-start runs, default 3), --files=N (documents in the RAG base, default 40),
// --queries=N (searches, default 5), --out=FILE (default docs/benchmark/baseline-report.json).
//
// What it measures, without the network and without model downloads:
//   cold start  - `node packages/core/dist/main.js` (the same entry the desktop imports the
//                server from) with a fresh data dir until `GET /api/health` answers; median of runs.
//   RAM         - peak working set of the server process at start-up (OS counters: PowerShell on
//                Windows, `ps` on macOS; Node's rss elsewhere), of the benchmark process after a
//                full RAG index+search, and the machine's free memory.
//   RAG search  - a real `Knowledge` base: synthetic documents in a temp folder, indexed, then
//                `search()` timed (BM25 prefix search; no embedding model needed).
//   bundle size - packages/*/dist, apps/web/dist, apps/desktop/dist (bytes on disk).
//
// The report is JSON between the `:: KesherAI baseline benchmark` marker lines, so CI can slice
// it out of the log as well as read the file written with --out.

import { spawn, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpus, totalmem, freemem, tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([\w-]+)(?:=([^]*))?$/.exec(a);
  if (m) args[m[1]] = m[2] ?? "true";
}
const runs = Math.max(1, Number(args.runs) || 3);
const fileCount = Math.max(4, Number(args.files) || 40);
const queries = Math.max(1, Number(args.queries) || 5);
const outPath = args.out === "false" ? undefined : resolve(repo, args.out ?? "docs/benchmark/baseline-report.json");
const KNOWLEDGE_DIST = join(repo, "packages", "core", "dist", "knowledge.js");
const MAIN_DIST = join(repo, "packages", "core", "dist", "main.js");

/** Runs a command and returns its stdout ("" on any failure). */
function run(cmd) {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  } catch {
    return "";
  }
}

/** Memory of a running pid in MiB, or null when the OS does not report it. */
function pidRssMiB(pid) {
  if (process.platform === "win32") {
    const n = Number(run(`powershell -NoProfile -Command "(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64"`).trim());
    return n > 0 ? n / 1048576 : null;
  }
  if (process.platform === "darwin") {
    const n = Number(run(`ps -o rss= -p ${pid}`).trim());
    return n > 0 ? n / 1024 : null;
  }
  return null;
}

/** The recursive size of a folder in bytes (0 when it does not exist). */
function dirBytes(dir) {
  if (!existsSync(dir)) return 0;
  let sum = 0;
  const stack = [dir];
  while (stack.length) {
    const p = stack.pop();
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const full = join(p, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) sum += statSync(full).size;
    }
  }
  return sum;
}

/** One cold start of the server: spawn, wait until /api/health answers, then kill. Returns ms and peak MiB. */
async function coldStartOnce(dataDir, port) {
  const t0 = performance.now();
  const child = spawn(process.execPath, [MAIN_DIST, `--port=${port}`, `--data-dir=${dataDir}`], {
    cwd: repo,
    stdio: ["ignore", "ignore", "ignore"],
  });
  let peak = 0;
  const watch = setInterval(() => {
    peak = Math.max(peak, pidRssMiB(child.pid) ?? 0);
  }, 250);
  try {
    const deadline = t0 + 120000;
    let up = false;
    while (performance.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) { up = true; break; }
      } catch { /* not listening yet */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!up) throw new Error("server did not answer /api/health within 120 s");
    return { ms: Math.round(performance.now() - t0), peakMiB: peak || pidRssMiB(child.pid) };
  } finally {
    clearInterval(watch);
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Synthetic documents for the RAG base: shared topic words so ranking has something to do. */
function writeCorpus(dir) {
  mkdirSync(dir, { recursive: true });
  const topics = ["embedding", "tokenizer", "vector", "index", "query", "batch", "cache", "search"];
  for (let i = 0; i < fileCount; i++) {
    const topic = topics[i % topics.length];
    const lines = [];
    for (let p = 0; p < 25; p++) {
      lines.push(
        `Paragraph ${p} of document ${i}. The ${topic} layer in KesherAI ${topic} handles ${topic} work ` +
          `with a small footprint and no network. Benchmark file ${i} records ${topic} timing and ${topic} memory.`,
      );
    }
    writeFileSync(join(dir, `doc-${String(i).padStart(3, "0")}.md`), lines.join("\n\n"), "utf8");
  }
  return topics;
}

const machine = {
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  cpus: cpus().length,
  totalMemMiB: Math.round(totalmem() / 1048576),
  freeMemMiB: Math.round(freemem() / 1048576),
  at: new Date().toISOString(),
};

console.log(":: KesherAI baseline benchmark start");
const report = { schema: 1, machine, coldStart: null, ram: null, rag: null, bundle: null };

// ---- bundle size (cheap; first so it is always in the report) ----
{
  const parts = [];
  for (const pkg of ["packages/core", "packages/agent", "packages/providers", "packages/shared", "packages/skills", "packages/plugin-sdk", "packages/downloads"]) {
    const bytes = dirBytes(join(repo, pkg, "dist"));
    if (bytes > 0) parts.push({ part: `${pkg}/dist`, bytes });
  }
  for (const p of ["apps/web/dist", "apps/desktop/dist"]) {
    const bytes = dirBytes(join(repo, ...p.split("/")));
    if (bytes > 0) parts.push({ part: p, bytes });
  }
  report.bundle = { parts, totalBytes: parts.reduce((a, p) => a + p.bytes, 0) };
}

// ---- cold start + server RAM ----
{
  if (!existsSync(MAIN_DIST)) {
    report.coldStart = { error: "packages/core/dist/main.js missing: run `pnpm build:packages` first" };
  } else {
    const tmp = mkdtempSync(join(tmpdir(), "kesher-bench-"));
    const samples = [];
    try {
      for (let i = 0; i < runs; i++) samples.push(await coldStartOnce(join(tmp, `run-${i}`), 7400 + i * 7));
      const sorted = [...samples].sort((a, b) => a.ms - b.ms);
      const med = sorted[Math.floor(sorted.length / 2)];
      report.coldStart = { runs: samples.map((s) => s.ms), medianMs: med.ms, minMs: sorted[0].ms };
      const peak = Math.max(0, ...samples.map((s) => s.peakMiB ?? 0));
      report.ram = { serverStartupMiB: peak > 0 ? Math.round(peak) : null };
    } catch (err) {
      report.coldStart = { error: String(err?.message ?? err) };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// ---- RAG: index a base, then time searches; RAM of this process over the whole thing ----
{
  const ragStartRss = process.memoryUsage().rss;
  const tmp = existsSync(KNOWLEDGE_DIST) ? mkdtempSync(join(tmpdir(), "kesher-bench-rag-")) : undefined;
  try {
    if (!tmp) throw new Error("packages/core/dist/knowledge.js missing: run `pnpm build:packages` first");
    const corpus = join(tmp, "corpus");
    const topics = writeCorpus(corpus);
    const { Knowledge } = await import(pathToFileURL(KNOWLEDGE_DIST).href);
    const k = new Knowledge(join(tmp, "kb"), () => undefined, undefined, { reindexOnLoad: false });
    const t0 = performance.now();
    await k.save({ name: "Benchmark", folders: [corpus] });
    await k.reindexAll(); // save() fires the index in the background; reindexAll() awaits every base.
    const indexMs = Math.round(performance.now() - t0);
    const times = [];
    let allHit = true;
    for (let q = 0; q < queries; q++) {
      const t1 = performance.now();
      const hits = await k.search(`${topics[q % topics.length]} layer timing`, undefined, 8);
      times.push(Math.round((performance.now() - t1) * 100) / 100);
      if (!hits.length) allHit = false;
    }
    const sorted = [...times].sort((a, b) => a - b);
    report.rag = {
      documents: fileCount,
      indexMs,
      searchMs: { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted[sorted.length - 1] },
      hitsPerQuery: allHit ? "all queries returned hits" : "some queries returned no hits",
    };
    report.ram = report.ram ?? {};
    report.ram.benchmarkProcessMiB = Math.round(Math.max(pidRssMiB(process.pid) ?? 0, process.memoryUsage().rss / 1048576, (ragStartRss + 1) / 1048576));
    k.close();
  } catch (err) {
    report.rag = { error: String(err?.message ?? err) };
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

const json = JSON.stringify(report, null, 2);
if (outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${json}\n`, "utf8");
}
// integrity checksum ("signed" report): sha256 of the report's JSON bytes without the trailing
// newline the file adds, written beside the file so CI (and a reviewer diffing two baselines)
// can tell a real report from a tampered or truncated one. Verify with:
//   node -e "const{createHash}=require('crypto'),f=require('fs');console.log(createHash('sha256').update(f.readFileSync('docs/benchmark/baseline-report.json','utf8').trimEnd()).digest('hex'))"
//   (PowerShell: `Get-FileHash` hashes the trailing newline too, so it will not match; the node line above does).
const checksum = createHash("sha256").update(json.trimEnd()).digest("hex");
if (outPath) writeFileSync(`${outPath}.sha256`, `${checksum}  baseline-report.json\n`, "utf8");
console.log(`:: KesherAI baseline report (bundle ${Math.round((report.bundle?.totalBytes ?? 0) / 1048576)} MiB) sha256=${checksum}`);
console.log(json);
console.log(":: KesherAI baseline benchmark end");