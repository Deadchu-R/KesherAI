import type { FastifyInstance, FastifyRequest } from "fastify";
import "@fastify/websocket";
import { isLocalRequest, pairedDeviceIdOf, pairedDeviceOf } from "../request-origin.js";
import type { BrowserBridge } from "../browser-bridge.js";
import { RemoteBrowserSession, parseInput, type RemoteBrowserHost } from "../remote-browser.js";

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

/**
 * "Open the PC's browser" from the phone: one WebSocket carries the live picture (binary JPEG frames, JSON for the
 * page's size and errors) and the phone's taps, scrolls, text and keys. See remote-browser.ts for the rules.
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
    transport: (tabId) => browser.paneCdp(tabId)?.transport,
    painted: (tabId, fn) => (browser.paneCdp(tabId)?.painted ?? ((f) => f()))(fn),
    go: async (tabId, url) => {
      await browser.paneCall("pane-select", { id: tabId });
      await browser.paneCall("pane-go", { url });
    },
    nav: async (tabId, what) => {
      await browser.paneCall("pane-select", { id: tabId });
      await browser.paneCall("pane-nav", { what });
    },
  };

  /** The tab in front, opening a new one when none is open. */
  const frontTab = async (): Promise<number> => {
    const read = async () => (await browser.paneCall<{ tabs: Array<{ id: number; active: boolean }> }>("pane-state")).tabs;
    let tabs = await read();
    if (!tabs.length) {
      await browser.paneCall("pane-new");
      tabs = await read();
    }
    const t = tabs.find((x) => x.active) ?? tabs[0];
    if (!t) throw new Error("No tab is open in KesherAI's browser.");
    return t.id;
  };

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
    try {
      const tabId = await frontTab();
      session = new RemoteBrowserSession(host, tabId, { frame: (jpg) => socket.readyState === 1 && socket.send(jpg), message: say, ready: () => socket.bufferedAmount < 512 * 1024 }, { width: Number(req.query.w) || undefined });
      await session.start();
      browser.setDriving({ device: device.slice(0, 60), tabId });
    } catch (err) {
      say({ type: "error", error: (err as Error).message });
      socket.close();
      return;
    }
    const end = () => {
      if (current?.session !== session) return;
      current = undefined;
      void session.stop();
      browser.setDriving(undefined);
    };
    current = { session, close: () => (say({ type: "ended", reason: "replaced" }), end(), socket.close()) };
    say({ type: "started", tabId: session.tabId });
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
      session.input(m).catch((err: Error) => say({ type: "error", error: err.message }));
    });
    socket.on("close", end);
  });
}
