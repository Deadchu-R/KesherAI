/**
 * Pictures of Gemini's design pages with the browser the PC already has (2026-12-07: on a normal install Playwright is
 * not there, so every design waited forever on "Rendering…"). Nothing is downloaded: Windows always has Microsoft Edge,
 * and Chrome, Chromium, Brave or Edge is looked for on macOS and Linux (`KESHER_CHROME` names one by hand).
 *
 * The browser runs headless with its own empty profile and talks the Chrome DevTools Protocol over a pipe
 * (`--remote-debugging-pipe`: no port is opened). Every picture gets a fresh browser context with JavaScript off, every
 * request failed (the Fetch domain answers each one "blocked") and, as a second wall, a dead proxy and a resolver that
 * finds no host, so an untrusted page (already wrapped by `lockedPage`'s CSP) can only draw what is inside it. The
 * browser closes a few seconds after the last picture, so nothing stays in memory.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { Readable, Writable } from "node:stream";

/** Renders one locked-down page to a PNG at a width (same shape as design-proposals.ts `ShotFn`). */
export type PageShot = (html: string, width: number) => Promise<Buffer>;

/** Where to look and how (tests pass their own). */
export interface FindBrowserOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Whether a file exists (default `existsSync`). */
  exists?: (path: string) => boolean;
  home?: string;
}

/**
 * The places a Chromium-family browser is installed, most likely first: Edge first on Windows (it is always there),
 * Chrome first elsewhere. `KESHER_CHROME` comes before all of them.
 *
 * @param o - Platform, environment and home folder.
 * @returns Absolute paths to try, in order.
 */
export function browserCandidates(o: FindBrowserOptions = {}): string[] {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const out: string[] = [];
  if (env.KESHER_CHROME) out.push(env.KESHER_CHROME);
  if (platform === "win32") {
    const roots = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((x): x is string => !!x);
    const apps = ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe", "Chromium\\Application\\chrome.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"];
    for (const a of apps) for (const r of roots) out.push(`${r}\\${a}`);
  } else if (platform === "darwin") {
    const apps = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Chromium.app/Contents/MacOS/Chromium", "Brave Browser.app/Contents/MacOS/Brave Browser"];
    for (const a of apps) for (const r of ["/Applications", o.home ? `${o.home}/Applications` : ""].filter(Boolean)) out.push(`${r}/${a}`);
  } else {
    const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser"];
    // Unix rules whatever the host (the tests run this on Windows too): PATH splits on ":" and paths use "/".
    const dirs = (env.PATH ?? "").split(":").filter(Boolean);
    for (const n of names) for (const d of dirs) out.push(posix.join(d, n));
    out.push("/snap/bin/chromium");
  }
  return out;
}

/**
 * The first installed browser that can take the pictures.
 *
 * @param o - Where to look (tests).
 * @returns Its path, or undefined when the PC has none.
 */
export function findSystemBrowser(o: FindBrowserOptions = {}): string | undefined {
  const exists = o.exists ?? existsSync;
  return browserCandidates(o).find((p) => {
    try {
      return exists(p);
    } catch {
      return false;
    }
  });
}

/**
 * The browser's command line: headless, its own empty profile, no first-run screens, extensions, sync or updates, no
 * GPU (so it never takes frames from a game), and no way out to the network.
 *
 * @param profileDir - The temporary profile folder.
 * @param root - Whether this process runs as root (Linux needs `--no-sandbox` then).
 * @returns The arguments.
 */
