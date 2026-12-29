/**
 * kesherd outlives the app (TR7; docs/KESHERD.md, "In the background"). Only with `kesherd.enabled` on **and**
 * `taskInbox.engine` set to `kesherd`; otherwise kesherd-launch.ts's child stays the only kesherd.
 *
 * The program is copied out of the install folder (so an update can replace the install), started detached, and given
 * a key through a file only this user can read. A later copy of the app finds it by its run record and sends the key
 * only after kesherd has proved it holds the same one ({@link kesherdProof}). The key is never in an argument, the
 * environment, a log or a URL.
 */
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { KESHERD_HOST, KESHERD_POLICY, findKesherd, freeLoopbackPort, newKesherdToken, type FileChecks, type KesherdLaunchTarget } from "./kesherd-launch.js";

/** The key file, the run record and the folder's name in the app's data folder (the same names as kesher-core::detach). */
export const KEY_FILE = "kesherd.key";
export const RECORD_FILE = "kesherd.run.json";
export const BACKGROUND_DIR = "kesherd-bg";

/**
 * The copy's file name. Not `kesherd.exe`: the installer ends that one during an update, and this one keeps running.
 *
 * @param platform - process.platform.
 */
export function backgroundFileName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "kesherd-bg.exe" : "kesherd-bg";
}

/**
 * Whether the task engine is set to kesherd (`taskInbox.engine`, TR11). Anything else, or no config, is no.
 *
 * @param config - The parsed config.json.
 */
export function engineInKesherd(config: unknown): boolean {
  return (config as { taskInbox?: { engine?: unknown } } | null | undefined)?.taskInbox?.engine === "kesherd";
}

/**
 * What kesherd answers to show it holds the key (kesher-core::detach::proof).
 *
 * @param key - The shared key.
 * @param port - The port that was asked: an answer cannot be passed on from another kesherd.
 * @param build - The program's build.
 * @param nonce - Fresh for every question.
 */
export function kesherdProof(key: string, port: number, build: string, nonce: string): string {
  return createHmac("sha256", key).update(`kesherd-proof:v1:${port}:${build}:${nonce}`).digest("hex");
}

/** Runs a system tool and returns its output. */
export type RunTool = (file: string, args: string[]) => Promise<string>;

const runTool: RunTool = (file, args) =>
  new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 15_000 }, (err, out) => (err ? reject(err) : resolve(String(out)))));

/**
 * Makes `dir` a folder that only this user can open, and fails when that cannot be done. On Windows: the access list is
 * reset, inheritance is cut and only the user's own SID gets access (files made in it inherit that).
 *
 * @param dir - The background folder.
 * @param platform - process.platform.
 * @param run - Runs whoami and icacls (a fake in tests).
 */
