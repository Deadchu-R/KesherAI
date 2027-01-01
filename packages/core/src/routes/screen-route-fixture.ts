import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createKesherServer } from "../server.js";
import type { KesherServer } from "../server/options.js";

/** How big the made-up data folder is (NS1: "thousands of chats, 300 tasks, a large library"). */
export interface BigFolderSize {
  chats: number;
  tasks: number;
  projects: number;
}

/** The size the screen-route limit test uses. */
export const BIG_FOLDER: BigFolderSize = { chats: 3000, tasks: 300, projects: 300 };

/** Outside programs a screen route might start; each fake sleeps instead of doing anything real. */
const FAKE_PROGRAMS = ["nvidia-smi", "rocm-smi", "git", "powershell", "wmic", "tailscale", "ollama", "df"];

/** A made-up data folder with a running (not listening) server on it. */
export interface BigFolder {
  server: KesherServer;
  /** The temp folder everything lives in. */
  root: string;
  /** Stops the server, restores PATH and deletes the temp folder (never anything else). */
  dispose(): Promise<void>;
}

/**
 * Writes one fake program into `dir`: a node script that sleeps `sleepMs`, plus a `.cmd` (Windows) or
 * shell (other) launcher with the program's name. It never does anything real.
 */
async function writeFakeProgram(dir: string, name: string, sleepMs: number): Promise<void> {
  const script = join(dir, `${name}.fake.js`);
  await writeFile(script, `setTimeout(() => process.exit(0), ${sleepMs});\n`);
  if (process.platform === "win32") {
    await writeFile(join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
  } else {
    const launcher = join(dir, name);
    await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
    await chmod(launcher, 0o755);
  }
}

/** Runs `work(i)` for 0..count-1, `width` at a time. */
async function inBatches(count: number, width: number, work: (i: number) => Promise<unknown>): Promise<void> {
  for (let start = 0; start < count; start += width) {
    await Promise.all(Array.from({ length: Math.min(width, count - start) }, (_, k) => work(start + k)));
  }
}

/**
 * Builds the big made-up data folder in a temp dir, through the server's own routes and classes (so the
 * files have the real shape), with slow fake outside programs first on PATH. Nothing real is started,
 * no network is used.
 *
 * @param size - How much to make; default {@link BIG_FOLDER}.
 * @param fakeSleepMs - How long each fake program sleeps before it exits.
 */
export async function buildBigFolder(size: BigFolderSize = BIG_FOLDER, fakeSleepMs = 6000): Promise<BigFolder> {
  const root = await mkdtemp(join(tmpdir(), "kesher-screens-"));
  const fakeBin = join(root, "fake-bin");
  await mkdir(fakeBin);
  for (const name of FAKE_PROGRAMS) await writeFakeProgram(fakeBin, name, fakeSleepMs);
  const oldPath = process.env.PATH;
  process.env.PATH = `${fakeBin}${delimiter}${oldPath ?? ""}`;

  const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [] });
  const post = (url: string, payload: object) => server.app.inject({ method: "POST", url, payload });
  await inBatches(size.chats, 50, (i) => post("/api/conversations", { title: `Made-up chat ${i}` }));
  await inBatches(size.projects, 20, (i) => post("/api/projects", { name: `Made-up project ${i}` }));
  for (let i = 0; i < size.tasks; i++) {
    await server.services.taskInbox?.add({ title: `Made-up task ${i}`, goal: "Nothing; a made-up task for the limit test.", held: true, quiet: true });
  }

  return {
    server,
    root,
    async dispose() {
      await server.close().catch(() => undefined);
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
