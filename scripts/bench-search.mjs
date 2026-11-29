// Baseline for log search and workspace file indexing/search (WORK_LIST, performance: napi-rs decision).
//
// Run `NODE_OPTIONS=--max-old-space-size=4096 pnpm -s build:packages` first, then `pnpm bench:search`
// (flags: `--files=N --file-kb=N --log-lines=N`, or `--full` for 50,000 files / ~2 GB and a 10M-line / ~1 GB log).
// It builds a synthetic workspace and an Unreal-style log in a temp dir, times what the server does (the real
// LogReader and the chat's `search` tool and code index, from the built packages), and reports per step: ms, the
// process's peak RSS so far and the longest event-loop stall (perf_hooks). A stall is the main risk: while the loop is
// blocked, the whole server (chat streams, remote) stops answering. Nothing leaves the machine; the temp dir is removed.
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"]; }));
const FULL = !!args.full;
const FILES = Number(args.files ?? (FULL ? 50_000 : 3_000));
const FILE_KB = Number(args["file-kb"] ?? (FULL ? 40 : 20));
const LOG_LINES = Number(args["log-lines"] ?? (FULL ? 10_000_000 : 400_000));

/** Deterministic random numbers (the same workspace every run). */
function prng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const rnd = prng(42);
const WORDS = ["player", "health", "update", "render", "Actor", "Component", "spawn", "damage", "inventory", "texture", "shader", "buffer", "tick", "mesh", "camera", "input", "audio", "scene", "prefab", "network"];
const pick = () => WORDS[Math.floor(rnd() * WORDS.length)];
/** The planted words: found in a handful of places (rare) or on most lines (common). */
const RARE = "zqxRareMarker";
const COMMON = "player";

/** One line of source code or notes. */
const codeLine = (i) => `    public void ${pick()}${pick()}${i}(int ${pick()}) { ${pick()}.${pick()}(${i}); }`;

/** Writes the workspace: nested folders, mixed C#/C++/header/markdown/json, a few ignored folders. */
async function makeWorkspace(dir) {
  const exts = [".cs", ".cpp", ".h", ".md", ".json"];
  const lines = Math.max(1, Math.round((FILE_KB * 1024) / 70));
  const block = Array.from({ length: lines }, (_, i) => codeLine(i)).join("\n");
  for (let i = 0; i < FILES; i++) {
    const folder = join(dir, "Source", `m${i % 50}`, `s${i % 7}`);
    if (i < 350) await mkdir(folder, { recursive: true });
    const ext = exts[i % exts.length];
    const head = ext === ".cs" || ext === ".cpp" || ext === ".h" ? `public class ${pick()}${pick()}${i} {\n` : "";
    const rare = i % 997 === 0 ? `\n// ${RARE} ${i}` : "";
    await writeFile(join(folder, `f${i}${ext}`), head + block + rare + "\n}\n");
  }
  // Folders the tools skip (a Unity/Unreal project has many): they must cost nothing.
  await mkdir(join(dir, "node_modules", "x"), { recursive: true });
  await writeFile(join(dir, "node_modules", "x", "big.js"), block);
}

/** Writes an Unreal-style log (mixed levels, a stack trace every so often), streaming so memory stays flat. */
async function makeLog(file, lines) {
  const out = createWriteStream(file);
  const start = Date.parse("2026-11-01T00:00:00Z");
  const levels = ["Log", "Log", "Log", "Log", "Warning: ", "Error: "];
  let chunk = "";
  for (let i = 0; i < lines; i++) {
    const t = new Date(start + i * 90);
    const stamp = t.toISOString().replace(/[-:]/g, (m) => (m === "-" ? "." : ".")).replace("T", "-").replace(/\.(\d{3})Z$/, ":$1");
    const lv = levels[i % levels.length];
    const msg = `${pick()} ${pick()} ${i % 5 === 0 ? COMMON : "ok"} id=${i}${i % 100_003 === 7 ? ` ${RARE}` : ""}`;
    chunk += `[${stamp}][${i % 999}]LogGame: ${lv === "Log" ? "" : lv}${msg}\n`;
    if (i % 2000 === 1999 && lv === "Error: ") chunk += "    at Game.Update (Game.cs:12)\n    at Engine.Tick (Engine.cs:99)\n";
    if (chunk.length > 1 << 20) { if (!out.write(chunk)) await once(out, "drain"); chunk = ""; }
  }
  out.end(chunk);
  await once(out, "finish");
}