export async function ownerOnlyFolder(dir: string, platform: NodeJS.Platform = process.platform, run: RunTool = runTool): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const found = await lstat(dir);
  if (!found.isDirectory()) throw new Error("the background folder is a link or a file");
  if (platform === "win32") {
    const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const sid = /"(S-1-[0-9-]+)"/.exec(await run(join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]))?.[1];
    if (!sid) throw new Error("the user's id could not be read");
    const icacls = join(system, "icacls.exe");
    await run(icacls, [dir, "/reset"]);
    await run(icacls, [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`]);
    return;
  }
  if (process.getuid && found.uid !== process.getuid()) throw new Error("the background folder belongs to another user");
  await chmod(dir, 0o700);
}

/** The run record kesherd writes. */
export interface RunRecord {
  port: number;
  pid: number;
  rpc: string;
  version: string;
  build: string;
}

/**
 * The record's fields, or undefined for anything else.
 *
 * @param text - kesherd.run.json.
 */
export function parseRecord(text: string): RunRecord | undefined {
  try {
    const r = JSON.parse(text) as Partial<RunRecord>;
    const ok = Number.isInteger(r.port) && r.port! > 0 && r.port! < 65_536 && Number.isInteger(r.pid) && typeof r.rpc === "string" && typeof r.version === "string" && /^[0-9a-f]{1,64}$/i.test(r.build ?? "");
    return ok ? (r as RunRecord) : undefined;
  } catch {
    return undefined;
  }
}

/** What the manager needs from the outside world (real ones by default; fakes in tests). */
export interface BackgroundDeps {
  /** The app's data folder; the background folder is made in it. */
  dataDir: string;
  /** Where the bundled kesherd may be (kesherdCandidates). */
  candidates: readonly string[];
  platform?: NodeJS.Platform;
  files?: FileChecks;
  protect?: (dir: string) => Promise<void>;
  spawn?: (file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => void;
  freePort?: () => Promise<number>;
  fetch?: typeof fetch;
  alive?: (pid: number) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
  /** One line for the app's log (never the key). */
  log?: (line: string) => void;
}

/** A kesherd that proved it holds the key. */
interface Found {
  record: RunRecord;
  target: KesherdLaunchTarget;
  draining: boolean;
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Finds, starts, renews and stops the background kesherd. */
export class BackgroundKesherd {
  private readonly dir: string;
  private readonly platform: NodeJS.Platform;
  private pending: Promise<KesherdLaunchTarget | undefined> | undefined;
  private starts: number[] = [];
  private secured: Promise<void> | undefined;
  /** The user pressed stop: not started again until the app starts again or the setting went off. */
  private held = false;
  private build: Promise<{ file: string; build: string } | undefined> | undefined;
  /** Whether one answered at the last look (the tray shows its stop button then). */
  running = false;

  /**
   * @param deps - Paths and (in tests) fakes.
   */
  constructor(private readonly deps: BackgroundDeps) {
    this.dir = join(deps.dataDir, BACKGROUND_DIR);
    this.platform = deps.platform ?? process.platform;
  }

  /**
   * The background kesherd's address and key, starting it when there is none. One made from another program file is
   * asked to finish its runs and end (it is still returned until then); the next call starts the new one.
   */
  ensure(): Promise<KesherdLaunchTarget | undefined> {
    this.pending ??= this.look()
      .catch((err: unknown) => {
        this.deps.log?.(`[kesherd] background: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      })
      .finally(() => (this.pending = undefined));
    return this.pending;
  }

  /** Whether a background kesherd answers now. Starts nothing. */
  async isRunning(): Promise<boolean> {
    return !!(await this.find().catch(() => undefined));
  }

  /**
   * Stops one that runs, without starting any: `now` ends its programs and it (the user's button, or the setting went
   * off), `drain` lets its runs finish first (the engine is the app's again).
   *
   * @param mode - How.
   * @returns Whether there was one to tell.
   */
  async stop(mode: "now" | "drain"): Promise<boolean> {
    if (mode === "now") this.held = true;
    await this.pending;
    const found = await this.find().catch(() => undefined);
    if (!found || !(await this.tell(found, mode))) return false;
    if (mode === "now") {
      this.running = false;
      // A new key for the next one.
      await rm(join(this.dir, KEY_FILE), { force: true }).catch(() => undefined);
    }
    return true;
  }

  /** The setting went on again: a stop pressed earlier no longer holds. */
  release(): void {
    this.held = false;
  }

  private async look(): Promise<KesherdLaunchTarget | undefined> {
    const found = await this.find();
    if (found) {
      const bundled = await this.bundled();
      const same = !bundled || bundled.build === found.record.build;
      if (!same && !found.draining) await this.tell(found, "drain");
      return found.record.rpc === "v1" ? found.target : undefined;
    }
    return this.held ? undefined : this.start();
  }

  /** The folder is made this user's alone, once per app run (on Windows it takes three system tools). */
  private secure(): Promise<void> {
    this.secured ??= (this.deps.protect ?? ((d: string) => ownerOnlyFolder(d, this.platform)))(this.dir).catch((err: unknown) => {
      this.secured = undefined;
      throw err;
    });
    return this.secured;
  }

  private async read(name: string): Promise<string | undefined> {
    return readFile(join(this.dir, name), "utf8").catch(() => undefined);
  }

  /** The kesherd of the run record, if it proves it holds the key. */
  private async find(): Promise<Found | undefined> {
    const record = parseRecord((await this.read(RECORD_FILE)) ?? "");
    const found = record ? await this.prove(record) : undefined;
    this.running = !!found;
    return found;
  }

  private async prove(record: RunRecord): Promise<Found | undefined> {
    // Before a key is read back: the folder is this user's alone, or nothing in it is trusted.
    await this.secure();
    const key = (await this.read(KEY_FILE))?.trim();
    if (!key || key.length < 32) return undefined;
    const url = `http://${KESHERD_HOST}:${record.port}`;
    const nonce = randomBytes(24).toString("base64url");
    try {
      const r = await (this.deps.fetch ?? fetch)(`${url}/v1/detach/proof?nonce=${nonce}`, { signal: AbortSignal.timeout(1500), redirect: "error" });
      if (!r.ok) return undefined;
      const body = (await r.json()) as { proof?: unknown; draining?: unknown };
      const want = Buffer.from(kesherdProof(key, record.port, record.build, nonce));
      const got = Buffer.from(typeof body.proof === "string" ? body.proof : "");
      if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
      return { record, target: { url, token: key }, draining: body.draining === true };
    } catch {
      return undefined;
    }
  }

  private async tell(found: Found, mode: "now" | "drain"): Promise<boolean> {
    try {
      const r = await (this.deps.fetch ?? fetch)(`${found.target.url}/v1/detach/stop?mode=${mode}`, { method: "POST", headers: { authorization: `Bearer ${found.target.token}` }, signal: AbortSignal.timeout(1500), redirect: "error" });
      if (r.ok) this.deps.log?.(`[kesherd] background: asked to stop (${mode})`);
      return r.ok;
    } catch {
      return false;
    }
  }

  /** The bundled program and its build (the file's SHA-256), looked up once per app run. */
  private bundled(): Promise<{ file: string; build: string } | undefined> {
    this.build ??= (async () => {
      const file = findKesherd(this.deps.candidates, this.deps.files);
      return file ? { file, build: createHash("sha256").update(await readFile(file)).digest("hex") } : undefined;
    })().catch(() => undefined);
    return this.build;
  }

  /** The copy outside the install folder, made (again) when it is not the bundled program byte for byte. */
  private async copyOut(bundled: { file: string; build: string }): Promise<string> {
    const bin = join(this.dir, "bin");
    const folder = join(bin, bundled.build.slice(0, 16));
    const file = join(folder, backgroundFileName(this.platform));
    const hash = (path: string) => readFile(path).then((b) => createHash("sha256").update(b).digest("hex"), () => "");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if ((await hash(file)) !== bundled.build) {
      const temp = `${file}.${process.pid}.new`;
      await copyFile(bundled.file, temp);
      await chmod(temp, 0o700);
      await rename(temp, file);
      if ((await hash(file)) !== bundled.build) throw new Error("the copy does not match the program");
      // Libraries beside the program (Windows), if the build ships any.
      for (const name of await readdir(dirname(bundled.file))) {
        if (/\.dll$/i.test(name)) await copyFile(join(dirname(bundled.file), name), join(folder, name));
      }
    }
    // Copies of earlier builds; one that still runs cannot be removed on Windows and stays for next time.
    for (const name of await readdir(bin)) {
      if (/^[0-9a-f]{16}$/.test(name) && name !== bundled.build.slice(0, 16)) await rm(join(bin, name), { recursive: true, force: true }).catch(() => undefined);
    }
    return file;
  }

  private async start(): Promise<KesherdLaunchTarget | undefined> {
    const bundled = await this.bundled();
    if (!bundled) return undefined;
    const now = (this.deps.now ?? Date.now)();
    this.starts = this.starts.filter((t) => now - t <= KESHERD_POLICY.crashWindowMs);
    if (this.starts.length > KESHERD_POLICY.maxCrashes) return undefined;
    await this.secure();
    // A kesherd that is alive but did not answer keeps its key; otherwise the next one gets a new key.
    const record = parseRecord((await this.read(RECORD_FILE)) ?? "");
    const alive = !!record && (this.deps.alive ?? pidAlive)(record.pid);
    if (!alive || !(await this.read(KEY_FILE))) {
      await rm(join(this.dir, RECORD_FILE), { force: true });
      await rm(join(this.dir, KEY_FILE), { force: true });
      await writeFile(join(this.dir, KEY_FILE), newKesherdToken(), { mode: 0o600, flag: "wx", flush: true });
    }
    const file = await this.copyOut(bundled);
    const port = await (this.deps.freePort ?? freeLoopbackPort)();
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(this.deps.env ?? process.env)) if (!/^KESHERD_(TOKEN|PORT|URL|DATA_DIR)$/i.test(k)) env[k] = v;
    env.KESHERD_DATA_DIR = join(this.deps.dataDir, "kesherd");
    this.starts.push(now);
    // This kesherd exists only while the task inbox is set to it, so it is the one with the task engine seated.
    const args = ["--host", KESHERD_HOST, "--port", String(port), "--task-engine", "--detach-dir", this.dir, "--build", bundled.build];
    (this.deps.spawn ?? this.spawnDetached)(file, args, env, this.dir);
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      const found = await this.find();
      if (found) {
        this.deps.log?.(`[kesherd] background: running on ${KESHERD_HOST}:${found.record.port}`);
        return found.target;
      }
    }
    this.deps.log?.("[kesherd] background: it did not answer");
    return undefined;
  }

  private readonly spawnDetached = (file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): void => {
    const child = nodeSpawn(file, args, { env, cwd, detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", (err) => this.deps.log?.(`[kesherd] background could not start: ${err.message}`));
    child.unref();
  };
}
