/**
 * Walking folders for PC Health: listing one for the scan, measuring one, and deleting one in one pass that counts what
 * really went. The work runs in up to {@link THREADS} worker threads with plain synchronous calls: several times faster than one promise per
 * file, and neither the server's event loop nor its file system threads wait behind it.
 * Links and junctions are never followed: the link itself is removed and its target is not touched.
 */
import { lstat } from "node:fs/promises";
import { Worker } from "node:worker_threads";

/** Threads at once: enough to overlap the drive's waiting, few enough not to flood it. */
export const THREADS = 4;
/** Deletions at once: gentler on the drive than reading. */
const DELETES = 2;
/** How long a thread without work is kept. */
const IDLE_MS = 500;

/** The worker: plain JavaScript in a string, so it starts the same from the sources, a build and the packaged app. */
const SOURCE = `
const { parentPort } = require("node:worker_threads");
const fs = require("node:fs");
const { join } = require("node:path");
const BUSY = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
const nap = new Int32Array(new SharedArrayBuffer(4));

// True when it removed something, false when it was already gone; a busy one is tried once more.
function remove(job) {
  for (let again = true; ; again = false) {
    try {
      job();
      return true;
    } catch (e) {
      if (e.code === "ENOENT") return false;
      if (!again || !BUSY.has(e.code)) throw e;
      Atomics.wait(nap, 0, 0, 100);
    }
  }
}

function measure(path) {
  let st;
  try { st = fs.lstatSync(path); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let entries;
  try { entries = fs.readdirSync(path, { withFileTypes: true }); } catch { return 0; }
  let sum = 0;
  for (const e of entries) if (!e.isSymbolicLink()) sum += measure(join(path, e.name));
  return sum;
}

// One folder for the scan: its sub-folders, and each file's size and time. Undefined when it cannot be read.
function list(path) {
  let entries;
  try { entries = fs.readdirSync(path, { withFileTypes: true }); } catch { return undefined; }
  const out = { seen: entries.length, dirs: [], files: [] };
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.dirs.push(e.name);
    else if (e.isFile()) {
      try {
        const st = fs.lstatSync(join(path, e.name));
        out.files.push([e.name, st.size, st.mtimeMs]);
      } catch {}
    }
  }
  return out;
}

// Adds to out.bytes what really went; true when the path is gone. What cannot be removed stays and the rest goes.
function wipe(path, out) {
  try {
    const st = fs.lstatSync(path);
    if (st.isSymbolicLink()) {
      // The link itself; a Windows junction that refuses unlink goes with rmdir, which also leaves its target.
      remove(() => {
        try { fs.unlinkSync(path); } catch (e) { if (e.code === "ENOENT") throw e; fs.rmdirSync(path); }
      });
      return true;
    }
    if (!st.isDirectory()) {
      if (remove(() => fs.unlinkSync(path))) out.bytes += st.size;
      return true;
    }
    // A folder that cannot be listed may still be empty: rmdir below says.
    let names = [];
    try { names = fs.readdirSync(path); } catch {}
    let all = true;
    for (const n of names) if (!wipe(join(path, n), out)) all = false;
    if (all) remove(() => fs.rmdirSync(path));
    return all;
  } catch (e) {
    if (e.code === "ENOENT") return true;
    out.error = out.error || { code: e.code, message: e.message };
    return false;
  }
}

parentPort.on("message", ({ op, path }) => {
  const out = { bytes: 0 };
  if (op === "delete") wipe(path, out);
  else if (op === "list") out.listing = list(path);
  else out.bytes = measure(path);
  parentPort.postMessage(out);
});
`;

/** One folder as the scan sees it; links are not in it. */
export interface Listing {
  /** Entries in the folder, links too. */
  seen: number;
  dirs: string[];
  /** Name, bytes, modified time (ms). */
  files: Array<[string, number, number]>;
}

interface Reply {
  bytes: number;
  listing?: Listing;
  error?: { code?: string; message: string };
}

interface Job {
  op: "list" | "measure" | "delete";
  path: string;
  done: (r: Reply) => void;
}

interface Thread {
  worker: Worker;
  job?: Job | undefined;
  idle?: NodeJS.Timeout | undefined;
}

/** Waiting work, newest first (the order does not matter); deletions have their own line, as fewer of them run at once. */
const reads: Job[] = [];
const deletes: Job[] = [];
const threads = new Set<Thread>();

function start(): Thread {
  const t: Thread = { worker: new Worker(SOURCE, { eval: true, execArgv: [] }) };
  threads.add(t);
  const end = (why: string): void => {
    if (!threads.delete(t)) return;
    clearTimeout(t.idle);
    t.job?.done({ bytes: 0, error: { message: why } });
    t.job = undefined;
    pump();
  };
  t.worker.on("message", (r: Reply) => {
    const job = t.job!;
    t.job = undefined;
    // Nothing to do: the thread does not keep the program running, and ends after a while.
    t.worker.unref();
    t.idle = setTimeout(() => {
      threads.delete(t);
      void t.worker.terminate();
    }, IDLE_MS);
    t.idle.unref();
    job.done(r);
    pump();
  });
  t.worker.on("error", (e: Error) => end(e.message));
  t.worker.on("exit", () => end("The file thread ended."));
  return t;
}

/** Hands waiting jobs to free threads, starting threads up to the limit. */
function pump(): void {
  for (;;) {
    let deleting = 0;
    for (const t of threads) if (t.job?.op === "delete") deleting++;
    const line = deletes.length && deleting < DELETES ? deletes : reads;
    if (!line.length) return;
    const t = [...threads].find((x) => !x.job) ?? (threads.size < THREADS ? start() : undefined);
    if (!t) return;
    clearTimeout(t.idle);
    t.job = line.pop()!;
    t.worker.ref();
    t.worker.postMessage({ op: t.job.op, path: t.job.path });
  }
}

const walk = (op: Job["op"], path: string) =>
  new Promise<Reply>((done) => {
    (op === "delete" ? deletes : reads).push({ op, path, done });
    pump();
  });

/** One folder's sub-folders and files (sizes and times); undefined when it cannot be read. */
export async function listDir(path: string): Promise<Listing | undefined> {
  const r = await walk("list", path);
  // Only a thread that ended gives an error here: the scan stops rather than report less than there is.
  if (r.error) throw new Error(r.error.message);
  return r.listing;
}

/** Bytes in a folder or file (links not followed). */
export async function bytesOf(path: string): Promise<number> {
  const st = await lstat(path).catch(() => undefined);
  if (!st) return 0;
  return st.isDirectory() ? (await walk("measure", path)).bytes : st.size;
}

/** What a deletion did. */
export interface Deleted {
  /** Bytes of the files that are really gone. */
  bytes: number;
  /** The first failure; something was left. */
  error?: Error;
}

/**
 * Deletes a file, a link or a folder tree.
 *
 * @param path - What to delete. The caller has checked it against the never-delete list just before.
 */
export async function deleteTree(path: string): Promise<Deleted> {
  const r = await walk("delete", path);
  return r.error ? { bytes: r.bytes, error: Object.assign(new Error(r.error.message), { code: r.error.code }) } : { bytes: r.bytes };
}
