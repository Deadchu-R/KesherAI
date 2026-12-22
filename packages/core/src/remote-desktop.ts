/**
 * Controlling this computer from the phone (asked for: "like Google Remote Desktop"). The person sees the screen as
 * pictures and taps, types and scrolls; it goes through KesherAI's own screen and input code (computer.ts).
 *
 * Safety, like Chrome Remote Desktop's PIN: off until switched on ON THE COMPUTER, where a PIN of 6+ digits is set
 * (kept only as a salted scrypt hash). A session needs the PIN; five wrong PINs lock it for 10 minutes. One session at
 * a time, ended after 15 idle minutes, from the computer (its banner), or by switching it off. The computer's
 * window shows a banner while a session is on. This is the person themselves, so no app is off limits here (unlike
 * the model's computer control).
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { screenControl, type Backend } from "./computer.js";
import { GoogleGate, type LinkedGoogle } from "./remote-google.js";
import { displayAt, pictureToDesktop, placeWindow, resolveDefaultMonitor, topologyKey, type DisplayInfo, type DisplaySource } from "./displays.js";

/** What is kept in the config. */
export interface RemoteDesktopSettings {
  enabled: boolean;
  /** The monitor the phone shows first: a monitor id, "primary" or "all" (default "primary"). */
  defaultMonitor?: string;
  /** "salt:hash" (scrypt), never the PIN. */
  pinHash?: string;
  /** Phones allowed for good by the owner ("Always"): a hash of each phone's own id, its name, when. */
  trusted?: Array<{ id: string; name: string; at: string }>;
  /**
   * The linked Google account (only its id and an email hash). While it is set, a session needs that account's sign-in
   * AND the PIN; the approval-on-the-computer way is off.
   */
  google?: LinkedGoogle;
  /** Hashes of phones that signed in before (a new one makes the owner's phone get a notice). */
  seen?: string[];
}

/** A phone's own id as kept (never the id itself). */
export function deviceHash(id: string): string {
  return createHash("sha256").update(`kesher-remote:${id}`).digest("hex").slice(0, 32);
}

/** Makes the kept form of a PIN. */
export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
}

/** Whether a PIN matches its kept form (in constant time). */
export function pinMatches(pin: string, kept: string | undefined): boolean {
  if (!kept) return false;
  const [salt, hash] = kept.split(":");
  if (!salt || !hash) return false;
  const got = scryptSync(pin, salt, 32);
  const want = Buffer.from(hash, "hex");
  return want.length === got.length && timingSafeEqual(got, want);
}

/**
 * Which monitor a point was taken on, and the picture's size there (several monitors). Without it the point is on
 * the last whole-desktop picture.
 */
export interface OnDisplay {
  /** The monitor's id (`DisplayInfo.id`). */
  d?: string;
  /** The picture's width and height the point was taken on. */
  pw?: number;
  ph?: number;
}

/** One input from the phone, in the picture's pixels. */
export type RemoteInput =
  | ({ kind: "click" | "double" | "right"; x: number; y: number } & OnDisplay)
  | ({ kind: "move"; x: number; y: number } & OnDisplay)
  | ({ kind: "drag"; x: number; y: number; x2: number; y2: number } & OnDisplay)
  | ({ kind: "down" | "up"; x: number; y: number } & OnDisplay)
  | ({ kind: "scroll"; x: number; y: number; amount: number } & OnDisplay)
  | { kind: "type"; text: string }
  | { kind: "key"; combo: string };

const IDLE_MS = 15 * 60_000;
/** How long the "screens are off / no monitor" mark of the last picture stays in `status()` (the viewer asks every few seconds). */
export const SCREENS_FRESH_MS = 15_000;

/**
 * The screen could not be captured, though the session is fine: `no-display` when no monitor is on or attached,
 * `failed` for any other refusal. The live view tells the phone and tries again instead of ending the session.
 */
