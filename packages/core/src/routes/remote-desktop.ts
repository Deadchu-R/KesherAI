import type { FastifyInstance } from "fastify";
import "@fastify/websocket";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { RemoteDesktop, hashPin, type RemoteInput } from "../remote-desktop.js";

/** The input kinds the phone may send. */
const INPUT_KINDS = ["click", "double", "right", "move", "drag", "down", "up", "scroll", "type", "key"];

/** Milliseconds between pictures while the user touches the screen (about 12 per second) and while it is idle (about 2). */
export const ACTIVE_FRAME_MS = 80;
export const IDLE_FRAME_MS = 500;

/** A message from the phone on the live connection (see the live route below). */
export type LiveMessage = { t: "view"; w?: number; d?: string; active?: boolean } | { t: "input"; input: RemoteInput; id?: number };

/**
 * Reads one live message; null for anything that is not a known, well-formed message.
 *
 * @param raw - The text the phone sent.
 */
export function parseLive(raw: string): LiveMessage | null {
  if (raw.length > 4000) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  if (o.t === "view") {
    const d = o.d;
    if (d !== undefined && (typeof d !== "string" || !(d === "all" || /^[\w.-]{1,40}$/.test(d)))) return null;
    return { t: "view", ...(typeof o.w === "number" ? { w: o.w } : {}), ...(d !== undefined ? { d } : {}), active: o.active === true };
  }
  if (o.t === "input" && o.input && typeof o.input === "object") {
    const i = o.input as { kind?: unknown; d?: unknown };
    if (typeof i.kind !== "string" || !INPUT_KINDS.includes(i.kind)) return null;
    if (i.d !== undefined && (typeof i.d !== "string" || !/^[\w.-]{1,40}$/.test(i.d))) return null;
    return { t: "input", input: o.input as RemoteInput, ...(typeof o.id === "number" ? { id: o.id } : {}) };
  }
  return null;
}

/**
 * Controlling this computer from the phone: settings (only on the computer), a session with the PIN, pictures of
 * the screen and input. See remote-desktop.ts for the safety rules.
 */
