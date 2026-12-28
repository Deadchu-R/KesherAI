/**
 * The server process: KesherAI's local server (`@kesher/core`) in its own Electron utility process, started and
 * watched by the window process (server-child.ts, server-supervisor.ts). Heavy work here (big files, git, regex, a
 * long garbage collection) never freezes the windows any more.
 *
 * No Electron import may be here (a utility process has no Electron main-process modules): everything that needs
 * Electron (dialogs, screen capture, notifications, safeStorage, the browser pane, the installer) is asked from the
 * window process over the message bridge (ipc-bridge.ts, server-protocol.ts).
 */
import { join } from "node:path";
import { homedir } from "node:os";
import type { CdpTransport, DisplayShot, KesherServer, KesherServerOptions } from "@kesher/core";
import { branding } from "@kesher/shared";
import { IpcBridge, type BridgePort } from "./ipc-bridge.js";
import { RequestLogGate } from "./host-guards.js";
import { revive, type HostInit, type HostStatus, type InstallRequest } from "./server-protocol.js";
import { hybridBox, sealedBlobs } from "./server-secrets.js";
import { startAutoUpdate, type AutoUpdateState } from "./auto-update.js";
import { workerHost } from "./worker.js";

/** How long a capture or a pane action may take in the window process. */
const SLOW_MS = 120_000;

/** Electron's channel to the window process, as a bridge port. */
function parentPort(): BridgePort {
  const port = process.parentPort;
  return {
    post: (m) => port.postMessage(m),
    onMessage: (fn) => {
      const on = (e: { data: unknown }) => fn(e.data);
      port.on("message", on);
      return () => port.off("message", on);
    },
  };
}

/**
 * A CDP connection to one pane tab, through the window process (the tab's debugger lives there).
 *
 * @param bridge - The bridge.
 * @param tab - The pane's tab id.
 * @param events - Where the window process's CDP events for this tab arrive.
 */
function remoteTransport(bridge: IpcBridge, tab: number, events: Set<(method: string, params: Record<string, unknown>) => void>): CdpTransport {
  return {
    send: async (method, params) => revive(await bridge.request("cdp-send", { tab, method, params }, { timeoutMs: SLOW_MS })),
    onEvent: (fn) => {
      events.add(fn);
      return () => events.delete(fn);
    },
  };
}

/**
 * Runs a capture while the window process keeps the tab painted: it says when painting is ready, the capture runs
 * here, then this process tells it the capture ended.
 */
function remotePainted(bridge: IpcBridge, tab: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let next = 1;
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const token = `${tab}:${next++}`;
    await bridge.request("cdp-paint", { tab, token }, { timeoutMs: 30_000 });
    try {
      return await fn();
    } finally {
      bridge.emit("cdp-paint-end", { token });
    }
  };
}

