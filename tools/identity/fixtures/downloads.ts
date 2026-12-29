/**
 * MD5.1 (docs/RUST_SPLIT.md, MD-01): a recording of the download queue's resume, repair, file checks and the owner's
 * tap, as packages/downloads does them today. Made-up bytes; `fetch` is a stand-in that only notes the ranges it was
 * asked for, so nothing goes on the network.
 *
 * Writes `downloads.jsonl`, one line per scenario: the server, the files before, and after each step the ranges asked,
 * the job and the files. `packages/core/src/downloads.scenarios.test.ts` holds it to the TypeScript and
 * kesherd's `queue/replay.rs` to the Rust queue.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/downloads.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - HTTPS `GET` with an optional `range`; redirects. The Hugging Face token (not recorded here).
 * - The files: `<dest>`, `<dest>.part`, `<dest>.part.json`, `downloads.json` (restore); free disk space.
 * - The settings (parts, speed limit, concurrency, "check big files"), what keeps the PC busy, the clock and timers.
 * - The owner's actions: add, resume, pause, cancel, restart, Verify and Repair. Nothing else starts a download.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadManager } from "../../../packages/downloads/src/downloader.js";
import { writeGolden } from "../golden.mjs";

const URL_ = "https://huggingface.co/a/b/resolve/main/m.gguf";
/** 64 bytes, none of them zero. */
const WHOLE = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/";
const sha = (text: string) => createHash("sha256").update(text, "latin1").digest("hex");
const PARTS_MIN = 16;
const SCAN_BLOCK = 8;

/** What the server does: `ranges` "yes" sends 206, "ignore" the whole file, "probe" answers only `bytes=0-0` with 206. */
interface Server {
  content: string;
  ranges: "yes" | "ignore" | "probe";
  status?: number;
}
type Step =
  | { do: "add"; server: Server; paused?: true }
  | { do: "restore"; server: Server; status: "queued" | "paused" | "cancelled" }
  | { do: "resume" | "verify" | "repair" | "wait"; server?: Server }
  | { do: "damage"; from: number; to: number }
  | { do: "cut"; length: number };
interface Scenario {
  name: string;
  parts: number;
  size?: number;
  sha256?: string;
  files?: { dest?: string; part?: string; saved?: unknown };
  steps: Step[];
}

const good: Server = { content: WHOLE, ranges: "yes" };
const saved = (done: [number, number]) => ({ size: 64, parts: [{ start: 0, end: 31, done: done[0] }, { start: 32, end: 63, done: done[1] }] });
const preallocated = (a: number, b: number) => WHOLE.slice(0, a).padEnd(32, "\0") + WHOLE.slice(32, 32 + b).padEnd(32, "\0");
const full = { size: 64, sha256: sha(WHOLE) };
const fetched: Step = { do: "add", server: good };
const verify: Step = { do: "verify" };

const scenarios: Scenario[] = [
  { name: "a part file is resumed", parts: 1, ...full, files: { part: WHOLE.slice(0, 40) }, steps: [{ do: "add", server: good }] },
  { name: "a server that ignores ranges starts from zero", parts: 1, ...full, files: { part: "xxxxx" }, steps: [{ do: "add", server: { content: WHOLE, ranges: "ignore" } }] },
  { name: "a big file comes in parts", parts: 2, ...full, steps: [fetched] },
  { name: "saved parts are resumed", parts: 2, ...full, files: { part: preallocated(10, 32), saved: saved([10, 32]) }, steps: [fetched] },
  { name: "saved parts of another size start over in one stream", parts: 2, ...full, files: { part: preallocated(10, 4), saved: { ...saved([10, 4]), size: 65 } }, steps: [fetched] },
  { name: "a refused range falls back to one stream", parts: 2, ...full, steps: [{ do: "add", server: { content: WHOLE, ranges: "probe" } }] },
  { name: "a wrong hash removes the download", parts: 1, ...full, steps: [{ do: "add", server: { content: WHOLE.toUpperCase(), ranges: "yes" } }] },
  { name: "a server error fails and keeps the part", parts: 1, ...full, files: { part: WHOLE.slice(0, 9) }, steps: [{ do: "add", server: { content: WHOLE, ranges: "yes", status: 500 } }] },
  { name: "a good file passes the check", parts: 1, ...full, steps: [fetched, verify] },
  { name: "holes in a file of parts are fetched alone", parts: 2, ...full, steps: [fetched, { do: "damage", from: 8, to: 15 }, verify, { do: "wait" }, { do: "repair" }] },
  { name: "holes across two parts", parts: 2, ...full, steps: [fetched, { do: "damage", from: 24, to: 39 }, verify, { do: "repair" }] },
  { name: "one stream is repaired whole", parts: 1, ...full, steps: [fetched, { do: "damage", from: 8, to: 15 }, verify, { do: "wait" }, { do: "repair" }] },
  { name: "mostly holes is repaired whole", parts: 2, ...full, steps: [fetched, { do: "damage", from: 0, to: 39 }, verify, { do: "repair" }] },
  { name: "a short file is repaired whole", parts: 2, ...full, steps: [fetched, { do: "cut", length: 50 }, verify, { do: "repair" }] },
  { name: "repaired ranges that still differ ask for the whole file", parts: 2, ...full, steps: [fetched, { do: "damage", from: 8, to: 15 }, verify, { do: "repair", server: { content: WHOLE.toUpperCase(), ranges: "yes" } }, { do: "repair", server: good }] },
  { name: "a repair whose ranges are refused asks for the whole file", parts: 2, ...full, steps: [fetched, { do: "damage", from: 8, to: 15 }, verify, { do: "repair", server: { content: WHOLE, ranges: "ignore" } }] },
  { name: "tap: a paused download waits for resume", parts: 1, ...full, steps: [{ do: "add", server: good, paused: true }, { do: "wait" }, { do: "resume" }] },
  { name: "tap: a restored paused download fetches nothing", parts: 1, ...full, files: { part: WHOLE.slice(0, 20) }, steps: [{ do: "restore", server: good, status: "paused" }, { do: "resume" }] },
  { name: "tap: a restored cancelled download fetches nothing", parts: 1, ...full, steps: [{ do: "restore", server: good, status: "cancelled" }, { do: "wait" }] },
  { name: "a restored queued download goes on", parts: 1, ...full, files: { part: WHOLE.slice(0, 20) }, steps: [{ do: "restore", server: good, status: "queued" }] },
];