export class CaptureError extends Error {
  /**
   * @param reason - `no-display` (no monitor on or attached), `failed`, or `privacy` (the one-tap switch is on: nothing
   *   is taken on purpose, and this is not an error the phone retries).
   * @param message - The system's own message.
   */
  constructor(readonly reason: "no-display" | "failed" | "privacy", message: string) {
    super(message);
    this.name = "CaptureError";
  }
}

/** The remote session: PIN check, pictures, input. */
export class RemoteDesktop {
  private session: { token: string; at: number; started: number; device: string; display?: string; sub?: string; screens?: { state: "off" | "none"; at: number }; privacy?: number } | undefined;
  /** Google sign-ins in progress and their tickets (remote-google.ts). */
  readonly gate = new GoogleGate();
  /** How many times in a row the PIN lock came on (each lock lasts twice as long, up to 6 hours). */
  private rounds = 0;
  private wrong = 0;
  private lockedUntil = 0;
  /** Phones asking for control without the PIN, until the owner answers (5 minutes). */
  private requests = new Map<string, { code: string; device: string; deviceId: string; at: number; state: "waiting" | "approved" | "denied"; token?: string }>();
  /** The left button is held down by a live drag (so it is let go when the session or the link ends); `from` is where it went down. */
  private held: { from: [number, number] } | undefined;
  /** How the last whole-desktop picture maps to the desktop (scale = picture pixels per desktop unit). */
  private map = { scale: 1, left: 0, top: 0 };

  /**
   * @param settings - The config's settings (read each time).
   * @param be - The screen and input (the real one; a test gives its own).
   * @param screens - The monitors, from the desktop app (absent without it: the whole desktop as one picture).
   */
  constructor(private settings: () => RemoteDesktopSettings, private be: () => Backend = screenControl, private screens: () => DisplaySource | undefined = () => undefined, private hooks: { privacy?: (on: boolean) => void } = {}) {}

  /**
   * For the computer's banner, Settings and the chat card; `display` is the monitor the phone is on ("all" or absent:
   * all). `screens` is set while a session's last picture was black (`off`: the monitors sleep) or found no monitor
   * (`none`), and only for `SCREENS_FRESH_MS` after that picture, so a viewer that stopped watching never leaves it.
   */
  status(): { enabled: boolean; hasPin: boolean; active: boolean; since?: string; device?: string; display?: string; screens?: "off" | "none"; locked: boolean; google: boolean; privacy?: boolean } {
    this.expire();
    const s = this.settings();
    const on = this.session;
    const screens = on?.screens && Date.now() - on.screens.at < SCREENS_FRESH_MS ? on.screens.state : undefined;
    return { enabled: s.enabled, hasPin: !!s.pinHash, google: !!s.google, active: !!on, ...(on ? { since: new Date(on.started).toISOString(), device: on.device, ...(on.display ? { display: on.display } : {}), ...(screens ? { screens } : {}) } : {}), locked: Date.now() < this.lockedUntil, ...(this.privacyOn ? { privacy: true } : {}) };
  }

  /**
   * The one-tap privacy switch (the computer's bar, the viewer). While it is on, no picture of the screen is taken and
   * none is sent: the live loop stops calling `frame` or the native target, and a still picture throws `CaptureError("privacy")`.
   * The session, the mouse and the keyboard keep working, so the owner can carry on without showing anything.
   *
   * @param on - Whether to switch privacy on or off.
   * @returns Whether privacy is on now.
   */
  privacy(on: boolean): boolean {
    if (!this.session) return false;
    if (on) {
      this.session.privacy = Date.now();
      this.hooks.privacy?.(true);
    } else {
      delete this.session.privacy;
      this.hooks.privacy?.(false);
    }
    return this.privacyOn;
  }

  /** Whether the screen must not be captured right now (the privacy switch is on). */
  get privacyOn(): boolean {
    return !!this.session?.privacy;
  }

