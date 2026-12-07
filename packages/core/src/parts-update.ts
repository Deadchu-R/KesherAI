import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { dataLayout } from "./data-drive.js";
import { PART_NAMES, type InstalledParts, type ManifestPart, type PartName, type PartsManifest, vetManifest } from "./parts-manifest.js";
import { readPartsFloor, rememberPartsFloor } from "./parts-floor.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { readZip, type ZipLimits } from "./safe-zip.js";
import { compareVersions } from "./updates.js";

/**
 * "Update in parts", the client side (WORK_LIST r-20261126-04, the [L] updater). A release publishes `core-<v>.zip`
 * (the server), `ui-<v>.zip` (the interface) and a signed `manifest.json` / `manifest.sig` (parts-manifest.ts). This
 * file:
 *
 * 1. reads the latest release's manifest and signature (the `releases/latest/download` links, no API limit) and trusts
 *    it only when one of the public keys built into the desktop shell verifies it and it is not older than what runs
 *    or than the highest version ever accepted (parts-floor.ts);
 * 2. plans: only the parts whose sha256 differs from the running ones; a manifest whose `minShell` is newer than the
 *    installed shell, or a version whose parts failed before, goes to the full installer instead;
 * 3. downloads each changed zip (size capped while it streams, sha256 and size checked against the signed manifest),
 *    unpacks it with the safe ZIP reader into a staging folder, then renames it to `parts/<name>-<sha12>`;
 * 4. swaps atomically: one small pointer file, `parts/active.json`, is written beside and renamed over the old one. The
 *    shell reads it when it starts the server process (apps/desktop/src/parts-active.ts) and keeps the previous pointer
 *    inside it, so a new server that does not become healthy is rolled back on the next start;
 * 5. asks the shell to restart the server process only (the window and the shell stay).
 *
 * Any failure leaves the pointer as it was (the old version keeps running) and calls {@link PartsUpdaterDeps.onFallback},
 * which runs the normal full installer.
 *
 * Pointer format (shared with apps/desktop/src/parts-active.ts; change both together):
 * `{ format: 1, version, minShell, parts: { core: { dir, sha256 }, ui: { dir, sha256 } }, previous: <same without
 * previous/trial> | null, trial?: { tries, at } }`. `dir` is only a folder name inside `parts/` (`core-<12 hex>`), never
 * a path, so a changed pointer cannot point outside that folder.
 */

/** The limits for one part's zip: the server's dist is a few thousand small files. */
export const PART_ZIP_LIMITS: ZipLimits = { archive: 600 * 1024 * 1024, files: 30_000, file: 100 * 1024 * 1024, total: 900 * 1024 * 1024 };

/** One installed part in the pointer. */
export interface PointerPart {
  /** The folder's name inside `parts/`, e.g. `core-0123456789ab`. */
  dir: string;
  /** The sha256 of the zip it came from. */
  sha256: string;
}

/** A set of parts that run together. */
export interface PartsSet {
  format: 1;
  version: string;
  minShell: string;
  parts: Record<PartName, PointerPart>;
}

/** The pointer file: the set to run, the one before it (for rollback), and whether the new one is still on trial. */
export interface PartsPointer extends PartsSet {
  previous: PartsSet | null;
  /** Set while the new set has not been healthy once; the shell counts its starts and rolls back after a failed one. */
  trial?: { tries: number; at: string };
}

const VERSION = /^\d+\.\d+\.\d+$/;
const DIR = /^(core|ui)-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;

/** @returns The folder that holds the parts, the pointer and the last result, inside KesherAI's data folder. */
export const partsRoot = (dataDir: string): string => join(dataDir, "parts");
/** @returns The pointer file's path. */
export const pointerFile = (dataDir: string): string => join(partsRoot(dataDir), "active.json");
/** @returns The file that keeps the last update's result across the server restart. */
const lastFile = (dataDir: string): string => join(partsRoot(dataDir), "last.json");

/** @returns The folder name of a part unpacked from a zip with this sha256. */
export const partDir = (name: PartName, sha256: string): string => `${name}-${sha256.slice(0, 12)}`;

