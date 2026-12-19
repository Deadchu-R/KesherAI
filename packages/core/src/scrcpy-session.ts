import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import net from "node:net";
import type { Duplex } from "node:stream";

/**
 * scrcpy-server v5.1 session manager: pushes the server JAR to the phone,
 * starts it over an `adb forward` tunnel, reads the H.264 video and Opus
 * audio streams, writes binary control messages (touch, key, text, scroll,
 * clipboard, UHID) and cleans everything up when the session stops.
 */

/** The scrcpy-server version this manager speaks (the server checks it). */
export const SCRCPY_VERSION = "5.1";
/** Where the server JAR goes on the phone. */
export const DEVICE_JAR_PATH = "/data/local/tmp/scrcpy-server.jar";

/** Codec ids as the server sends them (4 ASCII bytes, big-endian). */
export const CODEC_H264 = 0x68323634; // "h264"
export const CODEC_OPUS = 0x6f707573; // "opus"

/** Control message types (PC -> phone). */
export const ControlType = {
  INJECT_KEYCODE: 0,
  INJECT_TEXT: 1,
  INJECT_TOUCH_EVENT: 2,
  INJECT_SCROLL_EVENT: 3,
  BACK_OR_SCREEN_ON: 4,
  EXPAND_NOTIFICATION_PANEL: 5,
  EXPAND_SETTINGS_PANEL: 6,
  COLLAPSE_PANELS: 7,
  GET_CLIPBOARD: 8,
  SET_CLIPBOARD: 9,
  SET_DISPLAY_POWER: 10,
  ROTATE_DEVICE: 11,
  UHID_CREATE: 12,
  UHID_INPUT: 13,
  UHID_DESTROY: 14,
  OPEN_HARD_KEYBOARD_SETTINGS: 15,
  START_APP: 16,
  RESET_VIDEO: 17,
} as const;

/** Device message types (phone -> PC). */
export const DeviceMessageType = {
  CLIPBOARD: 0,
  ACK_CLIPBOARD: 1,
  UHID_OUTPUT: 2,
} as const;

/** Android MotionEvent / KeyEvent actions used by the controls. */
export const Action = { DOWN: 0, UP: 1, MOVE: 2 } as const;

/** Longest text the server accepts in one INJECT_TEXT message. */
export const MAX_INJECT_TEXT = 300;
/** Longest clipboard text the server accepts (bytes). */
export const MAX_CLIPBOARD = (1 << 18) - 14;

/** Pointer id scrcpy uses for a mouse (not a finger). */
export const POINTER_ID_MOUSE = -1n;