  /** Notes what the last picture showed: black (`off`), no monitor (`none`) or a lit picture (clears it). */
  private noteScreens(state: "off" | "none" | undefined) {
    if (!this.session) return;
    this.session.screens = state ? { state, at: Date.now() } : undefined;
  }

  private expire() {
    const s = this.session;
    // Idle, switched off, or the linked Google account changed or was removed: the session ends.
    if (s && (Date.now() - s.at > IDLE_MS || !this.settings().enabled || (s.sub ?? undefined) !== this.settings().google?.sub)) this.session = undefined;
  }

  /**
   * Starts a session (ending any other). With a linked Google account the phone must also hold a ticket it earned by
   * signing in with that account (`google/signin`); the PIN is checked after that, with the lockout.
   *
   * @param ticket - The Google sign-in ticket (needed while an account is linked).
   * @param deviceId - The phone's own id the ticket was earned on.
   * @returns The session's token, or throws why not.
   */
  start(pin: string, device: string, ticket?: string, deviceId?: string): string {
    const s = this.settings();
    if (!s.enabled || !s.pinHash) throw new Error("Remote control is off. Switch it on and set a PIN on the computer (the menu → Remote control).");
    if (Date.now() < this.lockedUntil) throw new Error("Too many wrong PINs: try again in a few minutes.");
    const sub = s.google?.sub;
    if (sub && !(ticket && deviceId && this.gate.valid(ticket, sub, deviceHash(deviceId)))) throw new Error("Sign in with the Google account linked to this computer first.");
    if (!pinMatches(String(pin), s.pinHash)) {
      if (++this.wrong >= 5) {
        this.wrong = 0;
        // 10 minutes, then 20, 40... (up to 6 hours) while the guessing goes on.
        this.lockedUntil = Date.now() + Math.min(6 * 3_600_000, 10 * 60_000 * 2 ** this.rounds++);
      }
      throw new Error("Wrong PIN.");
    }
    this.wrong = 0;
    this.rounds = 0;
    if (ticket) this.gate.spend(ticket);
    return this.open(device, sub);
  }

  private open(device: string, sub?: string): string {
    const token = randomBytes(24).toString("hex");
    this.session = { token, at: Date.now(), started: Date.now(), device: device.slice(0, 60) || "phone", ...(sub ? { sub } : {}) };
    return token;
  }

  /**
   * A phone asks for control without the PIN: a phone the owner allowed for good starts at once; any other waits for
   * the owner's answer (on the computer, or the Approve buttons on the owner's phone).
   *
   * @param deviceId - The phone's own random id (kept only as a hash).
   * @returns The request's id and, for the owner's buttons, its one-time code; or a token right away.
   */
  request(device: string, deviceId: string): { id: string; code?: string; token?: string } {
    const s = this.settings();
    if (!s.enabled) throw new Error("Remote control is off on that computer.");
    if (s.google) throw new Error("This computer needs your Google account and the PIN. Sign in with Google.");
    if (!/^[\w-]{16,80}$/.test(deviceId)) throw new Error("Unknown phone.");
    const id = randomBytes(12).toString("hex");
    if ((s.trusted ?? []).some((t) => t.id === deviceHash(deviceId))) return { id, token: this.open(device) };
    for (const [k, v] of this.requests) if (Date.now() - v.at > 5 * 60_000) this.requests.delete(k);
    if (this.requests.size >= 5) throw new Error("Too many requests waiting.");
    const code = randomBytes(16).toString("hex");
    this.requests.set(id, { code, device: device.slice(0, 60) || "phone", deviceId, at: Date.now(), state: "waiting" });
    return { id, code };
  }

  /** The requests waiting for the owner (for the computer's screen). */
  waiting(): Array<{ code: string; device: string; at: string }> {
    return [...this.requests.values()].filter((r) => r.state === "waiting" && Date.now() - r.at < 5 * 60_000).map((r) => ({ code: r.code, device: r.device, at: new Date(r.at).toISOString() }));
  }