/** Runs one step: ms, peak RSS so far (MB), longest event-loop stall (ms). */
async function step(name, fn) {
  const h = monitorEventLoopDelay({ resolution: 5 });
  h.enable();
  const t0 = performance.now();
  const note = await fn();
  const ms = performance.now() - t0;
  await new Promise((r) => setTimeout(r, 20)); // lets a stall that ended with the step be recorded
  h.disable();
  const row = { step: name, ms: Math.round(ms), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), maxStallMs: Math.round(h.max / 1e6), note: note ?? "" };
  console.log(`${name.padEnd(46)} ${String(row.ms).padStart(7)} ms  rss ${String(row.peakRssMB).padStart(5)} MB  stall ${String(row.maxStallMs).padStart(6)} ms  ${row.note}`);
  return row;
}

const tmp = await mkdtemp(join(tmpdir(), "kesher-bench-"));
try {
  const { LogReader } = await import(pathToFileURL(join(ROOT, "packages/core/dist/log-reader.js")).href);
  const agent = await import(pathToFileURL(join(ROOT, "packages/agent/dist/index.js")).href);
  const searchTool = agent.CODE_TOOLS.find((t) => t.spec.name === "search");
  const ws = join(tmp, "ws");
  const logFile = join(tmp, "Editor.log");
  console.log(`Building ${FILES} files x ~${FILE_KB} KB and a ${LOG_LINES}-line log in a temp folder...`);
  await makeWorkspace(ws);
  await makeLog(logFile, LOG_LINES);
  console.log(`Workspace ~${Math.round((FILES * FILE_KB) / 1024)} MB, log ${Math.round((await stat(logFile)).size / 1048576)} MB (the reader keeps the last 16 MB).`);

  const reader = new LogReader({ root: join(tmp, "data"), home: tmp, platform: process.platform, env: {} });
  const added = await reader.addFile(logFile);
  const id = added.id;
  const since = Date.parse("2026-11-01T00:00:00Z") + Math.floor(LOG_LINES * 0.99) * 90;
  const rows = [];
  rows.push(await step("log: first read + parse (cold)", async () => `${(await reader.entries(id)).entries.length} entries`));
  rows.push(await step("log search: rare word", async () => `${(await reader.search(id, { q: RARE })).hits.length} hits`));
  rows.push(await step("log search: common word", async () => `${(await reader.search(id, { q: COMMON })).hits.length} hits`));
  rows.push(await step("log search: regex + since", async () => `${(await reader.search(id, { q: "id=\\d+7\\b", regex: true, since })).hits.length} hits`));
  const ctx = { workspace: ws, signal: new AbortController().signal, recordChange() {} };
  rows.push(await step("files: first index (code index)", async () => `${(await agent.indexProject(ws)).length} files indexed`));
  rows.push(await step("files: re-index, nothing changed", async () => `${(await agent.indexProject(ws)).length} files`));
  const now = new Date();
  for (let i = 0; i < 100; i++) await utimes(join(ws, "Source", `m${(i * 3) % 50}`, `s${(i * 3) % 7}`, `f${i * 3}${[".cs", ".cpp", ".h", ".md", ".json"][(i * 3) % 5]}`), now, new Date(Date.now() + 1000 * (i + 1))).catch(() => {});
  rows.push(await step("files: re-index after 100 changed", async () => `${(await agent.indexProject(ws)).length} files`));
  rows.push(await step("files: content search (rare word, all files)", async () => `${((await searchTool.run({ pattern: RARE }, ctx)).output.match(/\n/g) ?? []).length + 1} lines`));
  rows.push(await step("files: content search (common, stops at 300)", async () => `${((await searchTool.run({ pattern: COMMON }, ctx)).output.match(/\n/g) ?? []).length + 1} lines`));
  const worst = rows.reduce((a, r) => (r.maxStallMs > a.maxStallMs ? r : a));
  console.log(`\nLongest stall: ${worst.maxStallMs} ms (${worst.step}); slowest step: ${Math.max(...rows.map((r) => r.ms))} ms.`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