/** A screen position plus the screen size it was measured on. */
export interface Position {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One touch event. */
export interface TouchEvent {
  action: number;
  pointerId: bigint;
  position: Position;
  /** 0..1 */
  pressure: number;
  actionButton?: number;
  buttons?: number;
}

/** One key event (Android keycode). */
export interface KeyEvent {
  action: number;
  keycode: number;
  repeat?: number;
  metaState?: number;
}

/** One scroll event; hScroll/vScroll are in -16..16 (scrcpy's range). */
export interface ScrollEvent {
  position: Position;
  hScroll: number;
  vScroll: number;
  buttons?: number;
}

/** A virtual HID device (keyboard, mouse, gamepad) to create on the phone. */
export interface UhidDevice {
  id: number;
  vendorId?: number;
  productId?: number;
  name?: string;
  reportDescriptor: Uint8Array;
}

/** A message that came back from the phone on the control socket. */
export type DeviceMessage =
  | { type: "clipboard"; text: string }
  | { type: "ackClipboard"; sequence: bigint }
  | { type: "uhidOutput"; id: number; data: Buffer };

/** One media packet (video or audio). */
export interface MediaPacket {
  /** Codec config (SPS/PPS, Opus header), not a frame. */
  config: boolean;
  keyFrame: boolean;
  /** Presentation time in microseconds; undefined for config packets. */
  pts?: bigint;
  data: Buffer;
}

// ---------------------------------------------------------------------------
// Serializers (pure)
// ---------------------------------------------------------------------------

function clampU16(n: number): number {
  return Math.max(0, Math.min(0xffff, Math.round(n)));
}

/** Converts a float in [0, 1] to scrcpy's unsigned 16-bit fixed point. */
export function toU16FixedPoint(f: number): number {
  const v = Math.max(0, Math.min(1, f));
  return v >= 1 ? 0xffff : Math.round(v * 0x10000) & 0xffff;
}

/** Converts a float in [-1, 1] to scrcpy's signed 16-bit fixed point. */
export function toI16FixedPoint(f: number): number {
  const v = Math.max(-1, Math.min(1, f));
  if (v >= 1) return 0x7fff;
  if (v <= -1) return -0x8000;
  return Math.round(v * 0x8000);
}

function writePosition(buf: Buffer, offset: number, p: Position): number {
  buf.writeInt32BE(Math.round(p.x), offset);
  buf.writeInt32BE(Math.round(p.y), offset + 4);
  buf.writeUInt16BE(clampU16(p.width), offset + 8);
  buf.writeUInt16BE(clampU16(p.height), offset + 10);
  return offset + 12;
}

/** Cuts a string to at most `max` UTF-8 bytes without splitting a character. */
export function utf8Truncate(text: string, max: number): Buffer {
  const b = Buffer.from(text, "utf8");
  if (b.length <= max) return b;
  let end = max;
  // Step back over continuation bytes (10xxxxxx) so a character stays whole.
  while (end > 0 && ((b[end] ?? 0) & 0xc0) === 0x80) end--;
  return b.subarray(0, end);
}

/** INJECT_KEYCODE: type, action, keycode, repeat, metastate (14 bytes). */
export function serializeKey(e: KeyEvent): Buffer {
  const b = Buffer.alloc(14);
  b.writeUInt8(ControlType.INJECT_KEYCODE, 0);
  b.writeUInt8(e.action, 1);
  b.writeUInt32BE(e.keycode >>> 0, 2);
  b.writeUInt32BE((e.repeat ?? 0) >>> 0, 6);
  b.writeUInt32BE((e.metaState ?? 0) >>> 0, 10);
  return b;
}

/** INJECT_TEXT: type, u32 length, UTF-8 text (cut to 300 bytes). */
export function serializeText(text: string): Buffer {
  const t = utf8Truncate(text, MAX_INJECT_TEXT);
  const b = Buffer.alloc(5 + t.length);
  b.writeUInt8(ControlType.INJECT_TEXT, 0);
  b.writeUInt32BE(t.length, 1);
  t.copy(b, 5);
  return b;
}

/** INJECT_TOUCH_EVENT: 32 bytes. */
export function serializeTouch(e: TouchEvent): Buffer {
  const b = Buffer.alloc(32);
  b.writeUInt8(ControlType.INJECT_TOUCH_EVENT, 0);
  b.writeUInt8(e.action, 1);
  b.writeBigInt64BE(e.pointerId, 2);
  let o = writePosition(b, 10, e.position);
  b.writeUInt16BE(toU16FixedPoint(e.pressure), o);
  o += 2;
  b.writeUInt32BE((e.actionButton ?? 0) >>> 0, o);
  b.writeUInt32BE((e.buttons ?? 0) >>> 0, o + 4);
  return b;
}

/** INJECT_SCROLL_EVENT: 21 bytes; scroll values are divided by 16 into [-1, 1]. */
export function serializeScroll(e: ScrollEvent): Buffer {
  const b = Buffer.alloc(21);
  b.writeUInt8(ControlType.INJECT_SCROLL_EVENT, 0);
  const o = writePosition(b, 1, e.position);
  b.writeInt16BE(toI16FixedPoint(e.hScroll / 16), o);
  b.writeInt16BE(toI16FixedPoint(e.vScroll / 16), o + 2);
  b.writeUInt32BE((e.buttons ?? 0) >>> 0, o + 4);
  return b;
}

/** BACK_OR_SCREEN_ON: type, action. */
export function serializeBackOrScreenOn(action: number): Buffer {
  return Buffer.from([ControlType.BACK_OR_SCREEN_ON, action]);
}

/** GET_CLIPBOARD: type, copy key (0 none, 1 copy, 2 cut). */
export function serializeGetClipboard(copyKey = 0): Buffer {
  return Buffer.from([ControlType.GET_CLIPBOARD, copyKey]);
}

/** SET_CLIPBOARD: type, u64 sequence, paste flag, u32 length, UTF-8 text. */
export function serializeSetClipboard(text: string, sequence: bigint, paste = false): Buffer {
  const t = utf8Truncate(text, MAX_CLIPBOARD);
  const b = Buffer.alloc(14 + t.length);
  b.writeUInt8(ControlType.SET_CLIPBOARD, 0);
  b.writeBigUInt64BE(sequence, 1);
  b.writeUInt8(paste ? 1 : 0, 9);
  b.writeUInt32BE(t.length, 10);
  t.copy(b, 14);
  return b;
}

/** SET_DISPLAY_POWER: type, on flag. */
export function serializeSetDisplayPower(on: boolean): Buffer {
  return Buffer.from([ControlType.SET_DISPLAY_POWER, on ? 1 : 0]);
}

/** A control message that is only its type byte (panels, rotate, reset video). */
export function serializeSimple(type: number): Buffer {
  return Buffer.from([type]);
}

/** UHID_CREATE: type, u16 id, u16 vendor, u16 product, u8 name length, name, u16 descriptor length, descriptor. */
export function serializeUhidCreate(d: UhidDevice): Buffer {
  const name = utf8Truncate(d.name ?? "", 127);
  const desc = Buffer.from(d.reportDescriptor);
  if (desc.length > 0xffff) throw new Error("UHID report descriptor is too long");
  const b = Buffer.alloc(1 + 2 + 2 + 2 + 1 + name.length + 2 + desc.length);
  let o = b.writeUInt8(ControlType.UHID_CREATE, 0);
  o = b.writeUInt16BE(d.id, o);
  o = b.writeUInt16BE(d.vendorId ?? 0, o);
  o = b.writeUInt16BE(d.productId ?? 0, o);
  o = b.writeUInt8(name.length, o);
  o += name.copy(b, o);
  o = b.writeUInt16BE(desc.length, o);
  desc.copy(b, o);
  return b;
}

/** UHID_INPUT: type, u16 id, u16 size, HID report bytes. */
export function serializeUhidInput(id: number, data: Uint8Array): Buffer {
  if (data.length > 0xffff) throw new Error("UHID input report is too long");
  const b = Buffer.alloc(5 + data.length);
  b.writeUInt8(ControlType.UHID_INPUT, 0);
  b.writeUInt16BE(id, 1);
  b.writeUInt16BE(data.length, 3);
  Buffer.from(data).copy(b, 5);
  return b;
}

/** UHID_DESTROY: type, u16 id. */
export function serializeUhidDestroy(id: number): Buffer {
  const b = Buffer.alloc(3);
  b.writeUInt8(ControlType.UHID_DESTROY, 0);
  b.writeUInt16BE(id, 1);
  return b;
}

/** START_APP: type, u8 name length, name (a package name, "+" prefix force-stops it first). */
export function serializeStartApp(name: string): Buffer {
  const n = utf8Truncate(name, 255);
  return Buffer.concat([Buffer.from([ControlType.START_APP, n.length]), n]);
}

// ---------------------------------------------------------------------------
// Parsers (pure)
// ---------------------------------------------------------------------------

/**
 * Parses one device message from the start of `buf`.
 * Returns the message and the bytes it used, or undefined when more bytes are needed.
 */
export function parseDeviceMessage(buf: Buffer): { message: DeviceMessage; used: number } | undefined {
  if (buf.length < 1) return undefined;
  const type = buf[0];
  if (type === DeviceMessageType.CLIPBOARD) {
    if (buf.length < 5) return undefined;
    const len = buf.readUInt32BE(1);
    if (buf.length < 5 + len) return undefined;
    return { message: { type: "clipboard", text: buf.toString("utf8", 5, 5 + len) }, used: 5 + len };
  }
  if (type === DeviceMessageType.ACK_CLIPBOARD) {
    if (buf.length < 9) return undefined;
    return { message: { type: "ackClipboard", sequence: buf.readBigUInt64BE(1) }, used: 9 };
  }
  if (type === DeviceMessageType.UHID_OUTPUT) {
    if (buf.length < 5) return undefined;
    const id = buf.readUInt16BE(1);
    const len = buf.readUInt16BE(3);
    if (buf.length < 5 + len) return undefined;
    return { message: { type: "uhidOutput", id, data: Buffer.from(buf.subarray(5, 5 + len)) }, used: 5 + len };
  }
  throw new Error(`Unknown scrcpy device message type ${type}`);
}

const PACKET_FLAG_CONFIG = 1n << 63n;
const PACKET_FLAG_KEY_FRAME = 1n << 62n;
const PACKET_PTS_MASK = PACKET_FLAG_KEY_FRAME - 1n;

/** Parses the 12-byte media packet header: u64 pts+flags, u32 size. */
export function parsePacketHeader(h: Buffer): { config: boolean; keyFrame: boolean; pts?: bigint; size: number } {
  const ptsFlags = h.readBigUInt64BE(0);
  const config = (ptsFlags & PACKET_FLAG_CONFIG) !== 0n;
  return {
    config,
    keyFrame: (ptsFlags & PACKET_FLAG_KEY_FRAME) !== 0n,
    pts: config ? undefined : ptsFlags & PACKET_PTS_MASK,
    size: h.readUInt32BE(8),
  };
}

/** Turns a codec id into its 4-letter name ("h264", "opus"). */
export function codecName(id: number): string {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(id >>> 0, 0);
  return b.toString("latin1");
}

/** Builds the server's command line arguments for one session. */
export function serverArgs(scid: number, o: { video?: boolean; audio?: boolean; control?: boolean; maxSize?: number; videoBitRate?: number } = {}): string[] {
  const args = [
    `CLASSPATH=${DEVICE_JAR_PATH}`,
    "app_process",
    "/",
    "com.genymobile.scrcpy.Server",
    SCRCPY_VERSION,
    `scid=${scidHex(scid)}`,
    "log_level=info",
    "tunnel_forward=true",
    `video=${o.video !== false}`,
    `audio=${o.audio !== false}`,
    `control=${o.control !== false}`,
    "video_codec=h264",
    "audio_codec=opus",
    "send_device_meta=true",
    "send_codec_meta=true",
    "send_frame_meta=true",
    "send_dummy_byte=true",
    "cleanup=true",
  ];
  if (o.maxSize) args.push(`max_size=${Math.round(o.maxSize)}`);
  if (o.videoBitRate) args.push(`video_bit_rate=${Math.round(o.videoBitRate)}`);
  return args;
}

/** The session id as the server wants it: 8 lowercase hex digits. */
export function scidHex(scid: number): string {
  return (scid & 0x7fffffff).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------------------
// Socket reader
// ---------------------------------------------------------------------------

/** Reads exact byte counts from a stream (the scrcpy protocol is length-framed). */
export class ByteReader {
  private chunks: Buffer[] = [];
  private length = 0;
  private waiting?: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void };
  private ended?: Error;

  /** Starts buffering data from `stream`. */
  constructor(stream: Duplex) {
    stream.on("data", (d: Buffer) => {
      this.chunks.push(d);
      this.length += d.length;
      this.flush();
    });
    const end = (e?: Error) => {
      this.ended ??= e ?? new Error("scrcpy socket closed");
      this.flush();
    };
    stream.on("end", () => end());
    stream.on("close", () => end());
    stream.on("error", (e: Error) => end(e));
  }

  /** Resolves with exactly `n` bytes, or rejects when the stream ends first. */
  read(n: number): Promise<Buffer> {
    if (this.waiting) return Promise.reject(new Error("ByteReader: one read at a time"));
    return new Promise((resolve, reject) => {
      this.waiting = { n, resolve, reject };
      this.flush();
    });
  }

  /** Returns whatever is buffered now (for the control socket's message parser). */
  takeAll(): Buffer {
    const b = Buffer.concat(this.chunks, this.length);
    this.chunks = [];
    this.length = 0;
    return b;
  }

  private flush(): void {
    const w = this.waiting;
    if (!w) return;
    if (this.length >= w.n) {
      const all = Buffer.concat(this.chunks, this.length);
      this.chunks = all.length > w.n ? [all.subarray(w.n)] : [];
      this.length = all.length - w.n;
      this.waiting = undefined;
      w.resolve(all.subarray(0, w.n));
    } else if (this.ended) {
      this.waiting = undefined;
      w.reject(this.ended);
    }
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** Result of one adb command. */
export interface AdbResult {
  code: number;
  out: string;
}

/** A running server process (only what the session needs). */
export interface ServerProcess {
  kill(): void;
  on(event: "exit", listener: (code: number | null) => void): unknown;
}

/** What the session needs from the outside world; tests pass fakes. */
export interface ScrcpyDeps {
  /** Runs one adb command (already scoped to the device serial) and waits for it. */
  adb(args: string[]): Promise<AdbResult>;
  /** Starts the long-running `adb shell` that hosts the server. */
  startServer(args: string[]): ServerProcess;
  /** Opens a TCP connection to the forwarded port on localhost. */
  connect(port: number): Promise<Duplex>;
  /** Waits between connection tries. */
  sleep(ms: number): Promise<void>;
}

/** Options for one session. */
export interface ScrcpyOptions {
  /** Path to scrcpy-server v5.1 on this computer. */
  serverJar: string;
  /** Local TCP port for the `adb forward` tunnel. */
  port: number;
  video?: boolean;
  audio?: boolean;
  control?: boolean;
  maxSize?: number;
  videoBitRate?: number;
  /** Session id; random when omitted. */
  scid?: number;
  /** Connection tries while the server starts (default 100, 100 ms apart). */
  connectTries?: number;
}

/** What the phone said when the streams opened. */
export interface SessionInfo {
  deviceName: string;
  video?: { codec: string; width: number; height: number };
  /** undefined when audio is off; "disabled"/"error" when the phone could not capture it. */
  audio?: { codec: string } | "disabled" | "error";
}

/** Runs adb with the device serial (default dependencies). */
export function defaultDeps(adbBin: string, serial: string): ScrcpyDeps {
  return {
    adb: (args) =>
      new Promise((resolve) => {
        execFile(adbBin, ["-s", serial, ...args], { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
          resolve({ code, out: `${stdout}${stderr}` });
        });
      }),
    startServer: (args) => spawn(adbBin, ["-s", serial, "shell", ...args], { stdio: "ignore", windowsHide: true }),
    connect: (port) =>
      new Promise((resolve, reject) => {
        const s = net.connect({ host: "127.0.0.1", port }, () => {
          s.off("error", reject);
          s.setNoDelay(true);
          resolve(s);
        });
        s.once("error", reject);
      }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/**
 * One scrcpy session with one phone.
 *
 * Events: "video" (MediaPacket), "audio" (MediaPacket), "clipboard" (string),
 * "ackClipboard" (bigint), "uhidOutput" ({ id, data }), "error" (Error), "close".
 */
export class ScrcpySession extends EventEmitter {
  readonly scid: number;
  info?: SessionInfo;
  private readonly sockets: Duplex[] = [];
  private control?: Duplex;
  private server?: ServerProcess;
  private forwarded = false;
  private pushed = false;
  private stopped = false;
  private clipboardSequence = 1n;

  /** Prepares a session; nothing runs until start(). */
  constructor(private readonly deps: ScrcpyDeps, private readonly opts: ScrcpyOptions) {
    super();
    this.scid = opts.scid ?? Math.floor(Math.random() * 0x7fffffff);
  }

  /** Pushes the JAR, opens the tunnel, starts the server and connects the streams. Cleans up if any step fails. */
  async start(): Promise<SessionInfo> {
    const o = this.opts;
    try {
      // Marked before the push: a push that fails half-way can leave a partial file to delete.
      this.pushed = true;
      const push = await this.deps.adb(["push", o.serverJar, DEVICE_JAR_PATH]);
      if (push.code !== 0) throw new Error(`adb push of scrcpy-server failed: ${push.out.trim().slice(0, 300)}`);

      const fwd = await this.deps.adb(["forward", `tcp:${o.port}`, `localabstract:scrcpy_${scidHex(this.scid)}`]);
      if (fwd.code !== 0) throw new Error(`adb forward failed: ${fwd.out.trim().slice(0, 300)}`);
      this.forwarded = true;

      this.server = this.deps.startServer(serverArgs(this.scid, o));
      this.server.on("exit", () => {
        if (!this.stopped) void this.stop();
      });

      this.info = await this.connectAll();
      return this.info;
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  /** Connects video, audio and control sockets in the order the server accepts them. */
  private async connectAll(): Promise<SessionInfo> {
    const o = this.opts;
    const wantVideo = o.video !== false;
    const wantAudio = o.audio !== false;
    const wantControl = o.control !== false;
    const kinds = [wantVideo && "video", wantAudio && "audio", wantControl && "control"].filter(Boolean) as string[];
    const firstKind = kinds[0];
    if (!firstKind) throw new Error("scrcpy session needs video, audio or control");

    // The first socket gets a dummy byte once the server really listens; before
    // that, adb accepts and closes at once, so retry until the byte arrives.
    const tries = o.connectTries ?? 100;
    let first: { socket: Duplex; reader: ByteReader } | undefined;
    for (let i = 0; i < tries && !first && !this.stopped; i++) {
      try {
        const socket = await this.deps.connect(o.port);
        const reader = new ByteReader(socket);
        try {
          await reader.read(1);
          first = { socket, reader };
        } catch {
          socket.destroy();
        }
      } catch {
        /* not listening yet */
      }
      if (!first) await this.deps.sleep(100);
    }
    if (!first) throw new Error("scrcpy-server did not answer on the tunnel");
    this.sockets.push(first.socket);

    const conns: Record<string, { socket: Duplex; reader: ByteReader }> = { [firstKind]: first };
    for (const k of kinds.slice(1)) {
      const socket = await this.deps.connect(o.port);
      this.sockets.push(socket);
      conns[k] = { socket, reader: new ByteReader(socket) };
    }

    const meta = await first.reader.read(64);
    const end = meta.indexOf(0);
    const info: SessionInfo = { deviceName: meta.toString("utf8", 0, end < 0 ? 64 : end) };

    if (conns.video) {
      const v = await conns.video.reader.read(12);
      info.video = { codec: codecName(v.readUInt32BE(0)), width: v.readUInt32BE(4), height: v.readUInt32BE(8) };
      void this.pumpMedia("video", conns.video.reader);
    }
    if (conns.audio) {
      const id = (await conns.audio.reader.read(4)).readUInt32BE(0);
      if (id === 0) info.audio = "disabled";
      else if (id === 1) info.audio = "error";
      else {
        info.audio = { codec: codecName(id) };
        void this.pumpMedia("audio", conns.audio.reader);
      }
    }
    if (conns.control) {
      this.control = conns.control.socket;
      this.pumpDeviceMessages(conns.control.socket, conns.control.reader);
    }
    return info;
  }

  private async pumpMedia(kind: "video" | "audio", reader: ByteReader): Promise<void> {
    try {
      while (!this.stopped) {
        const h = parsePacketHeader(await reader.read(12));
        const data = await reader.read(h.size);
        const packet: MediaPacket = { config: h.config, keyFrame: h.keyFrame, pts: h.pts, data };
        this.emit(kind, packet);
      }
    } catch (e) {
      if (!this.stopped) {
        this.emit("error", e instanceof Error ? e : new Error(String(e)));
        void this.stop();
      }
    }
  }

  private pumpDeviceMessages(socket: Duplex, reader: ByteReader): void {
    let pending = Buffer.alloc(0);
    const drain = () => {
      pending = Buffer.concat([pending, reader.takeAll()]);
      try {
        for (let r = parseDeviceMessage(pending); r; r = parseDeviceMessage(pending)) {
          pending = pending.subarray(r.used);
          const m = r.message;
          if (m.type === "clipboard") this.emit("clipboard", m.text);
          else if (m.type === "ackClipboard") this.emit("ackClipboard", m.sequence);
          else this.emit("uhidOutput", { id: m.id, data: m.data });
        }
      } catch (e) {
        this.emit("error", e instanceof Error ? e : new Error(String(e)));
        void this.stop();
      }
    };
    // ByteReader's own data listener runs first (registered earlier), so the bytes are buffered by now.
    socket.on("data", drain);
    drain();
  }

  /** Writes one raw control message. Throws when control is off or the session ended. */
  send(message: Buffer): void {
    if (!this.control || this.stopped) throw new Error("scrcpy control channel is not open");
    this.control.write(message);
  }

  /** Sends one touch event. */
  touch(e: TouchEvent): void {
    this.send(serializeTouch(e));
  }

  /** Taps once (finger down then up) at a point on a screen of the given size. */
  tap(position: Position, pointerId = 0n): void {
    this.touch({ action: Action.DOWN, pointerId, position, pressure: 1 });
    this.touch({ action: Action.UP, pointerId, position, pressure: 0 });
  }

  /** Sends one key event. */
  key(e: KeyEvent): void {
    this.send(serializeKey(e));
  }

  /** Presses and releases one Android keycode. */
  pressKey(keycode: number, metaState = 0): void {
    this.key({ action: Action.DOWN, keycode, metaState });
    this.key({ action: Action.UP, keycode, metaState });
  }

  /** Types text (in 300-byte pieces). */
  text(text: string): void {
    let rest = Buffer.from(text, "utf8");
    while (rest.length) {
      const piece = utf8Truncate(rest.toString("utf8"), MAX_INJECT_TEXT);
      if (!piece.length) break;
      this.send(serializeText(piece.toString("utf8")));
      rest = rest.subarray(piece.length);
    }
  }

  /** Sends one scroll event. */
  scroll(e: ScrollEvent): void {
    this.send(serializeScroll(e));
  }

  /** Asks the phone for its clipboard; the answer comes as a "clipboard" event. */
  getClipboard(copyKey = 0): void {
    this.send(serializeGetClipboard(copyKey));
  }

  /** Sets the phone's clipboard (and pastes it when `paste`); returns the sequence the "ackClipboard" event will carry. */
  setClipboard(text: string, paste = false): bigint {
    const seq = this.clipboardSequence++;
    this.send(serializeSetClipboard(text, seq, paste));
    return seq;
  }

  /** Creates a virtual HID device on the phone. */
  uhidCreate(d: UhidDevice): void {
    this.send(serializeUhidCreate(d));
  }

  /** Sends one HID input report to a virtual device. */
  uhidInput(id: number, report: Uint8Array): void {
    this.send(serializeUhidInput(id, report));
  }

  /** Removes a virtual HID device. */
  uhidDestroy(id: number): void {
    this.send(serializeUhidDestroy(id));
  }

  /** Closes the streams, stops the server, removes the tunnel and deletes the JAR from the phone. Safe to call twice. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.control = undefined;
    for (const s of this.sockets.splice(0)) s.destroy();
    try {
      this.server?.kill();
    } catch {
      /* already gone */
    }
    this.server = undefined;
    if (this.forwarded) {
      this.forwarded = false;
      await this.deps.adb(["forward", "--remove", `tcp:${this.opts.port}`]).catch(() => undefined);
    }
    if (this.pushed) {
      this.pushed = false;
      await this.deps.adb(["shell", "rm", "-f", DEVICE_JAR_PATH]).catch(() => undefined);
    }
    this.emit("close");
  }
}
