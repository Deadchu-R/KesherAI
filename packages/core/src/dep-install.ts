/**
 * The one-tap install of an optional package (Roee, 9.12: nothing is installed at app start; a package is downloaded at
 * first use or from Settings). Every tarball comes from the generated list in optional-deps-lock.ts, goes through the
 * app's own downloads (so it shows in the downloads circle), is checked against its npm integrity hash, and is
 * unpacked into the package's own folder (dep-store.ts). Nothing is trusted from the network but the bytes that match the
 * hash, and no path comes from outside: folders are built from the lock's names only.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadManager } from "@kesher/downloads";
import { extractArchive, waitForDownload } from "./llamacpp.js";
import { DEP_MARKER, depFolder, installedDep } from "./dep-store.js";
import { OPTIONAL_LOCK, type LockFile, type LockRoot } from "./optional-deps-lock.js";

/** The system the app runs on, as the lock names it. */
export interface Host {
  os: string;
  cpu: string;
  libc: "glibc" | "musl" | "";
}

/** @returns This computer's operating system, processor and (on Linux) C library, as npm names them. */
export function currentHost(): Host {
  let libc: Host["libc"] = "";
  if (process.platform === "linux") {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
    libc = header?.glibcVersionRuntime ? "glibc" : "musl";
  }
  return { os: process.platform, cpu: process.arch, libc };
}

/**
 * @param file - One tarball of the lock.
 * @param host - The system to install for.
 * @returns Whether the tarball is for that system (a package with no restriction is for every system).
 */
export function fitsHost(file: Pick<LockFile, "os" | "cpu" | "libc">, host: Host): boolean {
  return (!file.os || file.os.includes(host.os)) && (!file.cpu || file.cpu.includes(host.cpu)) && (!file.libc || !host.libc || file.libc.includes(host.libc));
}

/**
 * @param pkg - An optional package's npm name.
 * @param lock - The list to look in (the generated one by default; tests pass their own).
 * @returns Its entry in the lock, or undefined when it is not an optional package.
 */
export function lockOf(pkg: string, lock: readonly LockRoot[] = OPTIONAL_LOCK): LockRoot | undefined {
  return lock.find((r) => r.pkg === pkg);
}

/**
 * The tarballs one package needs on a system.
 *
 * @param pkg - An optional package's npm name.
 * @param host - The system (this computer by default).
 * @param lock - The list to look in (the generated one by default).
 * @returns The files to download, in install order, and their total size in bytes.
 */
