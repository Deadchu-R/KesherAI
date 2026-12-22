import type { FastifyInstance } from "fastify";
import "@fastify/websocket";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { MONITOR_ID, resolveDefaultMonitor } from "../displays.js";
import { CaptureError, RemoteDesktop, deviceHash, hashPin, type RemoteInput } from "../remote-desktop.js";
import { GoogleKeys, emailHash, verifyIdToken } from "../remote-google.js";
import { googlePoll, googleStart } from "../guests.js";
import { findFfmpeg } from "../ffmpeg.js";
import { CaptureMeter } from "../capture-meter.js";
import { ffmpegExec } from "../media-prep.js";
import { EncoderPicker, type VideoEncoder } from "../video-encoder.js";
import { createRequire } from "node:module";
import { NativeCaptureSwitch } from "../native-capture-switch.js";
import { MEASURE_DEFAULT_SECONDS, MEASURE_MAX_SECONDS, MeasureJob, loadMeasures, readGpuEncodePct, runMeasure, saveMeasure } from "../capture-measure.js";
import { join } from "node:path";
import { BITRATE_STEPS, LiveVideo, spawnFfmpeg, stepBitrate, streamArgs, type RateState } from "../remote-video.js";

/** The input kinds the phone may send. */
const INPUT_KINDS = ["click", "double", "right", "move", "drag", "down", "up", "scroll", "type", "key"];

/** Milliseconds between pictures while the user touches the screen (about 12 per second) and while it is idle (about 2). */
export const ACTIVE_FRAME_MS = 80;
export const IDLE_FRAME_MS = 500;

/** A message from the phone on the live connection (see the live route below). */
export type LiveMessage =
  | { t: "view"; w?: number; d?: string; active?: boolean; video?: boolean; rtt?: number }
  | { t: "input"; input: RemoteInput; id?: number }
  | { t: "ping"; n: number }
  | { t: "keyframe" }
  /** "Retry now" on the "No screen found" note: try the capture again without waiting out the pause. */
  | { t: "retry" }
  /** The one-tap privacy switch on the viewer: stop (true) or resume (false) the pictures. */
  | { t: "privacy"; on: boolean };

