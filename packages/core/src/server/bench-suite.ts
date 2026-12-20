/**
 * Benchmark suite (S1): measures RAM per process, cold start, RAG search time and bundle size,
 * then signs the report. Runs on macOS and Windows (CI) and on Linux.
 * Signing is HMAC-SHA256; the key comes from the caller (a CI secret) and is never written.
 */
import { createHmac } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { canonicalBenchJson, type BenchProcessRam, type BenchReport } from "@kesher/shared";

const run = promisify(execFile);

/** Resident memory in bytes of one pid; 0 when the process is gone or the platform tool fails. */
export async function readRssBytes(pid: number, platform: string = process.platform): Promise<number> {
  try {
    if (platform === "win32") {
      const { stdout } = await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
      const cols = stdout.trim().split('","');
      const kb = Number((cols[4] ?? "").replace(/[^0-9]/g, ""));
      return Number.isFinite(kb) ? kb * 1024 : 0;
    }
    const { stdout } = await run("ps", ["-o", "rss=", "-p", String(pid)]);
    const kb = Number(stdout.trim());
    return Number.isFinite(kb) ? kb * 1024 : 0;
  } catch {
    return 0;
  }
}

/** RAM of each named process. */
export async function measureRam(procs: { name: string; pid: number }[]): Promise<BenchProcessRam[]> {
  return Promise.all(procs.map(async (p) => ({ ...p, rssBytes: await readRssBytes(p.pid) })));
}

/** Total size in bytes of all files under a folder; 0 when it does not exist. */
export async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await dirSizeBytes(p);
    else if (e.isFile()) total += (await stat(p)).size;
  }
  return total;
}

/** Milliseconds from spawn until the command prints `readyText` on stdout (rejects after `timeoutMs`). */
export function coldStartMs(command: string, args: string[], readyText: string, timeoutMs = 60_000): Promise<{ ms: number; pid: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    const pid = child.pid ?? 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("cold start timed out"));
    }, timeoutMs);
    let seen = "";
    child.stdout.on("data", (d: Buffer) => {
      seen += d.toString();
      if (seen.includes(readyText)) {
        clearTimeout(timer);
        const ms = performance.now() - t0;
        child.kill();
        resolve({ ms, pid });
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("exited before ready"));
    });
  });
}

/** Times `search(query)` once per query, in milliseconds. */
export async function timeSearches(search: (query: string) => Promise<unknown>, queries: string[]): Promise<number[]> {
  const out: number[] = [];
  for (const q of queries) {
    const t0 = performance.now();
    await search(q);
    out.push(performance.now() - t0);
  }
  return out;
}

/** Hex HMAC-SHA256 signature of the canonical report. */
export function signBenchReport(report: BenchReport, key: string): string {
  return createHmac("sha256", key).update(canonicalBenchJson(report)).digest("hex");
}

/** True when the signature matches the report. */
export function verifyBenchReport(report: BenchReport, key: string, signature: string): boolean {
  return signBenchReport(report, key) === signature;
}
