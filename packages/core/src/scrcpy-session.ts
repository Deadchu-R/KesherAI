import { spawn, execFile, type ChildProcess } from "node:child_process";
import { connect, type Socket } from "node:net";
import { randomInt } from "node:crypto";

/**
 * scrcpy-server v5.1 session manager: mirrors and controls an Android phone
 * from the PC over USB/ADB, the way scrcpy does.
 *
 * Steps: push the server JAR to /data/local/tmp, open an `adb forward` tunnel
 * to the server's abstract socket, start the server with `app_process`, then
 * connect three sockets in the server's order (video, audio, control). Video
 * is H.264 and audio is Opus; each packet comes with a 12-byte header. The
 * control socket takes binary messages (touch, key, text, scroll, clipboard,
 * UHID) and sends back clipboard, clipboard-ack and UHID-output messages.
 * `stop()` kills the server, removes the tunnel and deletes the JAR.
 *
 * KesherAI does not download the JAR (no network here): the caller gives the
 * path of a scrcpy-server v5.1 file. The phone must have USB debugging on;
 * that is the user's choice on the phone.
 */

/** The server version; it must match the JAR exactly or the server exits. */
export const SCRCPY_VERSION = "5.1";
/** Where the JAR goes on the phone. */
export const SCRCPY_DEVICE_PATH = "/data/local/tmp/scrcpy-server.jar";

/** Control message types (client to phone). */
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

/** Device message types (phone to client). */
export const DeviceType = { CLIPBOARD: 0, ACK_CLIPBOARD: 1, UHID_OUTPUT: 2 } as const;

/** Android MotionEvent actions used by touch messages. */
export const TouchAction = { DOWN: 0, UP: 1, MOVE: 2, CANCEL: 3 } as const;
/** Android KeyEvent actions used by key messages. */
export const KeyAction = { DOWN: 0, UP: 1 } as const;

/** Pointer ids the server treats as mouse / generic finger. */
export const POINTER_ID_MOUSE = -1n;
export const POINTER_ID_GENERIC_FINGER = -2n;

/** Most bytes of text in one INJECT_TEXT message. */
export const INJECT_TEXT_MAX = 300;
/** Most bytes of text in one SET_CLIPBOARD message (the server's limit). */
export const CLIPBOARD_TEXT_MAX = (1 << 18) - 14;

/** Codec ids sent at the start of the video/audio streams (ASCII as u32). */
export const CodecId = {
  H264: 0x68323634,
  H265: 0x68323635,
  AV1: 0x00617631,
  OPUS: 0x6f707573,
  AAC: 0x00616163,
  RAW: 0x00726177,
} as const;

/** A point on the phone screen, with the screen size the client saw. */
export interface ScreenPosition {
  x: number;
  y: number;
  screenWidth: number;
  screenHeight: number;
}

/** UTF-8 bytes of `text`, cut at `max` bytes without splitting a character. */
export function utf8Truncate(text: string, max: number): Buffer {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return buf;
  let end = max;
  // Step back over continuation bytes (10xxxxxx) so a character stays whole.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
  return buf.subarray(0, end);
}

/** A float in [0, 1] as the server's unsigned 16-bit fixed point. */
export function toU16FixedPoint(f: number): number {
  const v = Math.min(1, Math.max(0, f));
  return v >= 1 ? 0xffff : Math.floor(v * 0x10000);
}

/** A float in [-1, 1] as the server's signed 16-bit fixed point. */
export function toI16FixedPoint(f: number): number {
  const v = Math.min(1, Math.max(-1, f));
  return v >= 1 ? 0x7fff : Math.trunc(v * 0x8000);
}

function writePosition(buf: Buffer, offset: number, p: ScreenPosition): void {
  buf.writeInt32BE(Math.round(p.x), offset);
  buf.writeInt32BE(Math.round(p.y), offset + 4);
  buf.writeUInt16BE(p.screenWidth, offset + 8);
  buf.writeUInt16BE(p.screenHeight, offset + 10);
}

/**
 * INJECT_KEYCODE (14 bytes).
 * @param action KeyAction.DOWN or UP.
 * @param keycode Android KEYCODE_* value.
 * @param repeat Repeat count.
 * @param metaState Android META_* flags.
 */