/** The pause between capture tries while there is nothing to capture (monitors off or none attached). */
export const CAPTURE_RETRY_MS = 3000;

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
    return {
      t: "view",
      ...(typeof o.w === "number" ? { w: o.w } : {}),
      ...(d !== undefined ? { d } : {}),
      active: o.active === true,
      ...(typeof o.video === "boolean" ? { video: o.video } : {}),
      ...(typeof o.rtt === "number" && Number.isFinite(o.rtt) ? { rtt: Math.max(0, Math.min(10_000, o.rtt)) } : {}),
    };
  }
  if (o.t === "ping" && typeof o.n === "number" && Number.isFinite(o.n)) return { t: "ping", n: o.n };
  if (o.t === "keyframe") return { t: "keyframe" };
  if (o.t === "retry") return { t: "retry" };
  if (o.t === "privacy" && typeof o.on === "boolean") return { t: "privacy", on: o.on };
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
  // Each live connection's "privacy changed" handler: stops its encoders at once and wakes its picture loop.
  const privacyListeners = new Set<(on: boolean) => void>();
  const rd = new RemoteDesktop(() => s.config.remoteDesktop, undefined, () => s.displays, { privacy: (on) => privacyListeners.forEach((f) => f(on)) });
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
  // The monitor the phone shows first. On the computer, or from a phone with an open session (it passed the PIN or the
  // owner's approval); it is a view choice and never opens or loosens access. A gone monitor falls back to the main one.
  app.put<{ Body: { s?: string; id?: string } }>("/api/remote-desktop/default-monitor", { bodyLimit: 1024 }, async (req, reply) => {
    const id = req.body?.id;
    if (typeof id !== "string" || (id !== "primary" && id !== "all" && !MONITOR_ID.test(id))) return reply.code(400).send({ error: "A monitor id, primary or all." });
    if (!isLocalRequest(req)) {
      try {
        rd.displays(String(req.body?.s ?? ""));
      } catch (err) {
        return reply.code(403).send({ error: (err as Error).message });
      }
    }
    s.config.remoteDesktop = { ...s.config.remoteDesktop, defaultMonitor: id };
    await s.saveConfig();
    return { defaultMonitor: id, default: resolveDefaultMonitor(s.displays?.list() ?? [], id) };
  });
  // The computer's banner (or the phone) ends the session.
  app.post("/api/remote-desktop/end", async () => {
    rd.end();
    return rd.status();
  });
  // The one-tap privacy switch: the computer's banner, or the phone with its session. On: no picture is taken or sent
  // from this moment (the live loops stop at once); off: the pictures come back. The session stays either way.
  app.post<{ Body: { on?: boolean; s?: string } }>("/api/remote-desktop/privacy", { bodyLimit: 1024 }, async (req, reply) => {
    if (!isLocalRequest(req)) {
      try {
        rd.displays(String(req.body?.s ?? "")); // checks the session
      } catch (err) {
        return reply.code(403).send({ error: (err as Error).message });
      }
    }
    rd.privacy(req.body?.on !== false);
    return rd.status();
  });
  app.post<{ Body: { pin?: string; device?: string; deviceId?: string; ticket?: string } }>("/api/remote-desktop/session", async (req, reply) => {
    try {
      const deviceId = String(req.body?.deviceId ?? "");
      const token = rd.start(String(req.body?.pin ?? ""), String(req.body?.device ?? ""), req.body?.ticket ? String(req.body.ticket) : undefined, deviceId);
      void s.notifier.send({ title: "📱 Remote control started", body: "Your phone is controlling this computer. End it from the bar at the top of KesherAI.", path: "#/remote" }).catch(() => undefined);
      // A phone that never signed in before: the owner's phone gets a notice (Google + PIN were right, but it is news).
      if (s.config.remoteDesktop.google && /^[\w-]{16,80}$/.test(deviceId)) {
        const h = deviceHash(deviceId);
        const seen = s.config.remoteDesktop.seen ?? [];
        if (!seen.includes(h)) {
          s.config.remoteDesktop = { ...s.config.remoteDesktop, seen: [...seen, h].slice(-20) };
          await s.saveConfig();
          void s.notifier.send({ phone: true, title: "📱 A new phone signed in to remote control", body: `${String(req.body?.device ?? "A phone").slice(0, 60)} signed in with your Google account and the PIN. If it is not yours, switch remote control off or change the PIN on the computer.`, path: "#/remote", priority: 4 }).catch(() => undefined);
        }
      }
      return { token };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });

  // ---- Google account + PIN ----
  const keys = new GoogleKeys();
  /** The OAuth clients this computer accepts an ID token for (the guest/device client, and the Drive one when set). */
  const clientIds = () => [s.config.remote.guestGoogle?.clientId, s.config.google.clientId].filter((x): x is string => !!x);
  const flows = new Map<string, { deviceCode: string; interval: number; expiresAt: number; asked: number; owner: boolean }>();
  /** Failed Google sign-ins in the last minute (a different account, a bad token): the owner is told once, and it stops after a few. */
  let refusals: number[] = [];
  const refused = (device: string) => {
    const t = Date.now();
    refusals = refusals.filter((x) => t - x < 60_000);
    refusals.push(t);
    if (refusals.length === 1) void s.notifier.send({ phone: true, title: "⚠️ Someone tried remote control with another Google account", body: `${device.slice(0, 60) || "A phone"} tried to sign in, but not with the account linked to this computer.`, path: "#/remote", priority: 4 }).catch(() => undefined);
  };
  /** Starts Google's device sign-in (a code to type at google.com/device) or asks how it went; `owner` links the account. */
  const flow = async (key: string, op: string | undefined, owner: boolean): Promise<{ userCode: string; url: string; expiresAt: string } | { waiting: true } | { waiting: false; sub: string; email: string }> => {
    const client = s.config.remote.guestGoogle;
    if (!client) throw new Error("Set the Google sign-in client in Settings first (the same one guest invites use).");
    if (op === "start") {
      if (flows.size >= 10) flows.delete(flows.keys().next().value as string);
      const g = await googleStart(fetch, client.clientId);
      flows.set(key, { deviceCode: g.deviceCode, interval: g.interval, expiresAt: g.expiresAt, asked: 0, owner });
      return { userCode: g.userCode, url: g.url, expiresAt: new Date(g.expiresAt).toISOString() };
    }
    const w = flows.get(key);
    if (!w || w.owner !== owner || Date.now() > w.expiresAt) throw new Error("The sign-in code ended. Start again.");
    if (Date.now() - w.asked < w.interval * 1000) return { waiting: true };
    w.asked = Date.now();
    const r = await googlePoll(fetch, client, w.deviceCode).catch(() => "wait" as const);
    if (r === "wait") return { waiting: true };
    flows.delete(key);
    if (r === "gone") throw new Error("Google did not confirm the sign-in. Start again.");
    return { waiting: false, sub: r.sub, email: r.email };
  };
  /** On the computer: link (or unlink) the Google account that may control it. */
  app.post<{ Body: { op?: string } }>("/api/remote-desktop/google/link", { bodyLimit: 1024 }, async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Linked on the computer itself." });
    try {
      const r = await flow("owner", req.body?.op, true);
      if (!("sub" in r)) return r;
      s.config.remoteDesktop = { ...s.config.remoteDesktop, google: { sub: r.sub, emailHash: emailHash(r.email), linkedAt: new Date().toISOString() }, trusted: [] };
      await s.saveConfig();
      rd.end();
      return { waiting: false, linked: true, email: r.email };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
  app.delete("/api/remote-desktop/google/link", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Changed on the computer itself." });
    const { google: _g, ...rest } = s.config.remoteDesktop;
    s.config.remoteDesktop = rest;
    await s.saveConfig();
    rd.end();
    return { ok: true };
  });
  /** A nonce for a phone's own Google ID token (used once, ten minutes). */
  app.get("/api/remote-desktop/google/nonce", async () => ({ nonce: rd.gate.nonce() }));
  /**
   * The phone proves it holds the linked Google account: with Google's device sign-in (`op` start/check), or with an ID
   * token it got natively (`idToken` + the `nonce` from above), checked against Google's keys. The answer is a ticket
   * that, with the PIN, starts a session.
   */
  app.post<{ Body: { op?: string; deviceId?: string; idToken?: string; nonce?: string; device?: string } }>("/api/remote-desktop/google/signin", { bodyLimit: 8192 }, async (req, reply) => {
    const linked = s.config.remoteDesktop.google;
    const deviceId = String(req.body?.deviceId ?? "");
    if (!s.config.remoteDesktop.enabled || !linked) return reply.code(409).send({ error: "No Google account is linked to this computer." });
    if (!/^[\w-]{16,80}$/.test(deviceId)) return reply.code(400).send({ error: "Unknown phone." });
    const device = String(req.body?.device ?? "");
    try {
      let sub: string;
      if (typeof req.body?.idToken === "string") {
        if (!rd.gate.takeNonce(String(req.body.nonce ?? ""))) throw new Error("Start the sign-in again.");
        let v;
        try {
          v = verifyIdToken(req.body.idToken, { clientIds: clientIds(), keys: await keys.get(), now: Date.now(), nonce: String(req.body.nonce) });
        } catch (err) {
          // A key Google rotated in: once more with fresh keys.
          if (!/Unknown Google key/.test((err as Error).message)) throw err;
          v = verifyIdToken(req.body.idToken, { clientIds: clientIds(), keys: await keys.get(true), now: Date.now(), nonce: String(req.body.nonce) });
        }
        sub = v.sub;
      } else {
        const r = await flow(deviceHash(deviceId), req.body?.op, false);
        if (!("sub" in r)) return r;
        sub = r.sub;
      }
      if (sub !== linked.sub) {
        refused(device);
        return reply.code(403).send({ error: "This Google account is not the one linked to this computer." });
      }
      return { waiting: false, ticket: rd.gate.issue(sub, deviceHash(deviceId)) };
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
      if (f.dark) reply.header("x-dark", "1");
      return reply.type(f.type).header("cache-control", "no-store").header("x-width", String(f.width)).header("x-height", String(f.height)).header("x-display", f.display).header("x-displays", f.key).send(f.image);
    } catch (err) {
      // 503: the session is fine but nothing could be captured (reason: no-display / failed).
      if (err instanceof CaptureError) return reply.code(503).header("cache-control", "no-store").send({ error: err.message, reason: err.reason });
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
  // "Pull the focused window here": the window in front on the computer comes to the monitor the phone shows.
  app.post<{ Body: { s?: string; d?: string } }>("/api/remote-desktop/pull-window", { bodyLimit: 1024 }, async (req, reply) => {
    const d = req.body?.d;
    if (typeof d !== "string" || !/^[\w.-]{1,40}$/.test(d) || d === "all") return reply.code(400).send({ error: "Unknown monitor." });
    try {
      return { result: await rd.pullWindow(String(req.body?.s ?? ""), d) };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // Monitors asleep (the picture is black): a mouse nudge on the computer wakes them.
  app.post<{ Body: { s?: string } }>("/api/remote-desktop/wake", { bodyLimit: 1024 }, async (req, reply) => {
    try {
      return { ok: await rd.wake(String(req.body?.s ?? "")) };
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // Follow the cursor: which monitor the mouse is on now (the phone switches its picture to it while the option is on).
  app.get<{ Querystring: { s?: string } }>("/api/remote-desktop/cursor", async (req, reply) => {
    try {
      return reply.header("cache-control", "no-store").send({ display: (await rd.cursorDisplay(String(req.query.s ?? ""))) ?? null });
    } catch (err) {
      return reply.code(403).send({ error: (err as Error).message });
    }
  });
  // The native capture (native-live.ts): switched on in Settings (or by KESHER_NATIVE_CAPTURE=1), loaded at its first
  // use, JPEG after three failures; one session at a time owns it.
  const native = new NativeCaptureSwitch({ enabled: () => !!s.config.remoteDesktop.nativeCapture, env: process.env, load: createRequire(import.meta.url) });
  s.nativeCapture = native;
  const measureFile = join(s.paths.root, "native-capture-measure.json");
  const measureJob = new MeasureJob();
  /** The switch, what it is doing, the last measurement and how a running one is going (the page, the phone and the chat tools read this). */
  const nativeView = async () => ({ ...native.status(), job: measureJob.get(), measures: await loadMeasures(measureFile) });
  app.get("/api/remote-desktop/native", async () => nativeView());
  // Any signed-in device (the phone included) may change this: it is a speed setting, it opens no access to the computer.
  // Saving it (even with the same value) makes native try again after it fell back to JPEG.
  app.put<{ Body: { enabled?: boolean } }>("/api/remote-desktop/native", { bodyLimit: 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.enabled !== "boolean") return reply.code(400).send({ error: "enabled must be true or false." });
    s.config.remoteDesktop = { ...s.config.remoteDesktop, nativeCapture: b.enabled };
    native.reset();
    await s.saveConfig();
    return nativeView();
  });
  // Measure: native, then JPEG, a few seconds each, the same capture code as the live view; not while a phone is watching.
  app.post<{ Body: { seconds?: number } }>("/api/remote-desktop/native/measure", { bodyLimit: 1024 }, async (req, reply) => {
    if (measureJob.running) return reply.code(409).send({ error: "A measurement is already running." });
    if (rd.status().active || nativeOwner !== undefined) return reply.code(409).send({ error: "Disconnect the phone's live view first: the measurement needs the screen capture to itself." });
    const src = rd.measureSource();
    if (!src) return reply.code(409).send({ error: "No screen to capture (the desktop app gives the monitors)." });
    const seconds = Math.max(1, Math.min(MEASURE_MAX_SECONDS, Math.round(Number(req.body?.seconds ?? MEASURE_DEFAULT_SECONDS)) || MEASURE_DEFAULT_SECONDS));
    const mon = src.list.find((d) => d.primary) ?? src.list[0]!;
    // Native is tried even with the switch off (the test is how the owner decides to turn it on); when it cannot run, only
    // JPEG is measured and the result says why.
    const t = native.trial();
    const nl = "live" in t ? t.live : undefined;
    const st = native.status();
    measureJob.start(
      seconds,
      async (onPhase) => {
        try {
          return await runMeasure({
            seconds,
            platform: process.platform,
            ...(nl ? { nativeStep: () => { const u = nl.next(src.list, mon.id, 60); return u === undefined ? undefined : u === null ? null : u.data.length; } } : {}),
            ...(!nl && "reason" in t ? { nativeReason: t.reason } : {}),
            info: { ...(st.capture ? { capture: st.capture } : {}), ...(st.encoder ? { encoder: st.encoder } : {}) },
            jpegStep: () => src.shot(mon.id, 1280),
            gpuEncodePct: () => readGpuEncodePct(),
            onPhase,
          });
        } finally {
          nl?.close(); // frees the GPU for the next viewer
        }
      },
      async (r) => {
        await saveMeasure(measureFile, r);
      },
    );
    return reply.code(202).send(await nativeView());
  });
  let nativeOwner: unknown;
  /** FFmpeg and the encoder for the live H.264 stream, found once (undefined: no FFmpeg here, the viewer gets JPEG). */
  let setup: Promise<{ ff: string; enc: VideoEncoder } | undefined> | undefined;
  const videoSetup = () =>
    (setup ??= (async () => {
      const ff = await findFfmpeg(s.paths.engines);
      return ff ? { ff, enc: await new EncoderPicker(ffmpegExec(ff)).pick(s.config.videoEncoder) } : undefined;
    })().catch(() => undefined));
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
    let view = { w: 1280, d: undefined as string | undefined, active: true, video: false };
    let open = true;
    let lastTouch = Date.now();
    const ends = (err: unknown) => {
      say({ t: "end", error: (err as Error).message });
      socket.close(4403);
      open = false;
    };
    // H.264 when the phone can decode it and FFmpeg is here: the pictures go through one live encoder (remote-video.ts);
    // when it cannot start or gives no frame, the session goes on with JPEG/PNG as before.
    type Meta = { display: string; key: string; width: number; height: number; dark?: boolean };
    let live: LiveVideo<Meta> | undefined;
    let rate: RateState = { level: 2, up: 0 };
    let videoOff = false;
    const startLive = async () => {
      const v = await videoSetup();
      if (!v || videoOff || !open) return undefined;
      return new LiveVideo<Meta>({
        start: (type, kbps) => spawnFfmpeg(v.ff, streamArgs(v.enc, type, kbps)),
        onFrame: (au, m) => {
          if (socket.readyState !== 1 || socket.bufferedAmount > 1024 * 1024 || rd.privacyOn) return;
          say({ t: "frame", ...m, video: true, keyframe: au.key, ...(au.codec ? { codec: au.codec } : {}) });
          socket.send(au.data);
        },
        onFail: () => {
          // A card encoder that does not work live: x264 once; then give the session JPEG.
          live = undefined;
          if (v.enc !== "libx264") v.enc = "libx264";
          else {
            videoOff = true;
            say({ t: "video-off" });
          }
        },
      });
    };
    // Native capture (docs/REMOTE_CAPTURE.md part 2): when the desktop app found a working addon, one monitor at a time
    // comes as H.264 from the GPU; any trouble gives that picture (and, after three, the session) to the path above.
    const useNative = () => {
      const nl = measureJob.running ? undefined : native.current();
      return nl && (nativeOwner === undefined || nativeOwner === socket) ? nl : undefined;
    };
    /** Sends one native picture when native can serve this view; returns whether a picture or "unchanged" was handled. */
    const nativeStep = (): boolean => {
      const nl = useNative();
      if (!nl || !view.video || videoOff || view.d === "all") return false;
      const t = rd.nativeTarget(token, view.d);
      if (!t) return false;
      nl.setBitrate(BITRATE_STEPS[rate.level]!);
      const u = nl.next(t.list, t.display, 60);
      if (u === undefined) return false;
      nativeOwner = socket;
      if (u === null) return true;
      if (socket.readyState === 1 && socket.bufferedAmount <= 1024 * 1024 && !rd.privacyOn) {
        say({ t: "frame", display: t.display, key: t.key, width: u.width, height: u.height, video: true, keyframe: u.key, ...(u.codec ? { codec: u.codec } : {}) });
        socket.send(u.data);
        meter.record(Date.now(), 0, u.data.length);
      }
      return true;
    };
    let captureFailed = false;
    /** Ends the pause between capture tries at once (set only during that pause). */
    let retryNow: (() => void) | undefined;
    /** Ends the privacy pause at once (set only during that pause). */
    let privacyWake: (() => void) | undefined;
    // The privacy switch (from any viewer or the computer): on stops the encoders now, so not one more picture leaves.
    const onPrivacy = (on: boolean) => {
      if (on) {
        live?.close();
        live = undefined;
        if (nativeOwner === socket) {
          nativeOwner = undefined;
          native.peek()?.close();
        }
      }
      say({ t: "privacy", on });
      privacyWake?.();
      retryNow?.();
    };
    privacyListeners.add(onPrivacy);
    if (rd.privacyOn) say({ t: "privacy", on: true });
    const meter = new CaptureMeter();
    // Pictures, one at a time (the next only after the last was sent and the phone's link has room).
    void (async () => {
      while (open && socket.readyState === 1) {
        const started = Date.now();
        if (rd.privacyOn) {
          // Privacy: nothing is captured; wait for the switch (or check again in a second, e.g. the session ended).
          await new Promise<void>((r) => {
            const t = setTimeout(r, 1000);
            privacyWake = () => {
              clearTimeout(t);
              r();
            };
          });
          privacyWake = undefined;
          continue;
        }
        try {
          if (socket.bufferedAmount < 512 * 1024 && nativeStep()) {
            // Native waits for a changed screen itself (60 ms), so only a short pause here.
            captureFailed = false;
            await new Promise((r) => setTimeout(r, 4));
            continue;
          } else if (socket.bufferedAmount < 512 * 1024) {
            const f = await rd.frame(token, view.w, view.d);
            if (!open) return;
            // Privacy came on while this picture was taken: it is dropped, never sent.
            if (rd.privacyOn) continue;
            const meta: Meta = { display: f.display, key: f.key, width: f.width, height: f.height, ...(f.dark ? { dark: true } : {}) };
            captureFailed = false;
            if (view.video && !videoOff) live ??= await startLive();
            if (live) live.setBitrate(BITRATE_STEPS[rate.level]!);
            if (live && view.video && !videoOff) live.feed(f.image, f.type === "image/png" ? "image/png" : "image/jpeg", f.width, f.height, meta);
            else {
              say({ t: "frame", ...meta });
              socket.send(f.image);
              meter.record(Date.now(), Date.now() - started, f.image.length);
            }
          }
        } catch (err) {
          if (!(err instanceof CaptureError)) return ends(err);
          if (err.reason === "privacy") continue;
          // Nothing to capture (monitors off or none attached): say so once, then try again every 3 s ("Retry now" sooner).
          if (!captureFailed) say({ t: "no-capture", reason: err.reason, retryMs: CAPTURE_RETRY_MS });
          captureFailed = true;
          await new Promise<void>((r) => {
            const t = setTimeout(r, CAPTURE_RETRY_MS);
            retryNow = () => {
              clearTimeout(t);
              r();
            };
          });
          retryNow = undefined;
          continue;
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
      // stats: the JPEG path's frame time, fps, bandwidth and CPU (the baseline for native capture, docs/REMOTE_CAPTURE.md).
      if (m.t === "ping") return void say({ t: "pong", n: m.n, stats: meter.summary() });
      if (m.t === "keyframe") return nativeOwner === socket ? native.peek()?.keyframe() : live?.keyframe();
      if (m.t === "retry") return retryNow?.();
      if (m.t === "privacy") return void rd.privacy(m.on);
      if (m.t === "view") {
        view = { w: Math.min(1920, Math.max(320, Math.round(m.w ?? view.w))), d: m.d ?? view.d, active: m.active === true, video: m.video ?? view.video };
        if (m.rtt !== undefined) rate = stepBitrate(rate, m.rtt);
        return;
      }
      const last = queue[queue.length - 1];
      if (m.input.kind === "move" && last?.input.kind === "move") queue[queue.length - 1] = m;
      else if (queue.length < 200) queue.push(m);
      void pump();
    });
    socket.on("close", () => {
      open = false;
      privacyListeners.delete(onPrivacy);
      privacyWake?.();
      live?.close();
      if (nativeOwner === socket) {
        nativeOwner = undefined;
        native.peek()?.close();
      }
      void rd.release();
    });
  });
}