  /**
   * The owner's answer. "always" keeps the phone (as a hash) so it needs no approval next time.
   *
   * @returns The phone to keep for good, when "always"; false when the code is unknown or too old.
   */
  decide(code: string, d: "once" | "always" | "deny"): false | { keep?: { id: string; name: string; at: string } } {
    if (this.settings().google) return false;
    const r = [...this.requests.values()].find((x) => x.code === code && x.state === "waiting" && Date.now() - x.at < 5 * 60_000);
    if (!r) return false;
    if (d === "deny") {
      r.state = "denied";
      return {};
    }
    r.state = "approved";
    r.token = this.open(r.device);
    return d === "always" ? { keep: { id: deviceHash(r.deviceId), name: r.device, at: new Date().toISOString() } } : {};
  }

  /** The phone asks how its request went (its own id must match). */
  poll(id: string, deviceId: string): { state: "waiting" | "approved" | "denied" | "gone"; token?: string } {
    const r = this.requests.get(id);
    if (!r || r.deviceId !== deviceId || Date.now() - r.at > 5 * 60_000) return { state: "gone" };
    if (r.state !== "waiting") this.requests.delete(id);
    return { state: r.state, ...(r.token ? { token: r.token } : {}) };
  }

  /** Ends the session (from the computer's banner, the phone, or Settings). */
  end(): void {
    this.session = undefined;
    void this.release();
  }

  /** Lets go of the mouse button when a live drag was left hanging (the phone's link dropped, the session ended). */
  async release(): Promise<void> {
    if (!this.held) return;
    this.held = undefined;
    await this.be().mouseUp?.().catch(() => undefined);
  }

  /**
   * Checks the session's token. Only real input counts as activity (`touch`): pictures and the monitor list do not
   * keep a session alive, so a phone left open on the viewer still ends after 15 idle minutes.
   */
  private check(token: string, touch = false) {
    this.expire();
    const s = this.session;
    if (!s || token.length !== s.token.length || !timingSafeEqual(Buffer.from(token), Buffer.from(s.token))) throw new Error("The session ended. Enter the PIN again.");
    if (touch) s.at = Date.now();
  }

  /** The monitors now (empty without the desktop app). */
  private monitors(): DisplayInfo[] {
    try {
      return this.screens()?.list() ?? [];
    } catch {
      return [];
    }
  }

  /**
   * The monitors, for the phone's picker. `key` changes when a monitor is added, removed or moved (each picture
   * carries it too, so the phone asks again).
   */
  displays(token: string): { key: string; default: string; displays: Array<{ id: string; index: number; label: string; x: number; y: number; width: number; height: number; scaleFactor: number; primary: boolean }> } {
    this.check(token);
    const list = this.monitors();
    return { key: topologyKey(list), default: resolveDefaultMonitor(list, this.settings().defaultMonitor), displays: list.map((d) => ({ id: d.id, index: d.index, label: d.label, ...d.bounds, scaleFactor: d.scaleFactor, primary: d.primary })) };
  }

  /** Small pictures of every monitor (160 px wide), for the picker. */
  async thumbs(token: string): Promise<Array<{ id: string; src: string }>> {
    this.check(token);
    const src = this.screens();
    if (!src || this.privacyOn || this.monitors().length < 2) return [];
    const shots = await src.capture(160);
    return shots.map((t) => ({ id: t.id, src: `data:${t.type};base64,${t.image.toString("base64")}` }));
  }