/** @returns The set when it is well formed (every part, plain folder names), otherwise undefined. */
export function cleanSet(x: unknown): PartsSet | undefined {
  const s = x as Partial<PartsSet> | null;
  if (!s || typeof s !== "object" || s.format !== 1) return undefined;
  if (typeof s.version !== "string" || !VERSION.test(s.version) || typeof s.minShell !== "string" || !VERSION.test(s.minShell)) return undefined;
  const parts = {} as Record<PartName, PointerPart>;
  for (const name of PART_NAMES) {
    const p = (s.parts as Record<string, Partial<PointerPart>> | undefined)?.[name];
    if (!p || typeof p.dir !== "string" || !DIR.test(p.dir) || !p.dir.startsWith(`${name}-`) || typeof p.sha256 !== "string" || !SHA.test(p.sha256)) return undefined;
    parts[name] = { dir: p.dir, sha256: p.sha256 };
  }
  return { format: 1, version: s.version, minShell: s.minShell, parts };
}

/**
 * Reads the pointer.
 *
 * @param dataDir - KesherAI's data folder.
 * @returns The pointer, or undefined when there is none or it is not well formed.
 */
export async function readPointer(dataDir: string): Promise<PartsPointer | undefined> {
  try {
    const raw = JSON.parse(await readFile(pointerFile(dataDir), "utf8")) as Partial<PartsPointer>;
    const set = cleanSet(raw);
    if (!set) return undefined;
    const previous = raw.previous ? (cleanSet(raw.previous) ?? null) : null;
    const trial = raw.trial && Number.isSafeInteger(raw.trial.tries) ? { tries: raw.trial.tries, at: String(raw.trial.at ?? "") } : undefined;
    return { ...set, previous, ...(trial ? { trial } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * Writes the pointer: a temporary file renamed over the old one, so a crash leaves the old pointer, never half a file.
 *
 * @param dataDir - KesherAI's data folder.
 * @param p - The pointer.
 */
export async function writePointer(dataDir: string, p: PartsPointer): Promise<void> {
  const file = pointerFile(dataDir);
  await mkdir(dirname(file), { recursive: true });
  const tmp = uniqueTmp(file);
  await writeFile(tmp, JSON.stringify(p, null, 1), { mode: 0o600 });
  await replaceFile(tmp, file);
}

/**
 * Deletes part folders, staging folders and old downloads that neither the pointer's set nor its previous set uses.
 *
 * @param dataDir - KesherAI's data folder.
 * @returns The names deleted.
 */
export async function pruneParts(dataDir: string): Promise<string[]> {
  const p = await readPointer(dataDir);
  const keep = new Set<string>();
  for (const set of [p, p?.previous]) if (set) for (const name of PART_NAMES) keep.add(set.parts[name].dir);
  const gone: string[] = [];
  for (const f of await readdir(partsRoot(dataDir)).catch(() => [] as string[])) {
    if (DIR.test(f) ? keep.has(f) : !f.startsWith("staging-") && f !== "downloads") continue;
    await rm(join(partsRoot(dataDir), f), { recursive: true, force: true }).catch(() => undefined);
    gone.push(f);
  }
  return gone;
}

/**
 * Unpacks a verified zip into `parts/<name>-<sha12>`: first into a staging folder, then one rename, so a folder with
 * that name is always complete. A folder already there (the same zip unpacked before) is kept.
 *
 * @param dataDir - KesherAI's data folder.
 * @param part - The manifest's part (its bytes were already checked).
 * @param zip - The zip's bytes.
 * @returns The folder's name.
 */
export async function unpackPart(dataDir: string, part: ManifestPart, zip: Uint8Array): Promise<string> {
  const root = partsRoot(dataDir);
  const name = partDir(part.name, part.sha256);
  const target = join(root, name);
  if (existsSync(join(target, ".complete"))) return name;
  const files = readZip(zip, PART_ZIP_LIMITS);
  if (files.size === 0) throw new Error(`${part.file} is empty`);
  const staging = resolve(root, `staging-${name}-${process.pid}-${Date.now()}`);
  try {
    for (const [rel, bytes] of files) {
      const out = resolve(staging, ...rel.split("/"));
      if (!out.startsWith(staging + sep)) throw new Error(`${part.file} has an unsafe path`);
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, bytes);
    }
    await writeFile(join(staging, ".complete"), part.sha256);
    await rm(target, { recursive: true, force: true });
    await replaceFile(staging, target);
  } catch (err) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  return name;
}

/** Where the zips are downloaded: the bulky-data drive's installers folder when there is one, else `parts/downloads`. */
export function partsDownloadDir(dataDir: string): string {
  const lay = dataLayout();
  return lay && !lay.onSystemDrive ? join(lay.installers, "kesher-parts") : join(partsRoot(dataDir), "downloads");
}

/** The step the updater is on (the Updates page, the phone and the chat card show it). */
export type PartsPhase = "idle" | "checking" | "ready" | "downloading" | "unpacking" | "swapping" | "restarting" | "done" | "failed";

/** What the check found. */
export interface PartsOffer {
  version: string;
  /** `parts`: only the changed parts; `installer`: the full installer is needed; `none`: up to date. */
  action: "parts" | "installer" | "none";
  /** The parts to download (with `parts`). */
  changed: Array<{ name: PartName; size: number }>;
  /** Their total size in bytes. */
  bytes: number;
  /** Why the full installer is needed (with `installer`), in English; the page shows its own Hebrew line by `why`. */
  why?: "shell" | "failed-before" | "no-restart";
}

/** The updater's state (GET /api/updates/parts). */
export interface PartsState {
  phase: PartsPhase;
  /** The running version and whether it came from parts. */
  running: { version: string; fromParts: boolean };
  offer?: PartsOffer;
  /** Bytes received / to receive while downloading. */
  received?: number;
  total?: number;
  /** The part being worked on. */
  part?: PartName;
  /** The last error, in English (the page adds its Hebrew line). */
  error?: string;
  /** The full installer was started (or will be) because the parts could not be used. */
  fallback?: boolean;
  /** The last finished update: what changed and when. */
  last?: { version: string; parts: PartName[]; bytes: number; at: string; ok: boolean };
  checkedAt?: string;
}

/** What the updater needs from outside (the server and the shell give it; the tests give fakes). */
export interface PartsUpdaterDeps {
  /** KesherAI's data folder. */
  dataDir: string;
  /** `owner/repo` on GitHub. */
  repo: string;
  /** The raw Ed25519 public keys built into the shell (apps/desktop/src/update-keys.ts). Any one may verify. */
  keys: readonly string[];
  /** The desktop shell's version. */
  shellVersion: string;
  /** The parts the shell started this server with (absent: the shell's own built-in code). */
  active?: { version: string; hashes: Partial<Record<PartName, string>> } | undefined;
  /** Restarts the server process only (the shell). Absent: the parts cannot be swapped here. */
  restartServer?: (() => Promise<void>) | undefined;
  /** Called when the parts cannot be used: run the normal installer. */
  onFallback?: ((reason: string) => void) | undefined;
  /** The release download base (tests give a local server). Default `https://github.com/<repo>/releases/latest/download`. */
  base?: string;
  /** fetch (tests give a fake). */
  fetch?: typeof fetch;
  /** Where zips are downloaded (default {@link partsDownloadDir}). */
  downloadDir?: string;
}

/** The download of one part: streamed to a file, its size capped, its sha256 computed on the way. */
async function downloadPart(f: typeof fetch, url: string, part: ManifestPart, file: string, onBytes: (n: number) => void): Promise<Uint8Array> {
  const res = await f(url, { headers: { "user-agent": "KesherAI" }, redirect: "follow", signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`${part.file}: the download answered ${res.status}`);
  await mkdir(dirname(file), { recursive: true });
  const hash = createHash("sha256");
  const out = createWriteStream(file);
  const done = new Promise<void>((ok, bad) => {
    out.on("finish", ok);
    out.on("error", bad);
  });
  let got = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      got += value.length;
      if (got > part.size) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${part.file} is bigger than the signed manifest says`);
      }
      hash.update(value);
      if (!out.write(value)) await new Promise<void>((ok) => out.once("drain", () => ok()));
      onBytes(value.length);
    }
  } finally {
    out.end();
    await done.catch(() => undefined);
  }
  if (got !== part.size || hash.digest("hex") !== part.sha256) throw new Error(`${part.file} does not match the signed manifest (size or sha256)`);
  return readFile(file);
}

/**
 * The parts updater. One per server; the routes (routes/parts-update.ts) and the chat card read {@link state}.
 */
export class PartsUpdater {
  private st: PartsState;
  private manifest: PartsManifest | undefined;
  private busy = false;

  /** @param deps - See {@link PartsUpdaterDeps}. */
  constructor(private readonly deps: PartsUpdaterDeps) {
    this.st = { phase: "idle", running: { version: this.runningVersion(), fromParts: !!this.activeLive() } };
  }

  /** The shell's parts when they are newer than the shell itself (a newer installer makes old parts unused). */
  private activeLive(): PartsUpdaterDeps["active"] {
    const a = this.deps.active;
    return a && compareVersions(a.version, this.deps.shellVersion) > 0 ? a : undefined;
  }

  private runningVersion(): string {
    return this.activeLive()?.version ?? this.deps.shellVersion;
  }

  /** @returns A copy of the state. */
  state(): PartsState {
    return structuredClone(this.st);
  }

  /** What runs now, for the plan. Unknown hashes (the shell's own code) make every part count as changed. */
  private installed(): InstalledParts {
    return { version: this.runningVersion(), shell: this.deps.shellVersion, hashes: this.activeLive()?.hashes ?? {} };
  }

  private get base(): string {
    return this.deps.base ?? `https://github.com/${this.deps.repo}/releases/latest/download`;
  }

  /**
   * Called once at start: reads the last update's result. When it asked for a version that is not the one running now,
   * the new server did not start and the shell rolled back: shown as a failure, and that version goes to the installer.
   */
  async load(): Promise<void> {
    const last = await readFile(lastFile(this.deps.dataDir), "utf8").then((t) => JSON.parse(t) as PartsState["last"] & { pending?: boolean }, () => undefined);
    if (!last || typeof last.version !== "string") return;
    if (last.pending) {
      const ok = last.version === this.runningVersion();
      const settled = { version: last.version, parts: last.parts, bytes: last.bytes, at: last.at, ok };
      await this.saveLast(settled);
      this.st = ok
        ? { ...this.st, phase: "done", last: settled }
        : { ...this.st, phase: "failed", last: settled, error: `version ${last.version} did not start; the previous version runs again`, fallback: true };
      if (ok) void pruneParts(this.deps.dataDir).catch(() => undefined);
      return;
    }
    this.st = { ...this.st, last: { version: last.version, parts: last.parts, bytes: last.bytes, at: last.at, ok: last.ok } };
  }

  private async saveLast(last: NonNullable<PartsState["last"]> & { pending?: boolean }): Promise<void> {
    const file = lastFile(this.deps.dataDir);
    await mkdir(dirname(file), { recursive: true });
    const tmp = uniqueTmp(file);
    await writeFile(tmp, JSON.stringify(last), { mode: 0o600 });
    await replaceFile(tmp, file);
  }

  /**
   * Reads and checks the latest release's manifest. Never throws: a problem is the state's `error`.
   *
   * @returns The state with the offer.
   */
  async check(): Promise<PartsState> {
    if (this.busy) return this.state();
    this.st = { ...this.st, phase: "checking" };
    delete this.st.error;
    try {
      const f = this.deps.fetch ?? fetch;
      const get = async (name: string) => {
        const res = await f(`${this.base}/${name}`, { headers: { "user-agent": "KesherAI" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`${name}: GitHub answered ${res.status}`);
        const text = await res.text();
        if (text.length > 256 * 1024) throw new Error(`${name} is too big`);
        return text;
      };
      const [json, sig] = await Promise.all([get("manifest.json"), get("manifest.sig")]);
      const floor = await readPartsFloor(this.deps.dataDir);
      const installed = this.installed();
      let verdict: ReturnType<typeof vetManifest> = { ok: false, reason: "unverified" };
      for (const key of this.deps.keys) {
        verdict = vetManifest(json, sig.trim(), key, installed, floor);
        if (verdict.ok || verdict.reason === "rollback") break;
      }
      if (!verdict.ok) {
        this.manifest = undefined;
        throw new Error(verdict.reason === "rollback" ? `the release manifest is older (${verdict.version}) than ${verdict.floor}` : "the release manifest's signature does not verify");
      }
      this.manifest = verdict.manifest;
      const { plan } = verdict;
      const changed = plan.changed.map((p) => ({ name: p.name, size: p.size }));
      const offer: PartsOffer = { version: verdict.manifest.version, action: plan.action, changed, bytes: changed.reduce((n, p) => n + p.size, 0) };
      if (plan.action === "installer") offer.why = "shell";
      else if (plan.action === "parts" && this.st.last && !this.st.last.ok && this.st.last.version === offer.version) Object.assign(offer, { action: "installer", why: "failed-before" });
      else if (plan.action === "parts" && !this.deps.restartServer) Object.assign(offer, { action: "installer", why: "no-restart" });
      this.st = { ...this.st, phase: offer.action === "parts" ? "ready" : "idle", offer, checkedAt: new Date().toISOString() };
    } catch (err) {
      this.st = { ...this.st, phase: "failed", error: (err as Error).message, checkedAt: new Date().toISOString() };
    }
    return this.state();
  }

  /**
   * Downloads, checks and swaps in the changed parts, then restarts the server process. Runs in the background; the
   * state shows the progress. A manifest that needs the full installer (or any failure) calls `onFallback`.
   *
   * @returns The state when the work started.
   */
  async apply(): Promise<PartsState> {
    if (this.busy) return this.state();
    if (!this.manifest || !this.st.offer) await this.check();
    const offer = this.st.offer;
    const manifest = this.manifest;
    if (!offer || !manifest || offer.action === "none") return this.state();
    if (offer.action === "installer") {
      this.fallback(`the full installer is needed (${offer.why ?? "shell"})`);
      return this.state();
    }
    this.busy = true;
    this.st = { ...this.st, phase: "downloading", received: 0, total: offer.bytes };
    delete this.st.error;
    delete this.st.fallback;
    void this.run(manifest, offer).finally(() => (this.busy = false));
    return this.state();
  }

  private fallback(reason: string): void {
    this.st = { ...this.st, phase: "failed", error: reason, fallback: true };
    try {
      this.deps.onFallback?.(reason);
    } catch {
      // The installer's own errors show on its own progress.
    }
  }

  /** The background work of {@link apply}. Any error leaves the running parts as they are. */
  private async run(manifest: PartsManifest, offer: PartsOffer): Promise<void> {
    const dataDir = this.deps.dataDir;
    const dl = this.deps.downloadDir ?? partsDownloadDir(dataDir);
    try {
      await pruneParts(dataDir);
      await rm(dl, { recursive: true, force: true }).catch(() => undefined);
      const current = await readPointer(dataDir);
      const live = this.activeLive() && current && current.version === this.runningVersion() ? current : undefined;
      const parts = {} as Record<PartName, PointerPart>;
      for (const p of manifest.parts) {
        if (live && live.parts[p.name].sha256 === p.sha256) {
          parts[p.name] = live.parts[p.name];
          continue;
        }
        this.st = { ...this.st, phase: "downloading", part: p.name };
        const bytes = await downloadPart(this.deps.fetch ?? fetch, `${this.base}/${p.file}`, p, join(dl, p.file), (n) => {
          this.st.received = (this.st.received ?? 0) + n;
        });
        this.st = { ...this.st, phase: "unpacking" };
        parts[p.name] = { dir: await unpackPart(dataDir, p, bytes), sha256: p.sha256 };
      }
      if (PART_NAMES.some((n) => !parts[n])) throw new Error("the release does not carry every part");
      this.st = { ...this.st, phase: "swapping" };
      delete this.st.part;
      const previous: PartsSet | null = live ? { format: 1, version: live.version, minShell: live.minShell, parts: live.parts } : null;
      await writePointer(dataDir, { format: 1, version: manifest.version, minShell: manifest.minShell, parts, previous, trial: { tries: 0, at: new Date().toISOString() } });
      await rememberPartsFloor(dataDir, manifest.version);
      await rm(dl, { recursive: true, force: true }).catch(() => undefined);
      const last = { version: manifest.version, parts: offer.changed.map((c) => c.name), bytes: offer.bytes, at: new Date().toISOString(), ok: true };
      await this.saveLast({ ...last, pending: true });
      this.st = { ...this.st, phase: "restarting", last };
      await this.deps.restartServer!();
    } catch (err) {
      await rm(dl, { recursive: true, force: true }).catch(() => undefined);
      await pruneParts(dataDir).catch(() => undefined);
      this.fallback((err as Error).message);
    }
  }
}