export function browserArgs(profileDir: string, root = false): string[] {
  return [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profileDir}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-default-apps",
    "--disable-background-networking", "--disable-component-update", "--disable-domain-reliability", "--metrics-recording-only",
    "--disable-features=Translate,MediaRouter,OptimizationHints,EdgeCollections,msEdgeSidebarV2",
    "--disable-gpu", "--mute-audio", "--hide-scrollbars", "--force-color-profile=srgb",
    // A second wall behind the Fetch block: every request goes to a closed port, loopback included, and no name resolves.
    "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND",
    ...(root ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

/** The longest temp folder a Chromium browser starts in: its lock socket adds 45 characters and Unix allows 104-107. */
const MAX_BROWSER_TMP = 55;

/**
 * The browser's environment. With a long temp folder Chromium on macOS and Linux stops at once ("Socket path too long"),
 * so it gets `/tmp` then; the profile stays where it was.
 *
 * @param tmp - This process's temp folder.
 * @param platform - The operating system.
 * @returns The environment for the browser process.
 */
export function browserEnv(tmp = tmpdir(), platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  return platform !== "win32" && Buffer.byteLength(tmp) > MAX_BROWSER_TMP ? { ...process.env, TMPDIR: "/tmp" } : process.env;
}

/** The tallest picture (CSS pixels); a longer page is cut there. */
export const MAX_SHOT_HEIGHT = 16_000;
/** How long one protocol command may take. */
const COMMAND_MS = 20_000;
/** How long a browser may take to answer its first command (a cold start under load is slow). Override: `KESHER_BROWSER_START_MS`. */
const START_MS = 30_000;
/** The startup limit: the option, else `KESHER_BROWSER_START_MS`, else `START_MS`. */
function startLimit(opt?: number): number {
  const n = opt ?? Number(process.env.KESHER_BROWSER_START_MS);
  return Number.isFinite(n) && n > 0 ? n : START_MS;
}
/** Options of `systemBrowserShooter` (mostly for tests). */
export interface ShooterOptions {
  /** How long the browser may take to answer its first command. */
  startMs?: number;
  /** Starts the browser process (default: `child_process.spawn` with the pipe layout). */
  launch?: (exe: string, args: string[]) => ChildProcess;
}
/** How long the browser stays open after the last picture. */
const IDLE_CLOSE_MS = 8_000;
/** How long to wait for the page's load event before taking the picture anyway (nothing loads: every request fails). */
const LOAD_WAIT_MS = 3_000;

/** One running browser and its protocol pipe. */
class PipeBrowser {
  private next = 1;
  private buf = "";
  private waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  private listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();
  closed = false;

  constructor(private child: ChildProcess, private profile: string) {
    const out = child.stdio[4] as Readable;
    out.setEncoding("utf8");
    out.on("data", (chunk: string) => this.read(chunk));
    // A browser that dies with data on the way resets the pipe: without a listener that error ends the whole server.
    out.on("error", (e) => this.shut(e));
    child.once("exit", () => this.shut(new Error("browser closed")));
    child.once("error", (e) => this.shut(e));
    (child.stdio[3] as Writable).on("error", (e) => this.shut(e));
  }

  /** Splits the pipe's NUL-separated messages and answers commands or tells listeners about events. */
  private read(chunk: string): void {
    this.buf += chunk;
    let end: number;
    while ((end = this.buf.indexOf("\0")) >= 0) {
      const raw = this.buf.slice(0, end);
      this.buf = this.buf.slice(end + 1);
      let msg: { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      try {
        msg = JSON.parse(raw);
      } catch {
        continue;
      }
      if (typeof msg.id === "number") {
        const w = this.waiting.get(msg.id);
        if (!w) continue;
        this.waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.error) w.fail(new Error(msg.error.message ?? "protocol error"));
        else w.ok(msg.result ?? {});
      } else if (msg.method) {
        for (const l of this.listeners) l(msg.method, msg.params ?? {}, msg.sessionId);
      }
    }
  }

  /**
   * Sends one protocol command.
   *
   * @param method - The command.
   * @param params - Its parameters.
   * @param sessionId - The page session (flat mode), or none for the browser.
   * @param limitMs - How long to wait for the answer.
   * @returns Its result.
   */
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, limitMs = COMMAND_MS): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error("browser closed"));
    const id = this.next++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error(`${method} timed out`));
      }, limitMs);
      this.waiting.set(id, { ok, fail, timer });
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** Listens to every event; returns the function that stops it. */
  on(fn: (method: string, params: Record<string, unknown>, sessionId?: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private shut(e: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.fail(e);
    }
    this.waiting.clear();
    this.listeners.clear();
  }

  /**
   * Closes the browser (politely, then for sure) and deletes its profile folder.
   *
   * @param force - Kill it at once, without asking (a browser that never answered).
   */
  async close(force = false): Promise<void> {
    const exited = new Promise<void>((done) => (this.child.exitCode !== null || this.child.signalCode !== null ? done() : this.child.once("exit", () => done())));
    if (force) this.child.kill();
    else if (!this.closed) await this.send("Browser.close").catch(() => undefined);
    this.shut(new Error("browser closed"));
    const kill = setTimeout(() => this.child.kill(), 3_000);
    await exited;
    clearTimeout(kill);
    await rm(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

/**
 * Takes one full-page picture in a fresh context of `b`: JavaScript off, every request failed, dark scheme, Hebrew
 * locale, `width` wide, the height of the page (up to `MAX_SHOT_HEIGHT`).
 */
async function shootIn(b: PipeBrowser, html: string, width: number): Promise<Buffer> {
  const { browserContextId } = await b.send("Target.createBrowserContext", { disposeOnDetach: true });
  try {
    const { targetId } = await b.send("Target.createTarget", { url: "about:blank", browserContextId, width, height: 900 });
    const { sessionId } = (await b.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    const s = (method: string, params: Record<string, unknown> = {}) => b.send(method, params, sessionId);
    // Every request the page makes (images, fonts, frames, links) fails; the CSP should already stop them.
    const stop = b.on((method, params, sid) => {
      if (sid === sessionId && method === "Fetch.requestPaused") void s("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
    });
    try {
      await s("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      await s("Emulation.setScriptExecutionDisabled", { value: true });
      await s("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] });
      await s("Emulation.setLocaleOverride", { locale: "he-IL" }).catch(() => undefined);
      await s("Page.enable");
      const tree = (await s("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
      const loaded = new Promise<void>((done) => {
        const t = setTimeout(done, LOAD_WAIT_MS);
        const off = b.on((method, _p, sid) => {
          if (sid === sessionId && (method === "Page.loadEventFired" || method === "Page.frameStoppedLoading")) {
            clearTimeout(t);
            off();
            done();
          }
        });
      });
      await s("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html });
      await loaded;
      const m = (await s("Page.getLayoutMetrics")) as { cssContentSize?: { height: number }; contentSize?: { height: number } };
      const tall = Math.min(MAX_SHOT_HEIGHT, Math.max(1, Math.ceil((m.cssContentSize ?? m.contentSize)?.height ?? 900)));
      await s("Emulation.setDeviceMetricsOverride", { width, height: tall, deviceScaleFactor: 1, mobile: false });
      const { data } = (await s("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height: tall, scale: 1 }, captureBeyondViewport: true })) as { data: string };
      return Buffer.from(data, "base64");
    } finally {
      stop();
    }
  } finally {
    await b.send("Target.disposeBrowserContext", { browserContextId }).catch(() => undefined);
  }
}

/**
 * The renderer that uses the PC's own browser. One picture at a time; the browser starts on the first picture and
 * closes `IDLE_CLOSE_MS` after the last one (a failed picture closes it at once, so the next starts clean).
 *
 * @param find - Finds the browser (default `findSystemBrowser`; looked up again on each start, so a browser installed
 *   later is found without restarting KesherAI).
 * @returns The shot function; it throws "no-browser" when there is none.
 */
export function systemBrowserShooter(find: () => string | undefined = () => findSystemBrowser({ home: process.env.HOME }), opts: ShooterOptions = {}): PageShot {
  let running: PipeBrowser | undefined;
  let idle: NodeJS.Timeout | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const start = async (): Promise<PipeBrowser> => {
    if (running && !running.closed) return running;
    const exe = find();
    if (!exe) throw new Error("no-browser");
    const profile = await mkdtemp(join(tmpdir(), "kesher-shot-"));
    const args = browserArgs(profile, typeof process.getuid === "function" && process.getuid() === 0);
    let b: PipeBrowser;
    try {
      const child = opts.launch ? opts.launch(exe, args) : spawn(exe, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true, env: browserEnv() });
      b = new PipeBrowser(child, profile);
    } catch (e) {
      await rm(profile, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    running = b;
    try {
      // The first command proves the pipe works (an old browser without pipe support never answers).
      await b.send("Browser.getVersion", {}, undefined, startLimit(opts.startMs));
    } catch (e) {
      // Never leave a browser that did not start: kill it and delete its profile folder.
      if (running === b) running = undefined;
      await b.close(true).catch(() => undefined);
      throw e;
    }
    return b;
  };
  const closeSoon = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      const b = running;
      running = undefined;
      void b?.close();
    }, IDLE_CLOSE_MS);
    idle.unref?.();
  };
  return (html, width) => {
    const run = async () => {
      clearTimeout(idle);
      try {
        const b = await start();
        const png = await shootIn(b, html, width);
        closeSoon();
        return png;
      } catch (e) {
        const b = running;
        running = undefined;
        await b?.close().catch(() => undefined);
        throw e;
      }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => undefined);
    return p;
  };
}
