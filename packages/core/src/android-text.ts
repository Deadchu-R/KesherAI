import { randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { androidAscii, androidQuote, type AndroidDevice } from "./android-control.js";

type TextMode = "keyboard" | "clipboard" | "share";

class ClipboardStarting extends Error {}

function connect(port: number, packet: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket: Socket = createConnection({ host: "127.0.0.1", port });
    const finish = (error?: Error) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    let handshake = false;
    let ack: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    socket.once("error", (error: NodeJS.ErrnoException) => finish(
      !handshake && error.code === "ECONNRESET" ? new ClipboardStarting("Android clipboard server is starting.") : error,
    ));
    socket.once("close", () => reject(handshake
      ? new Error("Android did not acknowledge the clipboard.")
      : new ClipboardStarting("Android clipboard server is starting.")));
    socket.setTimeout(2500, () => finish(new Error("Android clipboard did not respond.")));
    socket.on("data", (data: Buffer) => {
      if (!handshake) {
        if (data[0] !== 0) return finish(new Error("Invalid scrcpy handshake."));
        handshake = true;
        socket.write(packet);
        data = data.subarray(1);
      }
      ack = Buffer.concat([ack, data]);
      if (ack.length >= 9) {
        if (ack[0] !== 1 || ack.readBigUInt64BE(1) !== 1n) return finish(new Error("Invalid clipboard acknowledgement."));
        finish();
      }
    });
  });
}

async function clipboard(device: AndroidDevice, text: string) {
  const jar = process.env.KESHER_SCRCPY_SERVER;
  const version = process.env.KESHER_SCRCPY_VERSION;
  if (!jar || !version || !/^3\.\d+(?:\.\d+)?$/.test(version))
    throw new Error("Unicode paste needs the matching scrcpy 3.x server. You can also use Share text.");
  const id = randomBytes(4).readUInt32BE() & 0x7fffffff;
  const scid = id.toString(16).padStart(8, "0");
  const path = "/data/local/tmp/kesher-scrcpy-" + scid + ".jar";
  let port: string | undefined;
  let server: Promise<Buffer | undefined> | undefined;
  try {
    await device.run(["push", jar, path]);
    port = (await device.run(["forward", "tcp:0", "localabstract:scrcpy_" + scid])).toString().trim();
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("ADB did not allocate a clipboard port.");
    server = device.run(["shell", `CLASSPATH=${path} app_process / com.genymobile.scrcpy.Server ${version} scid=${scid} tunnel_forward=true video=false audio=false control=true clipboard_autosync=false cleanup=false send_device_meta=false`], 12_000)
      .catch(() => undefined);
    const utf8 = Buffer.from(text);
    const header = Buffer.alloc(14);
    header[0] = 9; // SET_CLIPBOARD
    header.writeBigUInt64BE(1n, 1);
    header[9] = 1; // Inject Android's paste key after setting the clipboard.
    header.writeUInt32BE(utf8.length, 10);
    const packet = Buffer.concat([header, utf8]);
    for (let attempt = 0; ; attempt++) {
      try {
        await connect(Number(port), packet);
        break;
      } catch (error) {
        // ADB closes a forwarded connection until scrcpy is listening on the device.
        // Retry only before the packet could have been sent.
        if (!(error instanceof ClipboardStarting)) throw error;
        if (attempt >= 20) throw new Error("Could not start the scrcpy clipboard server. Check its version or use Share text.");
        await delay(100);
      }
    }
  } finally {
    if (port && /^\d{1,5}$/.test(port)) await device.run(["forward", "--remove", "tcp:" + port]).catch(() => undefined);
    await server;
    await device.run(["shell", "rm", "-f", path]).catch(() => undefined);
  }
}

/**
 * Types ASCII, pastes full Unicode through scrcpy, or hands the text to Android's Sharesheet.
 * The share path is explicit because it opens a chooser on the device.
 */
export async function sendAndroidText(device: AndroidDevice, text: string, mode: "auto" | "share"): Promise<{ mode: TextMode }> {
  if (!text || text.includes("\0") || Buffer.byteLength(text) > 4000) throw new Error("Enter 1 to 4000 bytes of text.");
  if (mode === "share") {
    const encoded = androidQuote(Buffer.from(text).toString("base64"));
    // Keep the ADB command ASCII on Windows and preserve trailing newlines.
    await device.run(["shell", `text=$(printf %s ${encoded} | base64 -d; printf .); am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "\${text%.}"`]);
    return { mode: "share" };
  }
  const ascii = androidAscii(text);
  if (ascii) {
    await device.run(["shell", ...ascii]);
    return { mode: "keyboard" };
  }
  await clipboard(device, text);
  return { mode: "clipboard" };
}