export function encodeKeycode(action: number, keycode: number, repeat = 0, metaState = 0): Buffer {
  const b = Buffer.alloc(14);
  b.writeUInt8(ControlType.INJECT_KEYCODE, 0);
  b.writeUInt8(action, 1);
  b.writeInt32BE(keycode, 2);
  b.writeInt32BE(repeat, 6);
  b.writeInt32BE(metaState, 10);
  return b;
}

/** INJECT_TEXT: type, u32 length, UTF-8 text (cut at INJECT_TEXT_MAX bytes). */
export function encodeText(text: string): Buffer {
  const t = utf8Truncate(text, INJECT_TEXT_MAX);
  const b = Buffer.alloc(5 + t.length);
  b.writeUInt8(ControlType.INJECT_TEXT, 0);
  b.writeUInt32BE(t.length, 1);
  t.copy(b, 5);
  return b;
}

/**
 * INJECT_TOUCH_EVENT (32 bytes).
 * @param action TouchAction value.
 * @param pointerId Finger id (or POINTER_ID_MOUSE / POINTER_ID_GENERIC_FINGER).
 * @param pos Point and screen size.
 * @param pressure 0..1 (1 for a normal touch, 0 on UP).
 * @param actionButton Android BUTTON_* of this action (mouse only).
 * @param buttons Android BUTTON_* flags held.
 */
export function encodeTouch(
  action: number,
  pointerId: bigint,
  pos: ScreenPosition,
  pressure = 1,
  actionButton = 0,
  buttons = 0,
): Buffer {
  const b = Buffer.alloc(32);
  b.writeUInt8(ControlType.INJECT_TOUCH_EVENT, 0);
  b.writeUInt8(action, 1);
  b.writeBigInt64BE(pointerId, 2);
  writePosition(b, 10, pos);
  b.writeUInt16BE(toU16FixedPoint(pressure), 22);
  b.writeInt32BE(actionButton, 24);
  b.writeInt32BE(buttons, 28);
  return b;
}

/**
 * INJECT_SCROLL_EVENT (21 bytes).
 * @param pos Point and screen size.
 * @param hscroll Horizontal scroll in wheel steps (clamped to ±16).
 * @param vscroll Vertical scroll in wheel steps (clamped to ±16).
 * @param buttons Android BUTTON_* flags held.
 */
export function encodeScroll(pos: ScreenPosition, hscroll: number, vscroll: number, buttons = 0): Buffer {
  const b = Buffer.alloc(21);
  b.writeUInt8(ControlType.INJECT_SCROLL_EVENT, 0);
  writePosition(b, 1, pos);
  b.writeInt16BE(toI16FixedPoint(hscroll / 16), 13);
  b.writeInt16BE(toI16FixedPoint(vscroll / 16), 15);
  b.writeInt32BE(buttons, 17);
  return b;
}

/** BACK_OR_SCREEN_ON: back key, or turn the screen on when it is off. */
export function encodeBackOrScreenOn(action: number): Buffer {
  return Buffer.from([ControlType.BACK_OR_SCREEN_ON, action]);
}

/**
 * GET_CLIPBOARD: asks the phone for its clipboard (answer: a CLIPBOARD device message).
 * @param copyKey 0 none, 1 COPY, 2 CUT (presses the key first).
 */
export function encodeGetClipboard(copyKey = 0): Buffer {
  return Buffer.from([ControlType.GET_CLIPBOARD, copyKey]);
}

/**
 * SET_CLIPBOARD: puts text on the phone clipboard.
 * @param sequence Non-zero asks the phone for an ACK_CLIPBOARD with this number.
 * @param text The text (cut at CLIPBOARD_TEXT_MAX bytes).
 * @param paste Also paste it into the focused field.
 */
export function encodeSetClipboard(sequence: bigint, text: string, paste = false): Buffer {
  const t = utf8Truncate(text, CLIPBOARD_TEXT_MAX);
  const b = Buffer.alloc(14 + t.length);
  b.writeUInt8(ControlType.SET_CLIPBOARD, 0);
  b.writeBigUInt64BE(sequence, 1);
  b.writeUInt8(paste ? 1 : 0, 9);
  b.writeUInt32BE(t.length, 10);
  t.copy(b, 14);
  return b;
}