  /**
   * A picture of the screen, at most `maxWidth` wide: one monitor (`display` = its id), or the whole desktop
   * ("all", or no monitor list). A monitor that is gone falls back to the main one; `display` says which was taken.
   * Pictures are never kept or written anywhere.
   */
  async frame(token: string, maxWidth: number, display?: string): Promise<{ image: Buffer; type: string; width: number; height: number; display: string; key: string; dark?: boolean }> {
    this.check(token);
    // The privacy switch is on: nothing is taken, before any capture call.
    if (this.privacyOn) throw new CaptureError("privacy", "Privacy is on: the screen is not shared.");
    const w = Math.min(1920, Math.max(320, Math.round(maxWidth) || 1280));
    const list = this.monitors();
    const key = topologyKey(list);
    const src = this.screens();
    src?.viewing?.();
    if (src && list.length && display !== "all") {
      const d = list.find((x) => x.id === display) ?? list.find((x) => x.primary) ?? list[0]!;
      const [shot] = await src.capture(w, [d.id]).catch(() => []);
      if (shot) {
        this.session!.display = d.id;
        this.noteScreens(shot.dark ? "off" : undefined);
        return { image: shot.image, type: shot.type, width: shot.width, height: shot.height, display: d.id, key, ...(shot.dark ? { dark: true } : {}) };
      }
    }
    let shot: Awaited<ReturnType<Backend["screenshot"]>>;
    try {
      shot = await this.be().screenshot(w);
    } catch (err) {
      // No monitor on or attached (or the capture is refused): the session stays; the phone says why and tries again.
      if (!list.length) this.noteScreens("none");
      throw new CaptureError(list.length ? "failed" : "no-display", (err as Error).message);
    }
    this.noteScreens(undefined);
    this.map = { scale: shot.scale || 1, left: shot.left ?? 0, top: shot.top ?? 0 };
    if (this.session) this.session.display = "all";
    return { image: shot.png, type: "image/png", width: shot.width, height: shot.height, display: "all", key };
  }

  /**
   * For the native capture path (native-live.ts), which makes its own pictures: checks the session, keeps the monitors
   * awake, and records which monitor is shown (so taps map to it) like {@link frame} does.
   *
   * @param display - The monitor wanted (`"all"` or none: the native path is not used, it only does one monitor).
   * @returns The monitors, their topology key and the monitor shown; undefined when native cannot serve this view.
   */
  nativeTarget(token: string, display?: string): { list: DisplayInfo[]; key: string; display: string } | undefined {
    this.check(token);
    if (this.privacyOn) return undefined;
    const list = this.monitors();
    const src = this.screens();
    if (!src || !list.length || display === "all") return undefined;
    src.viewing?.();
    const d = list.find((x) => x.id === display) ?? list.find((x) => x.primary) ?? list[0]!;
    this.session!.display = d.id;
    this.noteScreens(undefined);
    return { list, key: topologyKey(list), display: d.id };
  }

  /**
   * For the capture measurement (capture-measure.ts), which runs with no phone connected: the monitors and a way to take
   * one JPEG picture of a monitor and report its size. Nothing is sent or kept; the picture is dropped at once.
   *
   * @returns undefined without the desktop app's screens.
   */
  measureSource(): { list: DisplayInfo[]; shot: (id: string, width: number) => Promise<number> } | undefined {
    const src = this.screens();
    const list = this.monitors();
    if (!src || !list.length) return undefined;
    return {
      list,
      shot: async (id, width) => {
        const [shot] = await src.capture(width, [id]);
        if (!shot) throw new Error("no picture");
        return shot.image.length;
      },
    };
  }

  /**
   * Wakes the monitors when the picture is black (they went to sleep): moves the mouse onto the spot where it already
   * is, which counts as input to the system, as a touch on a real mouse would. It cannot unlock a locked computer.
   *
   * @returns false when the cursor could not be read (nothing was done).
   */
  async wake(token: string): Promise<boolean> {
    this.check(token, true);
    this.screens()?.viewing?.();
    const be = this.be();
    const at = await be.cursor?.().catch(() => undefined);
    if (!at) return false;
    await be.move(at[0], at[1]);
    return true;
  }

