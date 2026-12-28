/**
 * The window process's side of the separate server process: starts server-host.ts as an Electron utility process
 * (through the supervisor), answers its requests with the Electron-only hooks main.ts gives, and offers main.ts a
 * {@link CoreLink} in place of the in-process server object.
 *
 * Electron itself comes in from main.ts (`utilityProcess.fork` as {@link ForkFn}), so the tests run this with fakes.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CdpTransport } from "@kesher/core";
import { IpcBridge, type BridgePort } from "./ipc-bridge.js";
import { ServerSupervisor, type ServerChild, type SupervisorOptions } from "./server-supervisor.js";
import type { HostInit, HostStatus, InstallRequest } from "./server-protocol.js";
import type { ActiveParts } from "./parts-active.js";

/** The pane's answer to one browser action (core browser-bridge.ts PaneHandler). */
export type PaneHandler = (action: string, args: Record<string, unknown>) => Promise<unknown>;

/** The browser bridge's part main.ts's browser pane uses (core browser-bridge.ts), in both modes. */
export interface PaneLink {
  onDriving: () => void;
  driving(): { device: string; tabId: number; since: number } | undefined;
  attachPane(handler: PaneHandler | undefined): void;
  attachCdpTab(tabId: number, transport: CdpTransport, painted?: <T>(fn: () => Promise<T>) => Promise<T>): void;
  detachCdpTab(tabId: number): void;
}

/** What main.ts needs from the running server, whichever process it runs in. */
export interface CoreLink {
  /** In its own process (true) or inside the window process. */
  readonly separate: boolean;
  /** The server's port. */
  port(): number;
  /** The last known state (refreshed by {@link CoreLink.refresh}). */
  status(): HostStatus;
  /** Reads the state again (the separate process); at once in-process. */
  refresh(): Promise<HostStatus>;
  /** The app restarts for an update or by request: keep the tunnel (core server.ts close). */
  setRestarting(): void;
  /** The folders KesherAI's chats write programs in (outputs, code sessions). */
  roots(): Promise<string[]>;
  /** One of "My devices", by id. */
  devicePeer(id: string): Promise<{ url: string; token: string } | undefined>;
  /** The browser bridge for the pane. */
  browser: PaneLink;
  /** Stops the server (the app quits). */
  close(): Promise<void>;
}

/** The Electron-only work main.ts does for the server process. */
export interface WindowHooks {
  init(): Promise<HostInit>;
  unsealLegacy(blobs: string[]): Array<string | null>;
  renderPdf(html: string, title: string): Promise<Uint8Array | undefined>;
  notify(n: { title: string; body: string; path?: string; kind?: string }): boolean;
  focusApp(): void;
  restartApp(): void;
  screenShot(): Promise<{ png: Buffer; jpeg: Buffer; tiny: Buffer }>;
  displayCapture(maxWidth: number, ids?: string[]): Promise<unknown[]>;
  displayList(): unknown[];
  viewing(): void;
  idleSec(): number;
  metrics(): unknown[];
  vcam(op: string): Promise<unknown>;
  /** An update's install; `exited` when the installer's end can be told. */
  install(req: InstallRequest): Promise<{ exited?: Promise<number | null> }>;
  log(line: string): void;
  /** The app's own kesherd (kesherd-launch.ts), started when asked: its address and token, or null. */
  kesherdTarget?(): Promise<{ url: string; token: string } | null>;
  /** Stops the app's kesherd (the setting went off). */
  kesherdStop?(): void;
  /** Whether a kesherd runs in the background (kesherd-background.ts). */
  kesherdBackground?(): Promise<boolean>;
  /** The user's "Stop background tasks". */
  kesherdStopBackground?(): Promise<boolean>;
}

/** The part of Electron's UtilityProcess used here. */
export interface ForkedProcess {
  readonly pid?: number | undefined;
  postMessage(message: unknown): void;
  on(event: "message", fn: (message: unknown) => void): unknown;
  off(event: "message", fn: (message: unknown) => void): unknown;
  once(event: "exit", fn: (code: number) => void): unknown;
  kill(): boolean;
}

/** Starts a process (Electron's `utilityProcess.fork`). */
export type ForkFn = (entry: string, args: string[], options: { serviceName: string; execArgv: string[]; stdio: "inherit"; env?: NodeJS.ProcessEnv }) => ForkedProcess;

/** A utility process's message channel as a bridge port. */
function childPort(p: ForkedProcess): BridgePort {
  return {
    post: (m) => p.postMessage(m),
    onMessage: (fn) => {
      const on = (m: unknown) => fn(m);
      p.on("message", on);
      return () => void p.off("message", on);
    },
  };
}

/**
 * The browser bridge seen from the window process, forwarding to whichever server process runs now. Its state (the
 * pane handler, the tabs' CDP) is sent again to a restarted process.
 */
export class RemotePane implements PaneLink {
  onDriving: () => void = () => undefined;
  private handler: PaneHandler | undefined;
  private value: { device: string; tabId: number; since: number } | undefined;
  private readonly tabs = new Map<number, { transport: CdpTransport; painted: <T>(fn: () => Promise<T>) => Promise<T>; stop: () => void }>();
  private bridge: IpcBridge | undefined;
  private readonly paintEnds = new Map<string, () => void>();