/** SET_DISPLAY_POWER: turns the phone screen on or off (mirroring goes on). */
export function encodeSetDisplayPower(on: boolean): Buffer {
  return Buffer.from([ControlType.SET_DISPLAY_POWER, on ? 1 : 0]);
}

/** A control message made of the type byte only (panels, rotate, reset video...). */
export function encodeSimple(type: number): Buffer {
  return Buffer.from([type]);
}

/**
 * UHID_CREATE: makes a virtual HID device (keyboard, mouse, gamepad) on the phone.
 * @param id Client-chosen device id.
 * @param vendorId USB vendor id.
 * @param productId USB product id.
 * @param name Device name (cut at 127 bytes).
 * @param reportDesc HID report descriptor.
 */
export function encodeUhidCreate(
  id: number,
  vendorId: number,
  productId: number,
  name: string,
  reportDesc: Uint8Array,
): Buffer {
  const n = utf8Truncate(name, 127);
  const b = Buffer.alloc(8 + n.length + 2 + reportDesc.length);
  let o = b.writeUInt8(ControlType.UHID_CREATE, 0);
  o = b.writeUInt16BE(id, o);
  o = b.writeUInt16BE(vendorId, o);
  o = b.writeUInt16BE(productId, o);
  o = b.writeUInt8(n.length, o);
  o += n.copy(b, o);
  o = b.writeUInt16BE(reportDesc.length, o);
  Buffer.from(reportDesc).copy(b, o);
  return b;
}

/** UHID_INPUT: one HID input report for a device made with UHID_CREATE. */
export function encodeUhidInput(id: number, data: Uint8Array): Buffer {
  const b = Buffer.alloc(5 + data.length);
  b.writeUInt8(ControlType.UHID_INPUT, 0);
  b.writeUInt16BE(id, 1);
  b.writeUInt16BE(data.length, 3);
  Buffer.from(data).copy(b, 5);
  return b;
}

/** UHID_DESTROY: removes a virtual HID device. */
export function encodeUhidDestroy(id: number): Buffer {
  const b = Buffer.alloc(3);
  b.writeUInt8(ControlType.UHID_DESTROY, 0);
  b.writeUInt16BE(id, 1);
  return b;
}

/** START_APP: starts an app by package name ("+pkg" force-stops it first). */
export function encodeStartApp(name: string): Buffer {
  const n = utf8Truncate(name, 255);
  return Buffer.concat([Buffer.from([ControlType.START_APP, n.length]), n]);
}

/** A message the phone sends on the control socket. */
export type DeviceMessage =
  | { type: "clipboard"; text: string }
  | { type: "ackClipboard"; sequence: bigint }
  | { type: "uhidOutput"; id: number; data: Buffer };

/**
 * Reads one device message from the start of `buf`.
 * @returns The message and its byte length, or undefined when `buf` holds only part of it.
 */
export function parseDeviceMessage(buf: Buffer): { msg: DeviceMessage; size: number } | undefined {
  if (buf.length < 1) return undefined;
  switch (buf[0]) {
    case DeviceType.CLIPBOARD: {
      if (buf.length < 5) return undefined;
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) return undefined;
      return { msg: { type: "clipboard", text: buf.toString("utf8", 5, 5 + len) }, size: 5 + len };
    }
    case DeviceType.ACK_CLIPBOARD:
      if (buf.length < 9) return undefined;
      return { msg: { type: "ackClipboard", sequence: buf.readBigUInt64BE(1) }, size: 9 };
    case DeviceType.UHID_OUTPUT: {
      if (buf.length < 5) return undefined;
      const len = buf.readUInt16BE(3);
      if (buf.length < 5 + len) return undefined;
      return {
        msg: { type: "uhidOutput", id: buf.readUInt16BE(1), data: Buffer.from(buf.subarray(5, 5 + len)) },
        size: 5 + len,
      };
    }
    default:
      throw new Error(`unknown scrcpy device message type ${buf[0]}`);
  }
}

/** One media packet from the video or audio socket. */
export interface MediaPacket {
  /** Codec config (SPS/PPS for H.264, OpusHead for Opus), not a frame. */
  config: boolean;
  keyFrame: boolean;
  /** Presentation time in microseconds (undefined for config packets). */
  ptsUs?: bigint;
  data: Buffer;
}