  /**
   * Carries out one tap, key or scroll (picture pixels to the desktop's).
   *
   * @returns false when the point is on a monitor that is not connected any more (nothing is done: a tap must
   *   never land somewhere else).
   */
  async input(token: string, i: RemoteInput): Promise<boolean> {
    this.check(token, true);
    const be = this.be();
    const on = "d" in i && i.d && i.d !== "all" ? this.monitors().find((d) => d.id === i.d) : undefined;
    if ("d" in i && i.d && i.d !== "all" && !on) return false;
    // On a monitor: its share of the picture to its place on the desktop. On the whole desktop: the last picture's
    // scale (picture pixels per desktop unit) and where it starts.
    const px = (x: number, y: number): [number, number] =>
      on ? pictureToDesktop(on.input, Number((i as OnDisplay).pw) || 0, Number((i as OnDisplay).ph) || 0, x, y) : [this.map.left + x / this.map.scale, this.map.top + y / this.map.scale];
    switch (i.kind) {
      case "click":
      case "double":
      case "right": {
        const [x, y] = px(i.x, i.y);
        await be.click(x, y, i.kind === "right" ? "right" : "left", i.kind === "double");
        return true;
      }
      case "move": {
        const [x, y] = px(i.x, i.y);
        await be.move(x, y);
        return true;
      }
      case "drag": {
        // The trackpad's long-press drag: pressed at (x, y), let go at (x2, y2).
        if (!be.drag) return false;
        const [x, y] = px(i.x, i.y);
        const [x2, y2] = px(i.x2, i.y2);
        await be.drag(x, y, x2, y2);
        return true;
      }
      case "down": {
        // A live drag: the button goes down here and stays until "up". Without a held button (macOS, Linux) the press is
        // remembered and the whole drag is made on "up".
        const [x, y] = px(i.x, i.y);
        if (this.held) return true;
        this.held = { from: [x, y] };
        if (be.mouseDown) {
          await be.move(x, y);
          await be.mouseDown();
        }
        return true;
      }
      case "up": {
        const [x, y] = px(i.x, i.y);
        const h = this.held;
        if (!h) return true;
        this.held = undefined;
        if (be.mouseUp) {
          await be.move(x, y);
          await be.mouseUp();
        } else await be.drag?.(h.from[0], h.from[1], x, y);
        return true;
      }
      case "scroll": {
        const [x, y] = px(i.x, i.y);
        await be.scroll(x, y, Math.max(-20, Math.min(20, Math.round(i.amount))));
        return true;
      }
      case "type":
        await be.type(String(i.text).slice(0, 500));
        return true;
      case "key":
        if (!/^[\w+ -]{1,40}$/.test(i.combo)) throw new Error("Unknown key.");
        await be.key(i.combo);
        return true;
    }
  }

  /**
   * Brings the window in front on the computer to a monitor ("pull the focused window here"): the same size in the
   * monitor's middle (a maximized one is maximized there). Nothing else is touched, and nothing is done for the desktop
   * or the taskbar.
   *
   * @param display - The monitor's id.
   * @returns "moved", "here" (already on that monitor), "no-window", "no-monitor" (gone or unknown) or "unsupported".
   */
  async pullWindow(token: string, display: string): Promise<"moved" | "here" | "no-window" | "no-monitor" | "unsupported"> {
    this.check(token, true);
    const to = this.monitors().find((d) => d.id === display);
    if (!to) return "no-monitor";
    const be = this.be();
    if (!be.foregroundRect || !be.placeForeground) return "unsupported";
    const fg = await be.foregroundRect().catch(() => undefined);
    if (!fg) return "no-window";
    const at = placeWindow(fg.rect, to.input, fg.maximized);
    if (!at) return "here";
    return (await be.placeForeground(at, fg.maximized).catch(() => false)) ? "moved" : "no-window";
  }

  /**
   * The monitor the mouse cursor is on, for "follow the cursor" (the phone asks every second or so while it is on).
   *
   * @returns The monitor's id, or undefined when it cannot be read or the cursor is between monitors.
   */
  async cursorDisplay(token: string): Promise<string | undefined> {
    this.check(token);
    const be = this.be();
    const at = await be.cursor?.().catch(() => undefined);
    return at ? displayAt(this.monitors(), at[0], at[1])?.id : undefined;
  }
}