  /** A new server process: answer its pane requests, and tell it the pane and the tabs. */
  wire(bridge: IpcBridge): void {
    this.bridge = bridge;
    bridge.handle<{ action: string; a: Record<string, unknown> }>("pane", (p) => {
      if (!this.handler) throw new Error("The browser pane is not ready.");
      return this.handler(p.action, p.a ?? {});
    });
    bridge.handle<{ tab: number; method: string; params?: Record<string, unknown> }>("cdp-send", (p) => {
      const t = this.tabs.get(p.tab);
      if (!t) throw new Error("That tab is closed.");
      return t.transport.send(p.method, p.params);
    });
    bridge.handle<{ tab: number; token: string }, boolean>("cdp-paint", (p) => {
      const t = this.tabs.get(p.tab);
      if (!t) throw new Error("That tab is closed.");
      return new Promise<boolean>((answer, fail) => {
        t.painted(
          () =>
            new Promise<void>((end) => {
              // Painted now: the server process captures, then says it is done (or 35 s pass).
              const timer = setTimeout(() => this.finish(p.token), 35_000);
              this.paintEnds.set(p.token, () => {
                clearTimeout(timer);
                end();
              });
              answer(true);
            }),
        ).catch(fail);
      });
    });
    bridge.on<{ token: string }>("cdp-paint-end", (p) => this.finish(p.token));
    bridge.on<{ value: { device: string; tabId: number; since: number } | null }>("driving", (p) => {
      this.value = p.value ?? undefined;
      this.onDriving();
    });
    if (this.handler) bridge.emit("pane-attach", { on: true });
    for (const tab of this.tabs.keys()) bridge.emit("cdp-attached", { tab });
  }

  private finish(token: string): void {
    const end = this.paintEnds.get(token);
    this.paintEnds.delete(token);
    end?.();
  }

  driving(): { device: string; tabId: number; since: number } | undefined {
    return this.value;
  }

  attachPane(handler: PaneHandler | undefined): void {
    this.handler = handler;
    this.bridge?.emit("pane-attach", { on: !!handler });
  }

  attachCdpTab(tabId: number, transport: CdpTransport, painted?: <T>(fn: () => Promise<T>) => Promise<T>): void {
    this.tabs.get(tabId)?.stop();
    const stop = transport.onEvent((method, params) => this.bridge?.emit("cdp-event", { tab: tabId, method, params }));
    this.tabs.set(tabId, { transport, painted: painted ?? ((fn) => fn()), stop });
    this.bridge?.emit("cdp-attached", { tab: tabId });
  }

  detachCdpTab(tabId: number): void {
    this.tabs.get(tabId)?.stop();
    this.tabs.delete(tabId);
    this.bridge?.emit("cdp-detached", { tab: tabId });
  }
}

/**
 * Wires one server process's bridge to the window's hooks.
 *
 * @param bridge - The new process's bridge.
 * @param hooks - main.ts's Electron work.
 */
export function answer(bridge: IpcBridge, hooks: WindowHooks): void {
  bridge.handle("init", () => hooks.init());
  bridge.handle<{ blobs: string[] }>("unseal-legacy", (p) => hooks.unsealLegacy(Array.isArray(p?.blobs) ? p.blobs.filter((b) => typeof b === "string") : []));
  bridge.handle<{ html: string; title: string }>("render-pdf", (p) => hooks.renderPdf(String(p.html), String(p.title ?? "")));
  bridge.handle<{ title: string; body: string; path?: string; kind?: string }>("notify", (n) => hooks.notify(n));
  bridge.handle("focus-app", () => hooks.focusApp());
  bridge.handle("restart-app", () => hooks.restartApp());
  bridge.handle("screen-shot", () => hooks.screenShot());
  bridge.handle<{ maxWidth: number; ids?: string[] }>("display-capture", (p) => hooks.displayCapture(Number(p.maxWidth) || 1280, Array.isArray(p.ids) ? p.ids : undefined));
  bridge.handle<{ op: string }>("vcam", (p) => hooks.vcam(String(p.op)));
  bridge.handle<InstallRequest>("update-install", async (req) => {
    const r = await hooks.install(req);
    if (r.exited) void r.exited.then((code) => bridge.emit("installer-exited", { token: req.token, code }));
    return { waitExit: !!r.exited };
  });
  bridge.handle("kesherd-target", () => hooks.kesherdTarget?.() ?? null);
  bridge.handle("kesherd-stop", () => hooks.kesherdStop?.());
  bridge.handle("kesherd-background", () => hooks.kesherdBackground?.() ?? false);
  bridge.handle("kesherd-stop-background", () => hooks.kesherdStopBackground?.() ?? false);
  bridge.on("viewing", () => hooks.viewing());
  bridge.on<{ line: string }>("log", (p) => hooks.log(String(p?.line ?? "").slice(0, 2000)));
}

