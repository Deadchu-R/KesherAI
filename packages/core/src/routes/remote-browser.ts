import type { FastifyInstance, FastifyRequest } from "fastify";
import "@fastify/websocket";
import { isLocalRequest, pairedDeviceIdOf, pairedDeviceOf } from "../request-origin.js";
import type { BrowserBridge } from "../browser-bridge.js";
import { GAME_FPS, MAX_FPS, RemoteBrowserSession, parseInput, safeLogText, type FrameStats, type RemoteBrowserHost, type RemoteBrowserInput } from "../remote-browser.js";

/** How often the main log gets a summary of a live session's frames. */
export const STATS_MS = 30_000;

/** How often the PC pings the phone's WebSocket (keeps tunnels and phone networks from dropping a quiet link). */
export const PING_MS = 20_000;

/**
 * One line for the main log (source kesher-main) about the remote browser. Only counts, sizes, tab numbers and
 * cleaned error texts: never an address with its path or query, the page's text or what the user typed.
 *
 * @param line - The line (without the tag).
 */
export function rbLog(line: string): void {
  console.log(`[remote-browser] ${line}`);
}

/**
 * The 30 s summary of a session's frames, for the main log.
 *
 * @param s - The counters (RemoteBrowserSession.takeStats).
 * @param ms - The time they cover.
 * @param sendErrors - Frames or messages the connection refused meanwhile.
 * @returns The line.
 */
export function statsLine(s: FrameStats, ms: number, sendErrors = 0): string {
  const kb = (n: number) => Math.round(n / 1024);
  const fps = s.frames / Math.max(1, ms / 1000);
  return `${s.frames} frames (${fps.toFixed(1)}/s, avg ${s.frames ? kb(s.bytes / s.frames) : 0} KB, max ${kb(s.maxBytes)} KB), width ${s.width}, status ${s.status || "none"}, empty ${s.empty}, capture errors ${s.captureErrors}, shrunk ${s.shrunk}, send errors ${sendErrors}`;
}

/**
 * Who may drive the pane from afar: the owner's paired phone (its own device key; guest and connector keys never get
 * here, auth.ts stops them first) or the computer itself. The shared token alone (no paired device) is refused.
 *
 * @param req - The request.
 * @returns The device's name, or undefined when the caller may not.
 */
export function remoteBrowserOwner(req: Pick<FastifyRequest, "ip" | "headers" | "raw">): string | undefined {
  if (pairedDeviceIdOf(req)) return pairedDeviceOf(req) ?? "Phone";
  return isLocalRequest(req) ? "This computer" : undefined;
}

/** A tab as the pane's state lists it (desktop browser-pane.ts `PaneTab`). */
interface StateTab {
  id: number;
  active: boolean;
  owner?: "user" | "agent";
  instance?: string;
}

/** The pane's state: its tabs and its browser instances. */
interface PaneState {
  tabs: StateTab[];
  instances?: { list: Array<{ id: string; name: string; color: string }>; current?: string };
}

/**
 * "Open the PC's browser" from the phone: one WebSocket carries the live picture (binary JPEG frames, JSON for the
 * page's size, the tabs and instances, and errors) and the phone's taps, scrolls, text, keys, tab and instance
 * changes. See remote-browser.ts for the rules: no debugger on the user's tab; the session is pinned to the user's
 * own tab, so the model goes on in its own tabs meanwhile.
 *
 * The route's own logging is off (`logLevel: "silent"`), and its messages never go to the browser log: nothing the
 * user types (a password while signing in) is written anywhere.
 *
 * @param app - The server.
 * @param browser - The browser bridge (KesherAI's own pane; the desktop app runs it in the background, so the phone
 *   never needs the pane opened on the PC first).
 * @param opts - `gameMode`: whether a game runs with the game mode now (frames drop to {@link GAME_FPS}, the browser
 *   still works).
 */