const PACKET_FLAG_CONFIG = 1n << 63n;
const PACKET_FLAG_KEY_FRAME = 1n << 62n;
const PTS_MASK = PACKET_FLAG_KEY_FRAME - 1n;

/**
 * Reads one 12-byte-header media packet from the start of `buf`.
 * @returns The packet and its byte length, or undefined when it is not all there yet.
 */
export function parseMediaPacket(buf: Buffer): { packet: MediaPacket; size: number } | undefined {
  if (buf.length < 12) return undefined;
  const ptsFlags = buf.readBigUInt64BE(0);
  const len = buf.readUInt32BE(8);
  if (buf.length < 12 + len) return undefined;
  const config = (ptsFlags & PACKET_FLAG_CONFIG) !== 0n;
  return {
    packet: {
      config,
      keyFrame: (ptsFlags & PACKET_FLAG_KEY_FRAME) !== 0n,
      ptsUs: config ? undefined : ptsFlags & PTS_MASK,
      data: Buffer.from(buf.subarray(12, 12 + len)),
    },
    size: 12 + len,
  };
}

/** The server's start arguments for one session. */
export function serverArgs(
  scid: number,
  opts: { audio: boolean; control: boolean; maxSize?: number; videoBitRate?: number; maxFps?: number },
): string[] {
  const args = [
    `CLASSPATH=${SCRCPY_DEVICE_PATH}`,
    "app_process",
    "/",
    "com.genymobile.scrcpy.Server",
    SCRCPY_VERSION,
    `scid=${scid.toString(16).padStart(8, "0")}`,
    "log_level=info",
    "tunnel_forward=true",
    "video_codec=h264",
    `audio=${opts.audio}`,
    `control=${opts.control}`,
    "cleanup=true",
  ];
  if (opts.audio) args.push("audio_codec=opus");
  if (opts.maxSize) args.push(`max_size=${Math.floor(opts.maxSize)}`);
  if (opts.videoBitRate) args.push(`video_bit_rate=${Math.floor(opts.videoBitRate)}`);
  if (opts.maxFps) args.push(`max_fps=${Math.floor(opts.maxFps)}`);
  return args;
}

/** Runs adb and gives back its exit code and output (never throws). */
export type AdbRun = (args: string[]) => Promise<{ code: number; out: string }>;

/** The default adb runner (`adb` on PATH or the given binary). */
export function adbRunner(bin = process.platform === "win32" ? "adb.exe" : "adb"): AdbRun {
  return (args) =>
    new Promise((res) =>
      execFile(bin, args, { windowsHide: true, timeout: 60_000 }, (err, stdout, stderr) =>
        res({ code: err ? 1 : 0, out: `${stdout ?? ""}${stderr ?? ""}` }),
      ),
    );
}

/** Options for a scrcpy session. */
export interface ScrcpyOptions {
  /** Path on the PC of the scrcpy-server v5.1 JAR. */
  serverJar: string;
  /** Phone serial (adb -s); empty for the only phone plugged in. */
  serial?: string;
  /** Mirror audio too (Opus, Android 11+). Default true. */
  audio?: boolean;
  /** Open the control socket. Default true. */
  control?: boolean;
  maxSize?: number;
  videoBitRate?: number;
  maxFps?: number;
  /** PC port for the tunnel; default a random port in 27183..27999. */
  port?: number;
  /** Runs adb (tests pass a fake). */
  adb?: AdbRun;
  /** Starts the server process (tests pass a fake). */
  startServer?: (adbArgs: string[]) => ChildProcess;
  /** Opens a socket to the tunnel (tests pass a fake). */
  connectSocket?: (port: number) => Promise<Socket>;
  /** How long to keep trying the first connection, ms. Default 5000. */
  connectTimeoutMs?: number;
}

/** Callbacks for what the phone sends. */
export interface ScrcpyHandlers {
  onVideoMeta?: (meta: { deviceName: string; codecId: number; width: number; height: number }) => void;
  onVideo?: (p: MediaPacket) => void;
  onAudioMeta?: (meta: { codecId: number; disabled: boolean }) => void;
  onAudio?: (p: MediaPacket) => void;
  onDeviceMessage?: (m: DeviceMessage) => void;
  onClose?: (reason: string) => void;
}

