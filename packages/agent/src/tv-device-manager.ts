import { randomBytes, timingSafeEqual } from "node:crypto";

/** One paired TV. */
export interface TvDevice {
  id: string;
  name: string;
  /** IPv4 address on the local network. */
  ip: string;
  /** Secret the TV gave at pairing; never shown to the model. */
  token: string;
  pairedAt: number;
}

/** A commands the TV app understands (the TV stays light: it only takes simple commands). */
export interface TvCommand {
  name: "key" | "open_app" | "list_apps" | "status" | "wake";
  args?: Record<string, unknown>;
}

/** Sends one command to a TV. An implementation can stand in for it (tests, other protocols). */
export interface TvTransport {
  send(device: Pick<TvDevice, "ip" | "token">, command: TvCommand, signal?: AbortSignal): Promise<string>;
  /** Asks the TV at `ip` to accept `pin`; returns its name and token, or throws. */
  pair(ip: string, pin: string, signal?: AbortSignal): Promise<{ name: string; token: string }>;
}

/** Port the Kesher TV app listens on. */
export const TV_PORT = 8765;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** True for a dotted IPv4 address. */
export function isIpv4(ip: string): boolean {
  return IPV4.test(ip);
}

/** True for a private-network address (a TV is only reached inside the home network). */
export function isLanIpv4(ip: string): boolean {
  if (!isIpv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The default transport: simple JSON over HTTP on the home network. */
export const httpTvTransport: TvTransport = {
  async send(device, command, signal) {
    const res = await fetch(`http://${device.ip}:${TV_PORT}/v1/${command.name}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${device.token}` },
      body: JSON.stringify(command.args ?? {}),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`The TV answered ${res.status}: ${text.slice(0, 200)}`);
    return text.slice(0, 4000);
  },
  async pair(ip, pin, signal) {
    const res = await fetch(`http://${ip}:${TV_PORT}/v1/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`The TV refused the PIN (${res.status}).`);
    const body = (await res.json()) as { name?: unknown; token?: unknown };
    if (typeof body.token !== "string" || !body.token) throw new Error("The TV sent no pairing token.");
    return { name: typeof body.name === "string" && body.name ? body.name : "TV", token: body.token };
  },
};

/** A pairing in progress: shown to the person as a QR code and a 6-hex-digit PIN. */
export interface TvPairing {
  pin: string;
  /** Text for the QR code; the TV app scans it. */
  qr: string;
  expiresAt: number;
}

/** How long a PIN stays valid. */
export const TV_PIN_TTL_MS = 5 * 60_000;

/**
 * Keeps the paired TVs and the pairing in progress, and sends commands through a {@link TvTransport}.
 * Pairing: `startPairing` makes the PIN and QR text; the TV app shows or scans it; `pairWithIp` (also the manual
 * IP fallback when the QR cannot be used) checks the PIN with the TV and stores the device.
 */
export class TvDeviceManager {
  private readonly devices = new Map<string, TvDevice>();
  private pairing?: TvPairing;

  /**
   * @param transport - How commands reach a TV (HTTP by default).
   * @param now - Clock, for PIN expiry.
   */
  constructor(
    private readonly transport: TvTransport = httpTvTransport,
    private readonly now: () => number = Date.now,
  ) {}

  /** Makes a new 6-hex-digit PIN (replaces an older one) and the text for the QR code. */
  startPairing(host = ""): TvPairing {
    const pin = randomBytes(3).toString("hex").toUpperCase();
    const qr = `kesher-tv://pair?pin=${pin}${host ? `&host=${encodeURIComponent(host)}` : ""}`;
    this.pairing = { pin, qr, expiresAt: this.now() + TV_PIN_TTL_MS };
    return this.pairing;
  }

  /** True when `pin` is the live PIN (any letter case). */
  private pinOk(pin: string): boolean {
    const p = this.pairing;
    if (!p || this.now() > p.expiresAt || !/^[0-9a-f]{6}$/i.test(pin)) return false;
    return timingSafeEqual(Buffer.from(p.pin), Buffer.from(pin.toUpperCase()));
  }

  /** Pairs the TV at `ip` using the live PIN (manual IP fallback, or the address the QR scan found). */
  async pairWithIp(ip: string, pin: string, signal?: AbortSignal): Promise<TvDevice> {
    if (!isLanIpv4(ip)) throw new Error("Use the TV's address on your home network, like 192.168.1.20.");
    if (!this.pinOk(pin)) throw new Error("The PIN is wrong or expired. Start pairing again.");
    const { name, token } = await this.transport.pair(ip, pin.toUpperCase(), signal);
    this.pairing = undefined;
    const device: TvDevice = { id: `tv-${randomBytes(4).toString("hex")}`, name, ip, token, pairedAt: this.now() };
    this.devices.set(device.id, device);
    return device;
  }

  /** The paired TVs, without their tokens. */
  list(): Array<Omit<TvDevice, "token">> {
    return [...this.devices.values()].map(({ token: _token, ...rest }) => rest);
  }

  /** The pairing in progress, if its PIN is still valid. */
  current(): TvPairing | undefined {
    return this.pairing && this.now() <= this.pairing.expiresAt ? this.pairing : undefined;
  }

  /** Forgets a TV. */
  remove(id: string): boolean {
    return this.devices.delete(id);
  }

  /** Sends a command to a paired TV (the only one, when `id` is empty). */
  async command(id: string | undefined, command: TvCommand, signal?: AbortSignal): Promise<string> {
    const device = id ? this.devices.get(id) : this.devices.size === 1 ? [...this.devices.values()][0] : undefined;
    if (!device) throw new Error(this.devices.size ? "Say which TV (see tv_list_devices)." : "No TV is paired. Start with tv_pair_start.");
    return this.transport.send(device, command, signal);
  }
}

/** The manager the app uses. */
export const tvDevices = new TvDeviceManager();
