/**
 * Electron starts kesherd (docs/KESHERD.md): only when the setting `kesherd.enabled` is on and a kesherd program is
 * where the app looks for it (the packaged resources folder, or `apps/kesherd/target/release` in a developer copy).
 * The app picks a free loopback port and a fresh random token for every start; the token lives only in memory (the
 * child's environment and the core's probe), never in a log, a file, the web interface, the phone or the hub.
 * Restarts after a crash follow the Rust launcher's policy (kesher-core::launcher): a doubling pause from 1 s up to
 * 60 s, back to 1 s after a run of 60 s or more, and no more restarts after more than 5 crashes in 10 minutes or a
 * clean exit. No Electron import: main.ts passes the app's paths and stops it on quit.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

/** The loopback host kesherd is told to bind (never anything else). */
export const KESHERD_HOST = "127.0.0.1";

/** The restart policy, mirrored from kesher-core::launcher's `Policy::default()`. */
export interface RestartPolicy {
  initialMs: number;
  maxMs: number;
  healthyAfterMs: number;
  crashWindowMs: number;
  maxCrashes: number;
}

/** The Rust launcher's defaults. */
export const KESHERD_POLICY: RestartPolicy = { initialMs: 1_000, maxMs: 60_000, healthyAfterMs: 60_000, crashWindowMs: 600_000, maxCrashes: 5 };

/** What to do after kesherd exited. */
export type RestartDecision = { restart: true; afterMs: number } | { restart: false; reason: "finished" | "crash-loop" };

/** The restart decisions (the same rules as the Rust `Supervisor`), with times from the caller's clock. */
export class RestartBackoff {
  private backoff: number;
  private crashes: number[] = [];
  /** Restarts decided so far. */
  restarts = 0;

  /**
   * @param policy - The pauses and the crash-loop limit (default: the Rust launcher's).
   */
  constructor(private readonly policy: RestartPolicy = KESHERD_POLICY) {
    this.backoff = policy.initialMs;
  }

  /**
   * kesherd ran from `started` to `ended` (ms) and exited cleanly or not (a failed start is a crash with no run time).
   *
   * @param started - When it started.
   * @param ended - When it exited.
   * @param success - Exit code 0.
   * @returns Whether to start it again, and after how long.
   */
  onExit(started: number, ended: number, success: boolean): RestartDecision {
    if (success) return { restart: false, reason: "finished" };
    if (ended - started >= this.policy.healthyAfterMs) this.backoff = this.policy.initialMs;
    this.crashes.push(ended);
    this.crashes = this.crashes.filter((t) => ended - t <= this.policy.crashWindowMs);
    if (this.crashes.length > this.policy.maxCrashes) return { restart: false, reason: "crash-loop" };
    const afterMs = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.policy.maxMs);
    this.restarts += 1;
    return { restart: true, afterMs };
  }
}

/**
 * The program's file name on this system.
 *
 * @param platform - process.platform.
 */
export function kesherdFileName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "kesherd.exe" : "kesherd";
}

/**
 * Where the app looks for kesherd, in order.
 *
 * @param o.packaged - An installed copy (app.isPackaged).
 * @param o.resourcesPath - Electron's resources folder (installed copy).
 * @param o.root - The repository's root (developer copy).
 * @param o.platform - process.platform.
 */
export function kesherdCandidates(o: { packaged: boolean; resourcesPath?: string; root: string; platform: NodeJS.Platform }): string[] {
  const name = kesherdFileName(o.platform);
  if (o.packaged) return o.resourcesPath ? [join(o.resourcesPath, "kesherd", name), join(o.resourcesPath, name)] : [];
  return [join(o.root, "apps", "kesherd", "target", "release", name)];
}

/** The file checks findKesherd needs (node:fs by default; fakes in tests). */
export interface FileChecks {
  isFile(path: string): boolean;
  realpath(path: string): string;
}

const realFiles: FileChecks = {
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  realpath: (p) => realpathSync.native(p),
};

/**
 * The first candidate that is a file, with links and short names resolved (realpath); undefined when none is.
 *
 * @param candidates - From kesherdCandidates.
 * @param fs - The file checks.
 */
export function findKesherd(candidates: readonly string[], fs: FileChecks = realFiles): string | undefined {
  for (const c of candidates) {
    if (!fs.isFile(c)) continue;
    try {
      return fs.realpath(c);
    } catch {
      // Gone between the two checks: try the next one.
    }
  }
  return undefined;
}

/**
 * A fresh random token (32 bytes, base64url: 43 characters, above kesherd's 16-character minimum).
 *
 * @param bytes - The random source (crypto.randomBytes).
 */
export function newKesherdToken(bytes: (n: number) => Buffer = randomBytes): string {
  return bytes(32).toString("base64url");
}

/**
 * kesherd's command line: loopback host and the chosen port.
 *
 * @param port - The free port.
 */
export function kesherdArgs(port: number): string[] {
  return ["--host", KESHERD_HOST, "--port", String(port)];
}

/**
 * The child's environment: this process's, without any KESHERD_* address, token or data folder it had, plus the fresh
 * token and the app's data folder for kesherd. (In the environment and not an argument: a kesherd from before the saved
 * state ignores it, where an unknown argument would stop it.)
 *
 * @param base - process.env.
 * @param token - The token for this start.
 * @param dataDir - Where kesherd keeps its state (a full path); without it kesherd saves nothing.
 */
export function kesherdEnv(base: NodeJS.ProcessEnv, token: string, dataDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!/^KESHERD_(TOKEN|PORT|URL|DATA_DIR)$/i.test(k)) env[k] = v;
  env.KESHERD_TOKEN = token;
  if (dataDir) env.KESHERD_DATA_DIR = dataDir;
  return env;
}

