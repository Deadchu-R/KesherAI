/**
 * The child process of {@link runHeavy} (heavy-jobs.ts): receives one job (and, for the drives scan, maybe a cancel), runs it with the ordinary function of its
 * module, sends back the result (and, for the scans, progress about once a second) and ends.
 */
import { buildIndexFast } from "./disk-mft.js";
import { scanBigFolders } from "./big-folders.js";
import { findDuplicates } from "./disk-dupes.js";
import { runRetention } from "./retention.js";
import { sweepTemp } from "./temp-janitor.js";
import { Storage } from "./storage.js";
import type { HeavyJob, HeavyProgress, WorkerMessage } from "./heavy-jobs.js";

/** Sends a message to the server, then runs `after` once it left (the process may not exit before). */
function send(m: WorkerMessage, after?: () => void): void {
  if (!process.send) return after?.();
  process.send(m, () => after?.());
}

const cancelled = new AbortController();

/** Runs the job and returns its answer. */
async function run(job: HeavyJob): Promise<unknown> {
  let last = 0;
  // At most one progress message per second: the server only shows it.
  const onProgress = (p: HeavyProgress) => {
    if (Date.now() - last < 1000) return;
    last = Date.now();
    send({ type: "progress", progress: p });
  };
  switch (job.kind) {
    case "sweepTemp": {
      const { kind: _k, ...o } = job;
      return sweepTemp(o);
    }
    case "retention":
      return runRetention(job.layout, { ...(job.kinds ? { kinds: job.kinds } : {}), ...(job.now !== undefined ? { now: job.now } : {}) });
    case "diskIndex": {
      const { kind: _k, root, ...o } = job;
      return buildIndexFast(root, { ...o, onProgress }); // the fast helper first when `mft` is given (disk-mft.ts)
    }
    case "bigFolders": {
      const { kind: _k, roots, ...o } = job;
      return scanBigFolders(roots, { ...o, onProgress });
    }
    case "dupes": {
      const { kind: _k, folders, ...o } = job;
      return findDuplicates(folders, { ...o, onProgress });
    }
    case "storage":
      return new Storage(job.home).scanHere(job.listing);
    case "drives":
      return new Storage(job.home).scanDrivesHere(job.drives, { ...(job.kesherDirs ? { kesherDirs: job.kesherDirs } : {}), ...(job.allRoots ? { allRoots: job.allRoots } : {}) }, cancelled.signal);
  }
}

let started = false;
process.on("message", (m: HeavyJob | { type: "cancel" }) => {
  if ("type" in m) return cancelled.abort();
  if (started) return;
  started = true;
  run(m).then(
    (result) => send({ type: "done", result }, () => process.exit(0)),
    (e: unknown) => send({ type: "error", message: e instanceof Error ? e.message : String(e) }, () => process.exit(1)),
  );
});