let server: Server = good;
let asked: string[] = [];
const fake = async (_url: string, init?: RequestInit): Promise<Response> => {
  const range = new Headers(init?.headers).get("range") ?? "";
  asked.push(range);
  if (server.status) return new Response("no", { status: server.status, statusText: "Internal Server Error" });
  const at = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (at && (server.ranges === "yes" || (server.ranges === "probe" && range === "bytes=0-0"))) {
    const from = Number(at[1]);
    const to = at[2] ? Number(at[2]) : server.content.length - 1;
    const body = Buffer.from(server.content.slice(from, to + 1), "latin1");
    return new Response(body, { status: 206, headers: { "content-length": String(body.length), "content-range": `bytes ${from}-${to}/${server.content.length}` } });
  }
  const body = Buffer.from(server.content, "latin1");
  return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
};

const read = (path: string) => readFile(path, "latin1").catch(() => null);

async function play(s: Scenario, root: string) {
  const dest = join(root, "models", "m.gguf");
  const part = `${dest}.part`;
  await mkdir(join(root, "models"), { recursive: true });
  if (s.files?.dest !== undefined) await writeFile(dest, s.files.dest, "latin1");
  if (s.files?.part !== undefined) await writeFile(part, s.files.part, "latin1");
  if (s.files?.saved !== undefined) await writeFile(`${part}.json`, JSON.stringify(s.files.saved));

  const dm = new DownloadManager(1);
  dm.parts = s.parts;
  dm.parallelMinBytes = PARTS_MIN;
  dm.scanBlock = SCAN_BLOCK;
  dm.partBackoffMs = 1;
  let id = "";
  const settle = async () => {
    for (let i = 0; i < 2000; i++) {
      await new Promise((done) => setTimeout(done, 5));
      const job = dm.get(id)!;
      // `checking` is private; a finished check or repair is what lets the job be dismissed and acted on again.
      const busy = (dm as unknown as { jobs: Map<string, { checking?: boolean }> }).jobs.get(id)?.checking;
      if (!busy && !["queued", "downloading", "verifying"].includes(job.status)) return;
    }
    throw new Error(`${s.name}: never settled`);
  };

  const after = [];
  for (const step of s.steps) {
    asked = [];
    if ("server" in step && step.server) server = step.server;
    const req = { url: URL_, dest, ...(s.size !== undefined ? { size: s.size } : {}), ...(s.sha256 ? { sha256: s.sha256 } : {}) };
    if (step.do === "add") id = dm.enqueue(req, step.paused === true, "one").id;
    else if (step.do === "restore") {
      const list = join(root, "downloads.json");
      await writeFile(list, JSON.stringify({ version: 1, jobs: [{ id: "one", req, status: step.status }] }));
      await dm.restore(list);
      id = "one";
    } else if (step.do === "resume") dm.retry(id);
    else if (step.do === "verify") await dm.verify(id);
    else if (step.do === "repair") await dm.repair(id);
    else if (step.do === "damage" || step.do === "cut") {
      const now = (await read(dest))!;
      const next = step.do === "cut" ? now.slice(0, step.length) : now.slice(0, step.from) + "\0".repeat(step.to - step.from + 1) + now.slice(step.to + 1);
      await writeFile(dest, next, "latin1");
    }
    await settle();
    // Restore of a queued job ran before `settle` could be asked about it: the requests are all in by now.
    const job = dm.get(id)!;
    const json = await read(`${part}.json`);
    after.push({
      requests: [...asked].sort(),
      job: {
        status: job.status,
        received: job.received,
        ...(job.integrity ? { integrity: job.integrity } : {}),
        ...(job.repair ? { repair: job.repair } : {}),
        ...(job.error ? { error: job.error } : {}),
      },
      files: { dest: await read(dest), part: await read(part), saved: json === null ? null : (JSON.parse(json) as unknown) },
    });
  }
  await dm.flush();
  return { ...s, after };
}

const realFetch = globalThis.fetch;
globalThis.fetch = fake as typeof fetch;
const root = await mkdtemp(join(tmpdir(), "download-scenarios-"));
const lines: unknown[] = [];
try {
  for (const [n, scenario] of scenarios.entries()) lines.push(await play(scenario, join(root, String(n))));
} finally {
  globalThis.fetch = realFetch;
  await rm(root, { recursive: true, force: true });
}
writeGolden("downloads", lines);