export function planOf(pkg: string, host: Host = currentHost(), lock: readonly LockRoot[] = OPTIONAL_LOCK): { files: LockFile[]; bytes: number } {
  const files = (lockOf(pkg, lock)?.files ?? []).filter((f) => fitsHost(f, host));
  return { files, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}

/** @param file - A tarball of the lock. @returns Where npm keeps it. */
export function tarballUrl(file: Pick<LockFile, "name" | "version">): string {
  const base = file.name.split("/").pop();
  return `https://registry.npmjs.org/${file.name}/-/${base}-${file.version}.tgz`;
}

/**
 * Checks a file against an npm integrity string (`sha512-<base64>`).
 *
 * @param path - The file.
 * @param integrity - The expected integrity.
 * @returns Whether the file's SHA-512 matches.
 */
export async function matchesIntegrity(path: string, integrity: string): Promise<boolean> {
  const m = /^sha512-(.+)$/.exec(integrity);
  if (!m) return false;
  const hash = createHash("sha512");
  await new Promise<void>((resolve, reject) => createReadStream(path).on("data", (c) => hash.update(c)).on("end", resolve).on("error", reject));
  return hash.digest("base64") === m[1];
}

/** How an install stands. */
export interface DepInstallState {
  phase: "running" | "failed";
  /** 0 to 1, over the whole package. */
  progress: number;
  /** Why it failed (a short sentence). */
  error?: string;
}

/** Installs optional packages one at a time per package, and remembers how each stands for the interface. */
export class DepInstaller {
  private readonly runs = new Map<string, Promise<void>>();
  private readonly states = new Map<string, DepInstallState>();

  /**
   * @param downloads - The app's download manager.
   * @param host - The system to install for (this computer by default).
   * @param lock - What can be installed (the generated list by default; tests pass their own).
   */
  constructor(private readonly downloads: DownloadManager, private readonly host: Host = currentHost(), private readonly lock: readonly LockRoot[] = OPTIONAL_LOCK) {}

  /**
   * @param pkg - An optional package's npm name.
   * @returns The running or failed state, or undefined when nothing is going on.
   */
  state(pkg: string): DepInstallState | undefined {
    return this.states.get(pkg);
  }

  /**
   * Starts installing a package (a second call while it runs joins the same install).
   *
   * @param pkg - An optional package's npm name.
   * @returns Resolves when it is installed; rejects with a short, calm reason when not.
   */
  install(pkg: string): Promise<void> {
    if (installedDep(pkg)) return Promise.resolve();
    const running = this.runs.get(pkg);
    if (running) return running;
    this.states.set(pkg, { phase: "running", progress: 0 });
    const run = this.run(pkg)
      .then(() => void this.states.delete(pkg))
      .catch((err: Error) => {
        this.states.set(pkg, { phase: "failed", progress: 0, error: err.message });
        throw err;
      })
      .finally(() => void this.runs.delete(pkg));
    this.runs.set(pkg, run);
    return run;
  }

  private async run(pkg: string): Promise<void> {
    const folder = depFolder(pkg);
    const root = lockOf(pkg, this.lock);
    if (!folder || !root) throw new Error("This part cannot be installed here.");
    const { files, bytes } = planOf(pkg, this.host, this.lock);
    if (!files.length || files.some((f) => !f.integrity)) throw new Error("This part has no install list.");
    // Built next to the final folder and moved in at the end, so a stop halfway never leaves a half package that looks installed.
    const work = `${folder}.installing-${randomUUID().slice(0, 8)}`;
    const cache = join(work, ".download");
    await rm(work, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
    try {
      let done = 0;
      for (const f of files) {
        const tgz = join(cache, `${f.name.replace(/[^\w.-]/g, "_")}-${f.version}.tgz`);
        const job = this.downloads.enqueue({ url: tarballUrl(f), dest: tgz, size: f.bytes || undefined, label: `${root.pkg} · ${f.name}` });
        const timer = setInterval(() => {
          const got = this.downloads.get(job.id)?.received ?? 0;
          this.states.set(pkg, { phase: "running", progress: bytes ? Math.min(0.99, (done + got) / bytes) : 0 });
        }, 500);
        try {
          await waitForDownload(this.downloads, job.id);
        } finally {
          clearInterval(timer);
        }
        if (!(await matchesIntegrity(tgz, f.integrity))) {
          await rm(tgz, { force: true });
          throw new Error(`${f.name} did not match its checksum, so it was not installed. Try again.`);
        }
        const out = join(work, `.unpack-${randomUUID().slice(0, 8)}`);
        await extractArchive(tgz, out);
        const target = join(work, ...f.path.split("/"));
        await mkdir(join(target, ".."), { recursive: true });
        await rename(join(out, "package"), target);
        await rm(out, { recursive: true, force: true });
        await rm(tgz, { force: true });
        done += f.bytes;
      }
      await rm(cache, { recursive: true, force: true });
      await writeFile(join(work, DEP_MARKER), JSON.stringify({ pkg, version: root.version, at: new Date().toISOString() }));
      await rm(folder, { recursive: true, force: true });
      await mkdir(join(folder, ".."), { recursive: true });
      await rename(work, folder);
    } catch (err) {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Removes an installed package (Settings › Parts).
   *
   * @param pkg - An optional package's npm name.
   */
  async remove(pkg: string): Promise<void> {
    const folder = depFolder(pkg);
    if (folder && lockOf(pkg, this.lock)) await rm(folder, { recursive: true, force: true });
  }

  /** @param pkg - An optional package's npm name. @returns The installed version, when installed. */
  async installedVersion(pkg: string): Promise<string | undefined> {
    const folder = depFolder(pkg);
    if (!folder) return undefined;
    try {
      return (JSON.parse(await readFile(join(folder, DEP_MARKER), "utf8")) as { version?: string }).version;
    } catch {
      return undefined;
    }
  }
}