export async function remoteDesktopRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const rd = new RemoteDesktop(() => s.config.remoteDesktop, undefined, () => s.displays);
  // The waiting requests' codes and the trusted phones only on the computer itself (scan 55: a phone that could
  // read a waiting code could approve its own request).
  app.get("/api/remote-desktop", async (req) => ({ ...rd.status(), ...(isLocalRequest(req) ? { waiting: rd.waiting(), trusted: (s.config.remoteDesktop.trusted ?? []).map((t) => ({ name: t.name, at: t.at, id: t.id })) } : {}) }));
  // A phone asks for control without the PIN: the owner answers on the computer or with the buttons on their phone.
  app.post<{ Body: { device?: string; deviceId?: string } }>("/api/remote-desktop/request", async (req, reply) => {
    try {
      const r = rd.request(String(req.body?.device ?? ""), String(req.body?.deviceId ?? ""));
      if (r.code) {
        const base = `api/remote-desktop/decide/${r.code}`;
        void s.notifier.send({ phone: true, title: "📱 A phone asks to control this computer", body: `${String(req.body?.device ?? "A phone").slice(0, 60)} wants to control the computer. Allow only if it is yours or someone you trust.`, path: "#/remote", priority: 4, actions: [{ label: "Allow once", path: `${base}?d=once` }, { label: "Always", path: `${base}?d=always` }, { label: "Deny", path: `${base}?d=deny` }] }).catch(() => undefined);
      }
      return { id: r.id, ...(r.token ? { token: r.token } : {}) };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  app.get<{ Params: { id: string }; Querystring: { deviceId?: string } }>("/api/remote-desktop/request/:id", async (req) => rd.poll(req.params.id, String(req.query.deviceId ?? "")));
  // The owner's answer (no token needed: the one-time code is the key, like the chat's Approve buttons).
  app.post<{ Params: { code: string }; Querystring: { d?: string } }>("/api/remote-desktop/decide/:code", async (req, reply) => {
    const d = req.query.d === "once" || req.query.d === "always" || req.query.d === "deny" ? req.query.d : undefined;
    if (!d) return reply.code(400).send({ error: "d must be once, always or deny" });
    const r = rd.decide(req.params.code, d);
    if (!r) return reply.code(410).send({ error: "This request was answered or is too old." });
    if (r.keep) {
      s.config.remoteDesktop = { ...s.config.remoteDesktop, trusted: [...(s.config.remoteDesktop.trusted ?? []).filter((t) => t.id !== r.keep!.id), r.keep].slice(-20) };
      await s.saveConfig();
    }
    return { ok: true };
  });
  // On the computer: stop trusting a phone.
  app.delete<{ Params: { id: string } }>("/api/remote-desktop/trusted/:id", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Changed on the computer itself." });
    s.config.remoteDesktop = { ...s.config.remoteDesktop, trusted: (s.config.remoteDesktop.trusted ?? []).filter((t) => t.id !== req.params.id) };
    await s.saveConfig();
    return { ok: true };
  });
  // On the computer only: switch it on or off, set the PIN (6-12 digits).
  app.put<{ Body: { enabled?: boolean; pin?: string } }>("/api/remote-desktop/settings", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Remote control is set up on the computer itself." });
    const b = req.body ?? {};
    if (b.pin !== undefined && !/^\d{6,12}$/.test(String(b.pin))) return reply.code(400).send({ error: "The PIN is 6 to 12 digits." });
    const next = { ...s.config.remoteDesktop, ...(typeof b.enabled === "boolean" ? { enabled: b.enabled } : {}), ...(b.pin ? { pinHash: hashPin(String(b.pin)) } : {}) };
    s.config.remoteDesktop = next;
    if (!next.enabled) rd.end();
    await s.saveConfig();
    return rd.status();
  });
  // The computer's banner (or the phone) ends the session.
  app.post("/api/remote-desktop/end", async () => {
    rd.end();
    return rd.status();
  });
  app.post<{ Body: { pin?: string; device?: string } }>("/api/remote-desktop/session", async (req, reply) => {
    try {
      const token = rd.start(String(req.body?.pin ?? ""), String(req.body?.device ?? ""));
      void s.notifier.send({ title: "📱 Remote control started", body: "Your phone is controlling this computer. End it from the bar at the top of KesherAI.", path: "#/remote" }).catch(() => undefined);
      return { token };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // The monitors (several monitors: the phone's picker) and their small pictures.
  app.get<{ Querystring: { s?: string } }>("/api/remote-desktop/displays", async (req, reply) => {
    try {
      return rd.displays(String(req.query.s ?? ""));
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  app.get<{ Querystring: { s?: string } }>("/api/remote-desktop/thumbs", async (req, reply) => {
    try {
      return reply.header("cache-control", "no-store").send({ thumbs: await rd.thumbs(String(req.query.s ?? "")) });
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // One picture: d = a monitor's id or "all". x-display says which was taken; x-displays changes when monitors do.
  app.get<{ Querystring: { s?: string; w?: string; d?: string } }>("/api/remote-desktop/frame", async (req, reply) => {
    const d = req.query.d === undefined || req.query.d === "all" || /^[\w.-]{1,40}$/.test(req.query.d) ? req.query.d : null;
    if (d === null) return reply.code(400).send({ error: "Unknown monitor." });
    try {
      const f = await rd.frame(String(req.query.s ?? ""), Number(req.query.w), d);
      return reply.type(f.type).header("cache-control", "no-store").header("x-width", String(f.width)).header("x-height", String(f.height)).header("x-display", f.display).header("x-displays", f.key).send(f.image);
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  app.post<{ Body: { s?: string; input?: RemoteInput } }>("/api/remote-desktop/input", async (req, reply) => {
    const i = req.body?.input;
    if (!i || typeof i !== "object" || !INPUT_KINDS.includes((i as { kind?: string }).kind ?? "")) return reply.code(400).send({ error: "Unknown input." });
    const on = (i as { d?: unknown }).d;
    if (on !== undefined && (typeof on !== "string" || !/^[\w.-]{1,40}$/.test(on))) return reply.code(400).send({ error: "Unknown monitor." });
    try {
      // ok false: that monitor is gone (nothing was done); the phone asks for the monitors again.
      return { ok: await rd.input(String(req.body?.s ?? ""), i) };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // The live connection (like the remote browser's): one WebSocket brings the pictures of the monitor chosen (binary,
  // each after a JSON "frame" line that says which monitor and size) and takes the phone's input without a request
  // per event. Faster while the user touches the screen, slower when idle; only the chosen monitor is captured.
  // Nothing is logged or kept: no pictures, no typed text.
  app.get<{ Querystring: { s?: string } }>("/api/remote-desktop/live", { websocket: true, logLevel: "silent" }, (socket, req) => {
    const token = String(req.query.s ?? "");
    const say = (m: Record<string, unknown>) => socket.readyState === 1 && (socket.send(JSON.stringify(m)), true);
    try {
      rd.displays(token); // checks the session
    } catch (err) {
      say({ t: "end", error: (err as Error).message });
      socket.close(4403);
      return;
    }
    let view = { w: 1280, d: undefined as string | undefined, active: true };
    let open = true;
    let lastTouch = Date.now();
    const ends = (err: unknown) => {
      say({ t: "end", error: (err as Error).message });
      socket.close(4403);
      open = false;
    };
    // Pictures, one at a time (the next only after the last was sent and the phone's link has room).
    void (async () => {
      while (open && socket.readyState === 1) {
        const started = Date.now();
        try {
          if (socket.bufferedAmount < 512 * 1024) {
            const f = await rd.frame(token, view.w, view.d);
            if (!open) return;
            say({ t: "frame", display: f.display, key: f.key, width: f.width, height: f.height });
            socket.send(f.image);
          }
        } catch (err) {
          return ends(err);
        }
        // A few seconds after the last touch it drops to the idle rate, even if the phone did not say so.
        const active = view.active && Date.now() - lastTouch < 4000;
        await new Promise((r) => setTimeout(r, Math.max(10, (active ? ACTIVE_FRAME_MS : IDLE_FRAME_MS) - (Date.now() - started))));
      }
    })();
    // Input, in the order it came; the next frame does not wait for it. A move that is still waiting is replaced by a
    // newer one (the cursor only needs to get to the latest place), so a slow computer never builds up a backlog.
    type Queued = Extract<LiveMessage, { t: "input" }>;
    const queue: Queued[] = [];
    let busy = false;
    const pump = async () => {
      if (busy) return;
      busy = true;
      try {
        for (let m = queue.shift(); m; m = queue.shift()) {
          try {
            if (!(await rd.input(token, m.input))) say({ t: "input-failed", id: m.id });
          } catch (err) {
            return ends(err);
          }
        }
      } finally {
        busy = false;
      }
    };
    socket.on("message", (data: Buffer) => {
      const m = parseLive(data.toString("utf8"));
      if (!m) return;
      lastTouch = Date.now();
      if (m.t === "view") {
        view = { w: Math.min(1920, Math.max(320, Math.round(m.w ?? view.w))), d: m.d ?? view.d, active: m.active === true };
        return;
      }
      const last = queue[queue.length - 1];
      if (m.input.kind === "move" && last?.input.kind === "move") queue[queue.length - 1] = m;
      else if (queue.length < 200) queue.push(m);
      void pump();
    });
    socket.on("close", () => {
      open = false;
      void rd.release();
    });
  });
}