export async function remoteBrowserRoutes(app: FastifyInstance, browser: BrowserBridge, opts: { gameMode?: () => boolean } = {}): Promise<void> {
  let current: { session: RemoteBrowserSession; close: () => void } | undefined;

  const host: RemoteBrowserHost = {
    frame: (tabId, maxWidth, force) => browser.paneCall("pane-frame", { id: tabId, width: maxWidth, force: force === true }),
    input: async (tabId, ev) => void (await browser.paneCall("pane-input", { id: tabId, ev })),
    go: async (tabId, url) => void (await browser.paneCall("pane-go", { id: tabId, url })),
    nav: async (tabId, what) => void (await browser.paneCall("pane-nav", { id: tabId, what })),
  };

  const state = () => browser.paneCall<PaneState>("pane-state");
  /** The user's own tab (of an instance): the one in front, their latest, or a new one. Never one of the model's. */
  const userTab = (instance?: string) => browser.paneCall<number>("pane-user-tab", instance ? { instance } : {});

  app.get<{ Querystring: { w?: string } }>("/api/browser/remote", { websocket: true, logLevel: "silent" }, async (socket, req) => {
    const device = remoteBrowserOwner(req);
    if (!device) {
      rbLog("refused: not the owner's paired phone");
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: "error", error: "Only your own paired phone can control KesherAI's browser." }));
      socket.close(4403);
      return;
    }
    // One phone at a time: a newer one takes over (the older view is told and closed). The phone itself reconnects
    // after a dropped link, so this is also how a half-dead older connection is cleaned up.
    current?.close();
    let session: RemoteBrowserSession;
    const who = device.slice(0, 60);
    /** For the log: the kind of caller only (a device's name may be personal). */
    const kind = pairedDeviceIdOf(req) ? "paired phone" : "this computer";
    const startedAt = Date.now();
    let sendErrors = 0;
    let loggedSend = false;
    const sent = (err?: Error) => {
      if (!err) return;
      sendErrors++;
      if (!loggedSend) rbLog(`send failed: ${safeLogText(err.message)}`);
      loggedSend = true;
    };
    const say = (m: Record<string, unknown>) => socket.readyState === 1 && (socket.send(JSON.stringify(m), sent), true);
    try {
      const tabId = await userTab();
      session = new RemoteBrowserSession(
        host,
        tabId,
        { frame: (jpg) => socket.readyState === 1 && socket.send(jpg, sent), message: say, ready: () => socket.readyState === 1 && socket.bufferedAmount < 512 * 1024 },
        { width: Number(req.query.w) || undefined, log: rbLog, fps: () => (opts.gameMode?.() ? GAME_FPS : MAX_FPS) },
      );
      rbLog(`session started (${kind}, tab ${tabId}, width ${session.width()}${opts.gameMode?.() ? `, game mode: ${GAME_FPS} fps` : ""})`);
      await session.start();
      if (socket.readyState !== 1) {
        // The phone left (or its link dropped) while the session started: nothing to drive.
        void session.stop();
        rbLog("session ended (the phone left while it started)");
        return;
      }
      browser.setDriving({ device: who, tabId });
    } catch (err) {
      rbLog(`session could not start: ${safeLogText((err as Error).message)}`);
      say({ type: "error", error: (err as Error).message });
      // 1011: a passing problem on the PC (the pane not ready yet): the phone tries again by itself.
      socket.close(1011);
      return;
    }
    /** The tabs and instances, sent to the phone when they changed (read every 1.5 s and after each change). */
    let lastState = "";
    const sendState = async () => {
      const st = await state().catch(() => undefined);
      if (!st) return;
      // The phone's tab may have been closed on the computer: back to the user's own tab.
      if (!st.tabs.some((t) => t.id === session.tabId)) {
        rbLog(`tab ${session.tabId} closed on the computer: back to the user's tab`);
        await show(await userTab(st.instances?.current));
      }
      const m = { type: "tabs", tabs: st.tabs, instances: st.instances, current: session.tabId, watchOnly: session.watchOnly };
      const key = JSON.stringify(m);
      if (key !== lastState) say(m);
      lastState = key;
    };
    /** Shows a tab on the phone: the user's own tabs come to the front on the computer too; the model's are only watched. */
    const show = async (tabId: number, agent = false) => {
      if (!agent) await browser.paneCall("pane-select", { id: tabId });
      if (tabId !== session.tabId || agent !== session.watchOnly) rbLog(`switched to tab ${tabId}${agent ? " (model's tab, watch only)" : ""}`);
      session.switchTo(tabId, agent);
      browser.setDriving({ device: who, tabId: agent ? -1 : tabId });
    };
    const tabOp = async (m: Extract<RemoteBrowserInput, { type: "tab" }>) => {
      const st = await state();
      const mine = st.tabs.find((t) => t.id === session.tabId);
      if (m.op === "new") return show(await browser.paneCall<number>("pane-new", { instance: mine?.instance }));
      const t = st.tabs.find((x) => x.id === m.id);
      if (!t) throw new Error(`There is no tab ${m.id}.`);
      if (m.op === "select") return show(t.id, t.owner === "agent");
      await browser.paneCall("pane-close", { id: t.id });
      if (t.id === session.tabId) await show(await userTab(t.instance));
    };
    const instanceOp = async (m: Extract<RemoteBrowserInput, { type: "instance" }>) => {
      rbLog(`instance ${m.op}`);
      if (m.op === "use") return show(await userTab(m.id));
      const r = await browser.paneCall<{ id?: string }>("pane-instance", { ...m });
      if (m.op === "add" && r?.id) await show(await userTab(r.id));
    };
    const end = (reason: string) => {
      if (current?.session !== session) return;
      current = undefined;
      clearInterval(poll);
      clearInterval(stats);
      clearInterval(ping);
      const left = session.takeStats();
      rbLog(`session ended (${reason}) after ${Math.round((Date.now() - startedAt) / 1000)} s; last: ${statsLine(left, Date.now() - lastStats, sendErrors)}`);
      void session.stop();
      browser.setDriving(undefined);
      void browser.paneCall("pane-park", {}).catch(() => undefined);
    };
    current = { session, close: () => (say({ type: "ended", reason: "replaced" }), end("replaced by a newer connection"), socket.close()) };
    say({ type: "started", tabId: session.tabId });
    const poll = setInterval(() => void sendState(), 1500);
    poll.unref?.();
    let lastStats = Date.now();
    const stats = setInterval(() => {
      const now = Date.now();
      rbLog(statsLine(session.takeStats(), now - lastStats, sendErrors));
      sendErrors = 0;
      lastStats = now;
    }, STATS_MS);
    stats.unref?.();
    const ping = setInterval(() => socket.readyState === 1 && socket.ping(), PING_MS);
    ping.unref?.();
    void sendState();
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (isBinary || data.length > 16_384) return;
      let m;
      try {
        m = parseInput(JSON.parse(data.toString("utf8")));
      } catch {
        return;
      }
      if (!m) return;
      // Errors go back to the phone; the log gets the kind of input and a cleaned error, never the message itself
      // (maybe a password).
      const kindOf = m.type;
      const fail = (err: Error) => {
        rbLog(`${kindOf} failed on tab ${session.tabId}: ${safeLogText(err.message)}`);
        say({ type: "error", error: err.message });
      };
      if (m.type === "tab") void tabOp(m).then(sendState, fail);
      else if (m.type === "instance") void instanceOp(m).then(sendState, fail);
      else session.input(m).catch(fail);
    });
    socket.on("close", (code: number) => end(`closed, code ${code}`));
    socket.on("error", (err: Error) => {
      rbLog(`connection error: ${safeLogText(err.message)}`);
      end("connection error");
    });
  });
}