function defaultConnect(port: number): Promise<Socket> {
  return new Promise((res, rej) => {
    const s = connect({ host: "127.0.0.1", port }, () => {
      s.off("error", rej);
      res(s);
    });
    s.once("error", rej);
  });
}

/** Reads exact byte counts from a socket, in order. */
class SocketReader {
  private buf: Buffer = Buffer.alloc(0);
  private waiting?: () => void;
  private ended = false;

  constructor(readonly socket: Socket) {
    socket.on("data", (d: Buffer) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
      this.waiting?.();
    });
    const end = () => {
      this.ended = true;
      this.waiting?.();
    };
    socket.on("end", end);
    socket.on("close", end);
    socket.on("error", end);
  }

  /** Waits for `n` bytes; undefined when the socket ended first. */
  async read(n: number): Promise<Buffer | undefined> {
    while (this.buf.length < n) {
      if (this.ended) return undefined;
      await new Promise<void>((r) => (this.waiting = r));
      this.waiting = undefined;
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
}

/**
 * One scrcpy mirroring and control session with a phone.
 * Call `start()`, send controls with `send()` or the helpers, and `stop()` at the end.
 */
export class ScrcpySession {
  readonly scid = randomInt(0, 0x7fffffff);
  readonly port: number;
  private readonly adb: AdbRun;
  private server?: ChildProcess;
  private sockets: Socket[] = [];
  private control?: Socket;
  private forwarded = false;
  private pushed = false;
  private stopped = false;
  private readonly cleanups: Array<() => void> = [];

  /** Makes a session; nothing runs on the phone until `start()`. */
  constructor(
    private readonly opts: ScrcpyOptions,
    private readonly handlers: ScrcpyHandlers = {},
  ) {
    this.port = opts.port ?? randomInt(27183, 28000);
    this.adb = opts.adb ?? adbRunner();
  }

  private serialArgs(): string[] {
    return this.opts.serial ? ["-s", this.opts.serial] : [];
  }

  /** The abstract socket name the server listens on. */
  get socketName(): string {
    return `scrcpy_${this.scid.toString(16).padStart(8, "0")}`;
  }

  /** Pushes the JAR, opens the tunnel, starts the server and connects. Cleans up when a step fails. */
  async start(): Promise<void> {
    const audio = this.opts.audio ?? true;
    const control = this.opts.control ?? true;
    try {
      const push = await this.adb([...this.serialArgs(), "push", this.opts.serverJar, SCRCPY_DEVICE_PATH]);
      if (push.code !== 0) throw new Error(`adb push failed: ${push.out.trim()}`);
      this.pushed = true;
      const fwd = await this.adb([
        ...this.serialArgs(),
        "forward",
        `tcp:${this.port}`,
        `localabstract:${this.socketName}`,
      ]);
      if (fwd.code !== 0) throw new Error(`adb forward failed: ${fwd.out.trim()}`);
      this.forwarded = true;

      const shellArgs = [
        ...this.serialArgs(),
        "shell",
        ...serverArgs(this.scid, {
          audio,
          control,
          maxSize: this.opts.maxSize,
          videoBitRate: this.opts.videoBitRate,
          maxFps: this.opts.maxFps,
        }),
      ];
      const startServer =
        this.opts.startServer ??
        ((a: string[]) =>
          spawn(process.platform === "win32" ? "adb.exe" : "adb", a, { windowsHide: true, stdio: "ignore" }));
      this.server = startServer(shellArgs);
      this.server.once("exit", () => {
        if (!this.stopped) void this.stop("server exited");
      });

      // Forward tunnel: the first connection reads one dummy byte once the server accepts it.
      const video = await this.connectFirst();
      const videoReader = new SocketReader(video);
      const dummy = await videoReader.read(1);
      if (!dummy) throw new Error("scrcpy server closed the connection");
      let audioReader: SocketReader | undefined;
      if (audio) audioReader = new SocketReader(await this.connectOne());
      if (control) {
        this.control = await this.connectOne();
        this.readControl(this.control);
      }
      void this.readVideo(videoReader);
      if (audioReader) void this.readAudio(audioReader);
    } catch (e) {
      await this.stop(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  private async connectOne(): Promise<Socket> {
    const s = await (this.opts.connectSocket ?? defaultConnect)(this.port);
    this.sockets.push(s);
    return s;
  }

  private async connectFirst(): Promise<Socket> {
    const until = Date.now() + (this.opts.connectTimeoutMs ?? 5000);
    for (;;) {
      if (this.stopped) throw new Error("session stopped");
      try {
        return await this.connectOne();
      } catch (e) {
        if (Date.now() > until) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }

  private async readVideo(r: SocketReader): Promise<void> {
    const name = await r.read(64);
    const codec = await r.read(12);
    if (!name || !codec) return void this.stop("video stream ended");
    const zero = name.indexOf(0);
    this.handlers.onVideoMeta?.({
      deviceName: name.toString("utf8", 0, zero < 0 ? 64 : zero),
      codecId: codec.readUInt32BE(0),
      width: codec.readUInt32BE(4),
      height: codec.readUInt32BE(8),
    });
    await this.readPackets(r, (p) => this.handlers.onVideo?.(p));
    void this.stop("video stream ended");
  }

  private async readAudio(r: SocketReader): Promise<void> {
    const codec = await r.read(4);
    if (!codec) return;
    const codecId = codec.readUInt32BE(0);
    // Codec id 0 means audio is disabled on the phone (e.g. Android < 11); 1 means an error.
    const disabled = codecId === 0 || codecId === 1;
    this.handlers.onAudioMeta?.({ codecId, disabled });
    if (!disabled) await this.readPackets(r, (p) => this.handlers.onAudio?.(p));
  }

  private async readPackets(r: SocketReader, on: (p: MediaPacket) => void): Promise<void> {
    for (;;) {
      const head = await r.read(12);
      if (!head) return;
      const body = await r.read(head.readUInt32BE(8));
      if (!body) return;
      const parsed = parseMediaPacket(Buffer.concat([head, body]));
      if (parsed) on(parsed.packet);
    }
  }

  private readControl(socket: Socket): void {
    let pending = Buffer.alloc(0);
    socket.on("data", (d: Buffer) => {
      pending = Buffer.concat([pending, d]);
      try {
        for (let m = parseDeviceMessage(pending); m; m = parseDeviceMessage(pending)) {
          pending = pending.subarray(m.size);
          this.handlers.onDeviceMessage?.(m.msg);
        }
      } catch (e) {
        void this.stop(e instanceof Error ? e.message : String(e));
      }
    });
  }

  /** Sends one encoded control message; false when control is off or the session ended. */
  send(msg: Buffer): boolean {
    if (!this.control || this.stopped || this.control.destroyed) return false;
    this.control.write(msg);
    return true;
  }

  /** Taps a point: touch DOWN then UP with the generic finger id. */
  tap(pos: ScreenPosition): boolean {
    return (
      this.send(encodeTouch(TouchAction.DOWN, POINTER_ID_GENERIC_FINGER, pos, 1)) &&
      this.send(encodeTouch(TouchAction.UP, POINTER_ID_GENERIC_FINGER, pos, 0))
    );
  }

  /** Presses and releases one Android key code. */
  pressKey(keycode: number, metaState = 0): boolean {
    return (
      this.send(encodeKeycode(KeyAction.DOWN, keycode, 0, metaState)) &&
      this.send(encodeKeycode(KeyAction.UP, keycode, 0, metaState))
    );
  }

  /** Registers a step to run on stop (e.g. closing a viewer). */
  onStop(fn: () => void): void {
    this.cleanups.push(fn);
  }

  /** Whether stop() has run. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Ends the session: closes sockets, kills the server, removes the tunnel and the JAR. Safe to call twice. */
  async stop(reason = "stopped"): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const s of this.sockets) s.destroy();
    this.sockets = [];
    this.control = undefined;
    if (this.server && this.server.exitCode === null && !this.server.killed) this.server.kill();
    this.server = undefined;
    if (this.forwarded)
      await this.adb([...this.serialArgs(), "forward", "--remove", `tcp:${this.port}`]);
    this.forwarded = false;
    // The server deletes its own JAR when it starts; this covers a start that failed early.
    if (this.pushed) await this.adb([...this.serialArgs(), "shell", "rm", "-f", SCRCPY_DEVICE_PATH]);
    this.pushed = false;
    for (const fn of this.cleanups.splice(0)) {
      try {
        fn();
      } catch {
        /* a cleanup step must not stop the others */
      }
    }
    this.handlers.onClose?.(reason);
  }
}