/**
 * A free TCP port on the loopback address (the system picks one).
 */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, KESHERD_HOST, () => {
      const a = srv.address();
      const port = typeof a === "object" && a ? a.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

/** The part of a child process the launcher uses. */
export interface KesherdChild {
  once(event: "exit", fn: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", fn: (err: Error) => void): unknown;
  kill(): boolean;
}

/** Where the app's kesherd is and its token (in memory only). */
export interface KesherdLaunchTarget {
  url: string;
  token: string;
}

/** The launcher's state. */
export type KesherdLaunchState = "idle" | "no-binary" | "running" | "backing-off" | "stopped" | "crash-loop" | "finished";

/** What the launcher needs from the outside world (real ones by default; fakes in tests). */
export interface KesherdLaunchDeps {
  /** Where to look (kesherdCandidates). */
  candidates: readonly string[];
  /** kesherd's own data folder (a full path). */
  dataDir?: string;
  files?: FileChecks;
  spawn?: (file: string, args: string[], env: NodeJS.ProcessEnv) => KesherdChild;
  freePort?: () => Promise<number>;
  token?: () => string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { unref?(): unknown };
  clearTimer?: (t: unknown) => void;
  policy?: RestartPolicy;
  /** One line for the app's log (never the token). */
  log?: (line: string) => void;
  /** The environment the child starts from (process.env). */
  env?: NodeJS.ProcessEnv;
}

const realSpawn = (file: string, args: string[], env: NodeJS.ProcessEnv): KesherdChild => nodeSpawn(file, args, { env, stdio: "ignore", windowsHide: true });

/** Starts kesherd, restarts it after a crash, and stops it. */
export class KesherdLauncher {
  private child: KesherdChild | undefined;
  private current: KesherdLaunchTarget | undefined;
  private timer: unknown;
  private backoff: RestartBackoff;
  private starting: Promise<void> | undefined;
  /** Bumped by stop(), so a start still waiting for its port does not spawn afterwards. */
  private gen = 0;
  /** The launcher's state. */
  state: KesherdLaunchState = "idle";

  /**
   * @param deps - Paths and (in tests) fakes.
   */
  constructor(private readonly deps: KesherdLaunchDeps) {
    this.backoff = new RestartBackoff(deps.policy);
  }

  /** Restarts so far. */
  get restarts(): number {
    return this.backoff.restarts;
  }

  /** The running kesherd's address and token; undefined while it is not running. */
  target(): KesherdLaunchTarget | undefined {
    return this.state === "running" ? this.current : undefined;
  }

  /**
   * Starts kesherd from idle, stopped or a missing program (looked for again); does nothing while it runs or waits to
   * restart, and nothing after a crash loop or a clean exit until stop() (the setting went off and on again).
   */
  start(): Promise<void> {
    if (this.state !== "idle" && this.state !== "stopped" && this.state !== "no-binary") return this.starting ?? Promise.resolve();
    this.backoff = new RestartBackoff(this.deps.policy);
    return this.launch();
  }

  /** Stops kesherd (the app quits or the setting went off); no restart follows. */
  stop(): void {
    this.gen += 1;
    if (this.timer !== undefined) (this.deps.clearTimer ?? clearTimeout)(this.timer as NodeJS.Timeout);
    this.timer = undefined;
    const c = this.child;
    this.child = undefined;
    this.current = undefined;
    if (this.state !== "no-binary") this.state = "stopped";
    if (c) {
      try {
        c.kill();
      } catch {
        // Already gone.
      }
    }
  }

  private launch(): Promise<void> {
    const file = findKesherd(this.deps.candidates, this.deps.files);
    if (!file) {
      this.state = "no-binary";
      return Promise.resolve();
    }
    this.state = "backing-off";
    const gen = this.gen;
    const run = (async () => {
      const now = this.deps.now ?? Date.now;
      const started = now();
      let port: number;
      try {
        port = await (this.deps.freePort ?? freeLoopbackPort)();
      } catch {
        if (gen === this.gen) this.exited(started, false);
        return;
      }
      if (gen !== this.gen) return; // stopped meanwhile
      const token = (this.deps.token ?? newKesherdToken)();
      let child: KesherdChild;
      try {
        child = (this.deps.spawn ?? realSpawn)(file, kesherdArgs(port), kesherdEnv(this.deps.env ?? process.env, token, this.deps.dataDir));
      } catch {
        this.exited(started, false);
        return;
      }
      this.child = child;
      this.current = { url: `http://${KESHERD_HOST}:${port}`, token };
      this.state = "running";
      this.deps.log?.(`[kesherd] started on ${KESHERD_HOST}:${port}`);
      let ended = false;
      const end = (ok: boolean) => {
        if (ended || this.child !== child) return;
        ended = true;
        this.child = undefined;
        this.current = undefined;
        this.exited(started, ok);
      };
      child.once("exit", (code) => end(code === 0));
      child.once("error", () => end(false));
    })();
    this.starting = run.finally(() => (this.starting = undefined));
    return this.starting;
  }

  private exited(started: number, ok: boolean): void {
    const d = this.backoff.onExit(started, (this.deps.now ?? Date.now)(), ok);
    if (!d.restart) {
      this.state = d.reason;
      this.deps.log?.(`[kesherd] ${d.reason === "finished" ? "exited" : "crashed again and again; not restarted"}`);
      return;
    }
    this.state = "backing-off";
    const gen = this.gen;
    this.deps.log?.(`[kesherd] exited; restarting in ${Math.round(d.afterMs / 1000)} s`);
    const t = (this.deps.setTimer ?? setTimeout)(() => {
      this.timer = undefined;
      if (this.state === "backing-off" && gen === this.gen) void this.launch();
    }, d.afterMs);
    t.unref?.();
    this.timer = t;
  }
}
