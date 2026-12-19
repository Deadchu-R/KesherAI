/**
 * Wireless debugging (Android 11+): the phone advertises two mDNS services,
 * `_adb-tls-pairing._tcp` (only while the "Pair device" screen is open, on a
 * random port) and `_adb-tls-connect._tcp` (while Wireless debugging is on,
 * on another random port). Pairing is TLS with a one-time code (typed or from
 * a QR code); after that `adb connect` to the connect port needs no code.
 *
 * The parsing and the retry logic are pure (an adb runner is passed in) so
 * they can be tested without a phone. The old `adb tcpip 5555` mode is plain
 * TCP with no pairing: anyone on the Wi-Fi can take the phone, so we warn.
 */

/** Runs adb with arguments and returns its exit code and output. */
export type AdbRun = (args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

/** One service seen by `adb mdns services`. */
export interface AdbMdnsService {
  /** The instance name, e.g. `adb-R58M123-AbCdEf` (QR pairing: the name we chose). */
  name: string;
  kind: "pairing" | "connect";
  host: string;
  port: number;
}

export const PAIRING_SERVICE = "_adb-tls-pairing._tcp";
export const CONNECT_SERVICE = "_adb-tls-connect._tcp";

/**
 * Parses `adb mdns services`. Lines look like
 * `adb-R58M123-AbCdEf\t_adb-tls-connect._tcp\t192.168.1.5:37291` (some adb
 * versions add a trailing dot to the type). Other services are skipped.
 */
export function parseMdnsServices(out: string): AdbMdnsService[] {
  const list: AdbMdnsService[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\S+)\s+(_adb-tls-(?:pairing|connect)\._tcp)\.?\s+(\[[^\]]+\]|[^\s:]+):(\d+)\s*$/.exec(line);
    if (!m) continue;
    const port = Number(m[4]);
    if (!(port > 0 && port < 65536)) continue;
    list.push({
      name: m[1]!,
      kind: m[2] === PAIRING_SERVICE ? "pairing" : "connect",
      host: m[3]!.replace(/^\[|\]$/g, ""),
      port,
    });
  }
  return list;
}

/** `host:port` for adb (IPv6 in brackets). */
export function endpoint(s: { host: string; port: number }): string {
  return s.host.includes(":") ? `[${s.host}]:${s.port}` : `${s.host}:${s.port}`;
}

/**
 * The text of the QR code that Android's "Pair device with QR code" screen
 * scans (the same format Android Studio uses). The phone then advertises a
 * pairing service named `name`, and we pair to it with `password`.
 */
export function pairingQrText(name: string, password: string): string {
  const esc = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");
  return `WIFI:T:ADB;S:${esc(name)};P:${esc(password)};;`;
}

/** A fresh name and password for QR pairing (`studio-` prefix like Android Studio). */
export function newQrPairing(rand: () => number = Math.random): { name: string; password: string } {
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(rand() * chars.length)]).join("");
  return { name: `studio-${pick("abcdefghijklmnopqrstuvwxyz0123456789", 10)}`, password: pick("0123456789", 10) };
}

/** True when `adb pair` output says it worked. */
export function pairedOk(out: string): boolean {
  return /Successfully paired/i.test(out);
}

/** True when `adb connect` output says it worked (or already was). */
export function connectedOk(out: string): boolean {
  return /\b(connected to|already connected to)\b/i.test(out) && !/failed|unable|cannot/i.test(out);
}

/**
 * The warning for the old unencrypted mode: an `adb tcpip <port>` command, or
 * a device serial on port 5555 in `adb devices`. Undefined when neither.
 */
export function tcpipWarning(argsOrDevices: string[] | string): string | undefined {
  const legacy =
    typeof argsOrDevices === "string"
      ? argsOrDevices.split(/\r?\n/).some((l) => /^\s*\S+:5555\s+device\b/.test(l))
      : argsOrDevices.some((a, i) => a === "tcpip" && i + 1 < argsOrDevices.length);
  if (!legacy) return undefined;
  return "Warning: `adb tcpip 5555` opens the phone to anyone on this Wi-Fi with no pairing and no encryption. Use Wireless debugging (pairing code or QR) instead, and run `adb usb` on the phone's cable to turn port 5555 off.";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lists the adb TLS services now on the network. */
export async function discover(run: AdbRun): Promise<AdbMdnsService[]> {
  const r = await run(["mdns", "services"], 15_000);
  return parseMdnsServices(r.out);
}

/**
 * Pairs with a code. Tries the given endpoint first, then every pairing
 * service mDNS finds (the port changes each time the phone's pairing screen
 * opens), looking again between rounds. When `name` is set (QR pairing), only
 * the service with that name is used.
 */
export async function pairWithRetry(
  run: AdbRun,
  code: string,
  opts: { endpoint?: string; name?: string; rounds?: number; waitMs?: number; signal?: AbortSignal } = {},
): Promise<{ ok: boolean; endpoint?: string; tried: string[]; out: string }> {
  const rounds = opts.rounds ?? 6;
  const tried: string[] = [];
  let last = "";
  for (let round = 0; round < rounds; round++) {
    if (opts.signal?.aborted) break;
    const found = (await discover(run)).filter((s) => s.kind === "pairing" && (!opts.name || s.name === opts.name)).map(endpoint);
    const targets = [...new Set([...(opts.endpoint && round === 0 ? [opts.endpoint] : []), ...found])];
    for (const ep of targets) {
      tried.push(ep);
      const r = await run(["pair", ep, code], 30_000);
      last = r.out.trim();
      if (pairedOk(r.out)) return { ok: true, endpoint: ep, tried, out: last };
      // A wrong code will not get better on another port.
      if (/wrong password|incorrect|protocol fault.*auth/i.test(r.out)) return { ok: false, tried, out: last };
    }
    if (round + 1 < rounds) await sleep(opts.waitMs ?? 2_000);
  }
  return { ok: false, tried, out: last || "No pairing service was found on the network." };
}

/**
 * Connects to every phone advertising `_adb-tls-connect._tcp` that `adb
 * devices` does not already list, with a few tries each (the phone may be
 * waking up). Paired phones need no code, so this is safe to run on start.
 */
export async function reconnectAll(
  run: AdbRun,
  opts: { tries?: number; waitMs?: number } = {},
): Promise<{ connected: string[]; failed: string[]; warning?: string }> {
  const devices = (await run(["devices"], 20_000)).out;
  const have = new Set(devices.split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)[0]).filter((d): d is string => !!d));
  const connected: string[] = [];
  const failed: string[] = [];
  for (const s of (await discover(run)).filter((x) => x.kind === "connect")) {
    const ep = endpoint(s);
    if (have.has(ep) || [...have].some((d) => d.startsWith(`${s.name}.`) || d === s.name)) continue;
    let ok = false;
    for (let i = 0; i < (opts.tries ?? 3) && !ok; i++) {
      if (i) await sleep(opts.waitMs ?? 1_500);
      ok = connectedOk((await run(["connect", ep], 20_000)).out);
    }
    (ok ? connected : failed).push(ep);
  }
  return { connected, failed, warning: tcpipWarning(devices) };
}
