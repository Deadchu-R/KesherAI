/**
 * The bench command: measures this process (memory of every KesherAI process, event-loop lag p50/p95) and saves the
 * numbers with the version into `perf-baseline.json` in the data folder.
 *
 *   node --conditions=source --import tsx packages/core/src/perf-bench.ts [baseline|current] [dataDir]
 *
 * The model numbers (time to first token, tokens per second, load/unload) need the running app: take those with
 * `POST /api/perf/run` (Settings › Performance has the button). `dataDir` defaults to `KESHER_DATA_DIR`, else `~/.kesher`.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { comparePerf, perfFilePath, runPerf, savePerfRun } from "./perf-baseline.js";

async function version(): Promise<string> {
  try {
    const p = JSON.parse(await readFile(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version?: string };
    return p.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  const as = process.argv[2] === "current" ? "current" : "baseline";
  const root = process.argv[3] ?? process.env.KESHER_DATA_DIR ?? join(homedir(), ".kesher");
  const run = await runPerf({ version: await version(), windowMs: 5000 });
  const file = await savePerfRun(root, run, as);
  console.info(`saved ${as} (version ${run.version}) to ${perfFilePath(root)}`);
  for (const r of comparePerf(file.baseline, file.runs[file.runs.length - 1])) console.info(`${r.key}\t${r.baseline ?? "-"}\t${r.current ?? "-"}\t${r.unit}`);
}

void main();