/** Starts the server and answers the window process. */
async function main(): Promise<void> {
  const bridge = new IpcBridge(parentPort());
  const log = (line: string) => bridge.emit("log", { line });
  bridge.handle("ping", () => "pong");
  // The core starts helper programs with this process's exe and ELECTRON_RUN_AS_NODE only when it sees Electron
  // (child-env.ts, heavy-jobs.ts, plugin-process.ts); without it, they would open a second app: in-process instead.
  if (!process.versions.electron) throw new Error("the server process does not see Electron (process.versions.electron)");
  // Alive: the supervisor now waits up to a minute for the server to load (server-supervisor.ts aliveTimeoutMs).
  bridge.emit("starting");
  const init =await bridge.request<HostInit>("init", undefined, { timeoutMs: 30_000 });
  // The core reads Electron's resources folder in a few places (disk scanner, Unity and Unreal helpers).
  if (init.resourcesPath && !(process as { resourcesPath?: string }).resourcesPath) (process as { resourcesPath?: string }).resourcesPath = init.resourcesPath;

  // Values the core reads synchronously: kept fresh by the window process's events.
  let idle = init.idleSec;
  let metrics: readonly unknown[] = init.metrics;
  let displays = init.displays as ReturnType<NonNullable<KesherServerOptions["displays"]>["list"]>;
  bridge.on<{ sec: number }>("idle", (p) => (idle = p.sec));
  bridge.on<{ list: unknown[] }>("metrics", (p) => (metrics = p.list));
  bridge.on<{ list: unknown[] }>("displays", (p) => (displays = p.list as typeof displays));

  // Keys at rest: new secrets with the server key, older ones opened by the window process once, here at start.
  let secrets: KesherServerOptions["secrets"];
  if (init.sealing) {
    const key = init.key ? Buffer.from(init.key, "base64") : undefined;
    const root = process.env.KESHER_DATA_DIR ?? join(homedir(), `.${branding.appId}`);
    const blobs = await sealedBlobs(root).catch(() => [] as string[]);
    const opened = new Map<string, string>();
    if (blobs.length) {
      const plain = await bridge.request<Array<string | null>>("unseal-legacy", { blobs }, { timeoutMs: 30_000 }).catch(() => [] as Array<string | null>);
      blobs.forEach((b, i) => {
        const p = plain[i];
        if (typeof p === "string") opened.set(b, p);
      });
    }
    secrets = hybridBox({
      ...(key ? { key } : {}),
      legacyUnseal: (t) => {
        const p = opened.get(t);
        if (p === undefined) throw new Error("Sealed by the system on another computer or account.");
        return p;
      },
    });
  }

  // The installer's end, told by the window process, for the install that asked.
  let nextInstall = 1;
  const installs = new Map<number, (code: number | null) => void>();
  bridge.on<{ token: number; code: number | null }>("installer-exited", (p) => {
    installs.get(p.token)?.(p.code);
    installs.delete(p.token);
  });
  const upd: AutoUpdateState = { auto: false, notes: [] };
  /** An update found by the automatic check is downloaded and kept for the next restart: no more checks. */
  let kept = false;

  let server: KesherServer | undefined;
  const host = init.worker ? workerHost({ ...init.worker, mainUrl: () => `http://127.0.0.1:${server?.services.config.port ?? branding.defaultPort}` }) : undefined;
  const { createKesherServer } = await import("@kesher/core");
  const s = await createKesherServer({
    webDir: init.webDir,
    lipsyncScript: init.lipsyncScript,
    pluginRoots: init.pluginRoots,
    ...(init.googleClient ? { googleClient: init.googleClient } : {}),
    ...(init.githubClientId ? { githubClientId: init.githubClientId } : {}),
    ...(init.virtualCamera
      ? {
          virtualCamera: {
            status: () => bridge.request("vcam", { op: "status" }, { timeoutMs: SLOW_MS }),
            install: () => bridge.request("vcam", { op: "install" }, { timeoutMs: 0 }),
            start: () => bridge.request("vcam", { op: "start" }, { timeoutMs: SLOW_MS }),
            stop: () => void bridge.request("vcam", { op: "stop" }).catch(() => undefined),
          },
        }
      : {}),
    renderPdf: async (html, title) => revive(await bridge.request<Uint8Array | undefined>("render-pdf", { html, title }, { timeoutMs: SLOW_MS })),
    notify: (n) => bridge.request<boolean>("notify", n).catch(() => false),
    focusApp: () => void bridge.request("focus-app").catch(() => undefined),
    appMetrics: () => metrics,
    // The app's own kesherd: its address and token stay in memory (the window process starts it; kesherd-launch.ts).
    kesherd: {
      target: async () => (await bridge.request<{ url: string; token: string } | null>("kesherd-target", undefined, { timeoutMs: 5_000 }).catch(() => null)) ?? undefined,
      stop: () => void bridge.request("kesherd-stop").catch(() => undefined),
      background: async () => (await bridge.request<boolean>("kesherd-background", undefined, { timeoutMs: 5_000 }).catch(() => false)) === true,
      stopBackground: async () => (await bridge.request<boolean>("kesherd-stop-background", undefined, { timeoutMs: 10_000 }).catch(() => false)) === true,
    },
    restartApp: () => {
      if (server) server.services.restarting = true;
      void bridge.request("restart-app").catch(() => undefined);
    },
    screen: {
      idleSec: () => idle,
      shot: async () => revive(await bridge.request<{ png: Buffer; jpeg: Buffer; tiny: Buffer }>("screen-shot", undefined, { timeoutMs: SLOW_MS })),
    },
    displays: {
      list: () => displays,
      capture: async (maxWidth, ids) => revive(await bridge.request<DisplayShot[]>("display-capture", { maxWidth, ids }, { timeoutMs: SLOW_MS })),
      viewing: () => bridge.emit("viewing"),
    },
    ...(secrets ? { secrets } : {}),
    ...(host ? { workerHost: host } : {}),
    ...(init.packaged && init.partsKeys?.length
      ? {
          // "Update in parts": the core downloads and swaps the parts, then this asks the window process to restart
          // only this server process (server-child.ts `restart-server`).
          partsUpdate: {
            keys: init.partsKeys,
            shellVersion: init.version,
            ...(init.parts ? { active: init.parts } : {}),
            restartServer: async () => {
              if (server) server.services.restarting = true;
              await bridge.request("restart-server");
            },
          },
        }
      : {}),
    ...(init.packaged
      ? {
          updates: {
            // With parts in use, the running version is theirs (the installer is offered only for a newer one).
            version: init.parts?.version ?? init.version,
            repo: init.repo,
            install: async (file: string) => {
              const token = nextInstall++;
              const req: InstallRequest = { file, auto: upd.auto, notes: upd.notes, token, ...(upd.latestSeen ? { latestSeen: upd.latestSeen } : {}) };
              const exited = new Promise<number | null>((resolve) => installs.set(token, resolve));
              const r = await bridge.request<{ waitExit: boolean }>("update-install", req, { timeoutMs: 60_000 });
              if (!r.waitExit) {
                installs.delete(token);
                if (req.auto) kept = true;
                return;
              }
              return { exited };
            },
          },
        }
      : {}),
  });

  // Each request in the log (a path at most every 30 s), to see what came just before the app was ended.
  const reqGate = new RequestLogGate();
  try {
    s.app.addHook("onRequest", (req, _reply, done) => {
      // The Stremio addon's address holds an app key: never written to the log.
      const path = (req.url.split("?")[0] ?? "").replace(/^\/stremio\/[^/]+/, "/stremio/…");
      if (reqGate.shouldLog(path)) {
        log(`request: ${req.method} ${path.slice(0, 120)} from ${req.ip === "127.0.0.1" || req.ip === "::1" ? "this computer" : "outside"}`);
      }
      done();
    });
  } catch {
    // the log is never in the way of starting
  }

  // The browser pane lives in the window process: its actions and its tabs' CDP come through the bridge.
  const cdpEvents = new Map<number, Set<(method: string, params: Record<string, unknown>) => void>>();
  const browser = s.services.browser;
  bridge.on<{ on: boolean }>("pane-attach", (p) => {
    browser.attachPane(p.on ? async (action, a) => revive(await bridge.request("pane", { action, a }, { timeoutMs: SLOW_MS })) : undefined);
  });
  bridge.on<{ tab: number }>("cdp-attached", ({ tab }) => {
    const set = new Set<(method: string, params: Record<string, unknown>) => void>();
    cdpEvents.set(tab, set);
    browser.attachCdpTab(tab, remoteTransport(bridge, tab, set), remotePainted(bridge, tab));
  });
  bridge.on<{ tab: number }>("cdp-detached", ({ tab }) => {
    cdpEvents.delete(tab);
    browser.detachCdpTab(tab);
  });
  bridge.on<{ tab: number; method: string; params: Record<string, unknown> }>("cdp-event", (e) => {
    for (const fn of cdpEvents.get(e.tab) ?? []) fn(e.method, revive(e.params));
  });
  browser.onDriving = () => bridge.emit("driving", { value: browser.driving() ?? null });

  // What the window process asks.
  bridge.on("restarting", () => {
    if (server) server.services.restarting = true;
  });
  bridge.handle<undefined, HostStatus>("status", () => {
    const sv = s.services;
    return {
      port: sv.config.port,
      notificationsDesktop: sv.config.notifications.desktop !== false,
      keepAwake: !!sv.config.remote?.enabled && !!sv.config.remote.keepAwake,
      serving: Date.now() - (sv.lastServed?.() ?? 0) < 60_000,
      working: sv.selfWork?.current?.status === "running",
    };
  });
  bridge.handle("roots", () => [join(s.services.paths.root, "outputs"), ...s.services.library.listConversations().flatMap((c) => (c.workspace ? [c.workspace] : []))]);
  bridge.handle<string, { url: string; token: string } | null>("device-peer", (id) => {
    const p = s.services.devices.peer(id);
    return p ? { url: p.url, token: p.token } : null;
  });
  let closing: Promise<void> | undefined;
  bridge.handle("shutdown", () => {
    closing ??= s.close().catch(() => undefined).finally(() => setTimeout(() => process.exit(0), 50));
    return closing.then(() => true);
  });

  try {
    const url = await s.listen();
    server = s;
    if (init.packaged && !init.noAutoUpdate) startAutoUpdate(() => server?.services.updater, upd, () => kept);
    // A self-work run that was working comes back (in a worker of this version), and an older worker moves on.
    host?.watch();
    bridge.emit("ready", { url });
  } catch (err) {
    await s.close().catch(() => undefined);
    const busy = (err as NodeJS.ErrnoException).code === "EADDRINUSE";
    bridge.emit("failed", { error: busy ? "address in use" : (err as Error).message, busy });
    setTimeout(() => process.exit(1), 100);
  }
}

// Never die silently: the window process logs the reason and restarts this process.
process.on("uncaughtException", (err) => {
  try {
    process.parentPort.postMessage({ k: "ev", t: "log", p: { line: `server process: uncaught ${err.stack ?? err.message}`.slice(0, 2000) } });
  } catch {
    // the channel is gone
  }
});

void main().catch((err: unknown) => {
  try {
    process.parentPort.postMessage({ k: "ev", t: "failed", p: { error: (err as Error).message } });
  } finally {
    setTimeout(() => process.exit(1), 100);
  }
});
