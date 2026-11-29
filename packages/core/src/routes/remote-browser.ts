import type { FastifyInstance, FastifyRequest } from "fastify";
import "@fastify/websocket";
import { isLocalRequest, pairedDeviceIdOf, pairedDeviceOf } from "../request-origin.js";
import type { BrowserBridge } from "../browser-bridge.js";
import { RemoteBrowserSession, parseInput, type RemoteBrowserHost, type RemoteBrowserInput } from "../remote-browser.js";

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
 * @param browser - The browser bridge (KesherAI's own pane).
 */
export async function remoteBrowserRoutes(app: FastifyInstance, browser: BrowserBridge): Promise<void> {
  let current: { session: RemoteBrowserSession; close: () => void } | undefined;

  const host: RemoteBrowserHost = {
    frame: (tabId, maxWidth) => browser.paneCall("pane-frame", { id: tabId, width: maxWidth }),
    input: async (tabId, ev) => void (await browser.paneCall("pane-input", { id: tabId, ev })),
    go: async (tabId, url) => void (await browser.paneCall("pane-go", { id: tabId, url })),
    nav: async (tabId, what) => void (await browser.paneCall("pane-nav", { id: tabId, what })),
  };

  const state = () => browser.paneCall<PaneState>("pane-state");
  /** The user's own tab (of an instance): the one in front, their latest, or a new one. Never one of the model's. */
  const userTab = (instance?: string) => browser.paneCall<number>("pane-user-tab", instance ? { instance } : {});

  app.get<{ Querystring: { w?: string } }>("/api/browser/remote", { websocket: true, logLevel: "silent" }, async (socket, req) => {
    const say = (m: Record<string, unknown>) => socket.readyState === 1 && socket.send(JSON.stringify(m));
    const device = remoteBrowserOwner(req);
    if (!device) {
      say({ type: "error", error: "Only your own paired phone can control KesherAI's browser." });
      socket.close(4403);
      return;
    }
    // One phone at a time: a newer one takes over (the older view is told and closed).
    current?.close();
    let session: RemoteBrowserSession;
    const who = device.slice(0, 60);
    try {
      const tabId = await userTab();
      session = new RemoteBrowserSession(host, tabId, { frame: (jpg) => socket.readyState === 1 && socket.send(jpg), message: say, ready: () => socket.bufferedAmount < 512 * 1024 }, { width: Number(req.query.w) || undefined });
      await session.start();
      browser.setDriving({ device: who, tabId });
    } catch (err) {
      say({ type: "error", error: (err as Error).message });
      socket.close();
      return;
    }
    /** The tabs and instances, sent to the phone when they changed (read every 1.5 s and after each change). */
    let lastState = "";
    const sendState = async () => {
      const st = await state().catch(() => undefined);
      if (!st) return;
      // The phone's tab may have been closed on the computer: back to the user's own tab.
      if (!st.tabs.some((t) => t.id === session.tabId)) await show(await userTab(st.instances?.current));
      const m = { type: "tabs", tabs: st.tabs, instances: st.instances, current: session.tabId, watchOnly: session.watchOnly };
      const key = JSON.stringify(m);
      if (key !== lastState) say(m);
      lastState = key;
    };
    /** Shows a tab on the phone: the user's own tabs come to the front on the computer too; the model's are only watched. */
    const show = async (tabId: number, agent = false) => {
      if (!agent) await browser.paneCall("pane-select", { id: tabId });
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
      if (m.op === "use") return show(await userTab(m.id));
      const r = await browser.paneCall<{ id?: string }>("pane-instance", { ...m });
      if (m.op === "add" && r?.id) await show(await userTab(r.id));
    };
    const end = () => {
      if (current?.session !== session) return;
      current = undefined;
      clearInterval(poll);
      void session.stop();
      browser.setDriving(undefined);
      void browser.paneCall("pane-park", {}).catch(() => undefined);
    };
    current = { session, close: () => (say({ type: "ended", reason: "replaced" }), end(), socket.close()) };
    say({ type: "started", tabId: session.tabId });
    const poll = setInterval(() => void sendState(), 1500);
    poll.unref?.();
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
      // Errors go back to the phone only; the message itself (maybe a password) is never logged or kept.
      const fail = (err: Error) => say({ type: "error", error: err.message });
      if (m.type === "tab") void tabOp(m).then(sendState, fail);
      else if (m.type === "instance") void instanceOp(m).then(sendState, fail);
      else session.input(m).catch(fail);
    });
    socket.on("close", end);
  });
}