/**
 * Starts the server in its own process.
 *
 * @param o.fork - Electron's `utilityProcess.fork`.
 * @param o.hooks - main.ts's Electron work.
 * @param o.entry - The server process's script (default: server-host.js next to this file).
 * @param o.health - Whether the server answers (default: GET /api/health).
 * @param o.heapMb - The server process's heap limit.
 * @param o.down - Called when the process is gone or stuck (a restart follows).
 * @param o.gaveUp - Called once when the process crashed again and again (no more restarts; main.ts then runs the
 *   server in-process for the rest of this run).
 * @param o.ready - Called on every (re)start with the server's address.
 * @param o.timings - Supervisor timings (tests and diagnostics).
 * @param o.parts - "Update in parts": the parts each new process starts with (parts-active.ts startParts), or none.
 * @returns The link, or the reason the process did not become healthy (main.ts then runs the server in-process).
 */
export async function startSeparateServer(o: { fork: ForkFn; entry?: string; health?: (url: string) => Promise<boolean>; hooks: WindowHooks; heapMb: number; down?: (reason: string) => void; gaveUp?: (reason: string) => void; ready?: (url: string) => void; timings?: Partial<SupervisorOptions>; parts?: () => ActiveParts | undefined }): Promise<{ link: CoreLink; url: string } | { error: string }> {
  const pane = new RemotePane();
  let timers: ReturnType<typeof setInterval>[] = [];
  const stopTimers = () => {
    timers.forEach((t) => clearInterval(t));
    timers = [];
  };
  let last: HostStatus = { port: 0, notificationsDesktop: true, keepAwake: false, serving: false, working: false };
  const entry = o.entry ?? join(import.meta.dirname, "server-host.js");
  const spawn = (): ServerChild => {
    const parts = o.parts?.();
    // Newer server code from the data folder: its imports are resolved by parts-hooks.ts (the flag reaches the
    // process's worker threads and Node children too); the interface comes from the parts as well.
    const execArgv = [`--max-old-space-size=${o.heapMb}`, ...(parts ? ["--import", pathToFileURL(join(import.meta.dirname, "parts-register.js")).href] : [])];
    const p = o.fork(entry, [], { serviceName: "KesherAI server", execArgv, stdio: "inherit", ...(parts ? { env: { ...process.env, KESHER_PARTS_CORE: parts.coreRoot } } : {}) });
    const bridge = new IpcBridge(childPort(p));
    answer(bridge, parts ? { ...o.hooks, init: async () => ({ ...(await o.hooks.init()), webDir: parts.uiDir, parts: { version: parts.version, hashes: parts.hashes } }) } : o.hooks);
    // After an update in parts: only the server process restarts (the windows stay and reconnect).
    bridge.handle("restart-server", () => {
      setTimeout(() => void sup.recycle("update in parts"), 100);
      return true;
    });
    pane.wire(bridge);
    return {
      get pid() {
        return p.pid;
      },
      bridge,
      onExit: (fn) => void p.once("exit", (code) => fn(code)),
      kill: () => void p.kill(),
    };
  };
  const sup = new ServerSupervisor(
    {
      spawn,
      health: o.health ?? (async (url) => (await fetch(`${url.replace(/\/$/, "")}/api/health`, { signal: AbortSignal.timeout(2000) }).catch(() => undefined))?.ok === true),
      log: (line) => o.hooks.log(line),
    },
    {
      ready: (url) => {
        last = { ...last, port: Number(new URL(url).port) || last.port };
        o.ready?.(url);
      },
      down: (reason) => o.down?.(reason),
      gaveUp: (reason) => {
        stopTimers();
        o.gaveUp?.(reason);
      },
    },
    o.timings,
  );
  const r = await sup.start();
  if (!r.ok) return { error: r.reason };
  last.port = Number(new URL(r.url).port);
  // The values the core reads synchronously, kept fresh in the server process.
  timers = [
    setInterval(() => {
      const b = sup.child?.bridge;
      if (!b) return;
      b.emit("idle", { sec: o.hooks.idleSec() });
      b.emit("displays", { list: o.hooks.displayList() });
    }, 5_000),
    setInterval(() => sup.child?.bridge.emit("metrics", { list: o.hooks.metrics() }), 15_000),
  ];
  const ask = <T>(type: string, payload?: unknown, ms = 5_000): Promise<T> => {
    const b = sup.child?.bridge;
    return b ? b.request<T>(type, payload, { timeoutMs: ms }) : Promise.reject(new Error("The server is restarting."));
  };
  const link: CoreLink = {
    separate: true,
    port: () => last.port,
    status: () => last,
    refresh: async () => {
      last = await ask<HostStatus>("status").catch(() => last);
      return last;
    },
    setRestarting: () => sup.child?.bridge.emit("restarting"),
    roots: () => ask<string[]>("roots"),
    devicePeer: async (id) => (await ask<{ url: string; token: string } | null>("device-peer", id)) ?? undefined,
    browser: pane,
    close: async () => {
      stopTimers();
      await sup.stop();
    },
  };
  return { link, url: r.url };
}
