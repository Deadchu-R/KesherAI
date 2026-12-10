import { createHash, randomUUID } from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import { createSocket, type Socket } from "node:dgram";
import type { ProviderConfig, ProviderRegistry } from "@kesher/providers";
import type { GoogleDrive } from "./google.js";
import type { McpManager, McpServerConfig } from "./mcp.js";
import { unityRelay } from "./mcp.js";
import { findAddress } from "./device-address.js";
import { cleanAwayNote, type AwayNote, type RunChoice } from "@kesher/shared";
import { cleanProfile, pickWithChoice, type DeviceProfile, type JobNeed, type JobTarget } from "./device-profile.js";

/**
 * "My devices": computers signed in to the same Google account find each
 * other through a small file in the user's own KesherAI folder in Drive, so
 * a weak laptop can use the strong computer's models (the work runs on that
 * computer's graphics card, the answer comes back), and the connections the
 * user set up (API keys, MCP servers) follow them to every computer.
 *
 * A computer appears to the others only when the user turns on "Let my
 * other devices use this computer". It is reached through its "access from
 * anywhere" address (a Cloudflare tunnel) or its home-network address, with
 * its remote-access token, which only the user's own Google account can
 * read in Drive.
 */

/** One computer in the user's account. */
export interface DeviceEntry {
  id: string;
  name: string;
  platform: string;
  /** Addresses to try, best first. */
  urls: string[];
  token: string;
  gpu?: string;
  /** Memory, graphics memory and power (device-profile.ts), so heavy work goes to the computer that can carry it. */
  profile?: DeviceProfile;
  version?: string;
  updatedAt: string;
  /** MAC address of the network card, for Wake-on-LAN from another device on the same LAN. */
  mac?: string;
  /** Broadcast address of the network, for Wake-on-LAN. */
  broadcast?: string;
}

/** What the settings page shows about another computer. */
export interface DeviceView {
  id: string;
  name: string;
  platform: string;
  gpu?: string;
  me: boolean;
  online: boolean;
  url?: string;
  models: number;
  lastSeen: string;
  /** The KesherAI version it reported when it last synced. */
  version?: string;
  providerId?: string;
  /** It said it is going to sleep or shutting down (when). */
  asleepSince?: string;
  /** What was running on it when it went to sleep (counts). */
  asleepNote?: AwayNote;
  /** Set when a Wake-on-LAN packet was sent to it (CH-16) and it has not come back yet. */
  wakingSince?: string;
  /** Its memory, graphics memory and power, as it last published them. */
  profile?: DeviceProfile;
  /** MAC address of the network card, for Wake-on-LAN from another device on the same LAN. */
  mac?: string;
  /** Broadcast address of the network, for Wake-on-LAN. */
  broadcast?: string;
}

/** The `devices` section of the config. */
export interface DevicesConfig {
  id?: string;
  /** Let my other devices use this computer. */
  share: boolean;
  /** Sync API keys and MCP servers between my computers. */
  syncSettings: boolean;
  /** Per synced item: hash of what this computer has, and when it last changed. */
  stamps: Record<string, { hash: string; at: number }>;
  /** Per computer: the address that answered last (tried first next time). */
  lastUrls?: Record<string, string>;
}

interface SyncedItem<T> {
  config: T;
  at: number;
}
interface SettingsFile {
  providers: Record<string, SyncedItem<ProviderConfig>>;
  mcp: Record<string, SyncedItem<McpServerConfig>>;
}

const UNITY_RELAY = "<unity-relay>";
/** The home-network "I'm here" signal (UDP broadcast): it only says "check me now", never an address to trust. */
export const BEACON_PORT = 7421;
const BEACON_TAG = "kesher-here";
const hash = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex");
/** The computer's IPv4 addresses as one string: when it changes, the network changed. */
export const networkSignature = (): string =>
  Object.values(networkInterfaces())
    .flatMap((l) => l ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => a.address)
    .sort()
    .join(",");
const isLocalUrl = (u?: string) => !!u && /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);

/** The UDP port Wake-on-LAN magic packets are sent to (discard; the NIC listens regardless). */
export const WOL_PORT = 9;

/**
 * Builds a Wake-on-LAN magic packet for the given MAC address.
 * Format: 6 bytes of 0xFF followed by the MAC repeated 16 times (102 bytes total).
 * Accepts MAC with colons, hyphens or no separators (e.g. "AA:BB:CC:DD:EE:FF").
 *
 * @param mac - The target computer's MAC address.
 * @returns The 102-byte magic packet, or `undefined` if the MAC is invalid.
 */
export function buildMagicPacket(mac: string): Buffer | undefined {
  const clean = mac.replace(/[:-]/g, "");
  if (!/^[0-9a-fA-F]{12}$/.test(clean)) return undefined;
  const macBytes = Buffer.from(clean, "hex");
  const packet = Buffer.allocUnsafe(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) macBytes.copy(packet, 6 + i * 6);
  return packet;
}

/**
 * Sends a Wake-on-LAN magic packet to the broadcast address on port 9.
 * Only works from a device on the same LAN as the target computer.
 *
 * @param mac - The target computer's MAC address.
 * @param broadcast - The network's broadcast address (e.g. "192.168.1.255").
 * @returns A promise that resolves when the packet was sent, or rejects on error.
 */
export async function sendWakeOnLan(mac: string, broadcast: string): Promise<void> {
  const packet = buildMagicPacket(mac);
  if (!packet) throw new Error(`Invalid MAC address: ${mac}`);
  return new Promise((resolve, reject) => {
    const sock = createSocket({ type: "udp4" });
    sock.on("error", (err) => {
      try {
        sock.close();
      } catch {
        // closed
      }
      reject(err);
    });
    sock.bind(0, () => {
      try {
        sock.setBroadcast(true);
      } catch {
        // no broadcast permission: still try to send
      }
      sock.send(packet, WOL_PORT, broadcast, (err) => {
        try {
          sock.close();
        } catch {
          // closed
        }
        if (err) reject(err);
        else resolve();
      });
    });
  });
}

/** An IPv4 address as a number, for the network math below. */
const ipNum = (s: string): number => s.split(".").reduce((n, p) => ((n << 8) + (Number(p) & 255)) >>> 0, 0);
/** A number back into an IPv4 address. */
const ipStr = (n: number): string => [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join(".");

/**
 * This computer's own Wake-on-LAN address: the MAC of its network card and the broadcast address of its network,
 * read from the operating system. Published with the device entry (sync), so another computer of the user's can
 * wake this one and can tell it is on the same network. Point-to-point links (a VPN) and link-local addresses
 * are skipped; when no netmask is given, 255.255.255.255 is used.
 *
 * @returns The MAC (as "AA:BB:CC:DD:EE:FF") and the broadcast address, or nothing when this computer has no
 * usable network address.
 */
export function localWakeInfo(): { mac: string; broadcast: string } | undefined {
  const all = Object.values(networkInterfaces())
    .flatMap((l) => l ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal && !!a.mac && a.mac !== "00:00:00:00:00:00" && !a.address.startsWith("169.254."));
  const a = all.find((x) => x.netmask && x.netmask !== "255.255.255.255") ?? all[0];
  if (!a) return undefined;
  const net = a.netmask ? ipNum(a.netmask) : 0;
  const broadcast = net ? ipStr(((ipNum(a.address) & net) | (~net >>> 0)) >>> 0) : "255.255.255.255";
  return { mac: a.mac, broadcast };
}

/**
 * Merges this computer's items with the ones in Drive: the newer change wins
 * for each item (deleting an item on one computer does not delete it on the
 * others).
 *
 * @param local - This computer's items by id.
 * @param remote - Drive's items by id.
 * @param stamps - This computer's change times (updated in place).
 * @param prefix - Namespace for the stamps (`p:` providers, `m:` MCP).
 * @param now - The time.
 * @returns What to change here, and what Drive should hold.
 */
export function mergeSynced<T>(local: Record<string, T>, remote: Record<string, SyncedItem<T>>, stamps: DevicesConfig["stamps"], prefix: string, now = Date.now()): { apply: T[]; merged: Record<string, SyncedItem<T>> } {
  const merged: Record<string, SyncedItem<T>> = { ...remote };
  const apply: T[] = [];
  for (const [id, cfg] of Object.entries(local)) {
    const h = hash(cfg);
    const k = prefix + id;
    if (stamps[k]?.hash !== h) stamps[k] = { hash: h, at: now };
  }
  for (const [id, r] of Object.entries(remote)) {
    const k = prefix + id;
    const mine = stamps[k];
    if (!local[id] || (mine && r.at > mine.at && hash(r.config) !== mine.hash)) {
      apply.push(r.config);
      stamps[k] = { hash: hash(r.config), at: r.at };
    }
  }
  for (const [id, cfg] of Object.entries(local)) {
    const k = prefix + id;
    const r = remote[id];
    if (!r || stamps[k]!.at >= r.at) merged[id] = { config: apply.find((x) => x === remote[id]?.config) ?? cfg, at: stamps[k]!.at };
  }
  return { apply, merged };
}

/** Finds and uses the user's other computers, and syncs their connections. */
export class Devices {
  private timer?: NodeJS.Timeout;
  private views: DeviceView[] = [];
  private entries: DeviceEntry[] = [];
  private lastError?: string;
  private lastRun?: string;
  private running?: Promise<void>;
  /** While looking: what is happening now, and each computer's state (shown live in the menus). */
  private step?: string;
  private checking = new Map<string, { name: string; state: "checking" | "online" | "offline" | "asleep" }>();
  /** Re-checking the computers that did not answer: soon at first, then less often (20 s, 40 s, 80 s … up to the 3-minute round). */
  private retry?: NodeJS.Timeout;
  private retryStep = 0;
  private beacon?: Socket;
  private beaconTimer?: NodeJS.Timeout;
  private beaconTick = 0;

  /**
   * @param d - What it works with.
   */
  constructor(
    private readonly d: {
      config: DevicesConfig;
      remote: { enabled: boolean; token?: string; anywhere: boolean };
      port: () => number;
      providers: () => ProviderConfig[];
      addProvider: (p: ProviderConfig, persist: boolean) => Promise<void>;
      registry: ProviderRegistry;
      google: GoogleDrive;
      mcp: McpManager;
      tunnelUrl: () => string | undefined;
      /** The HTTPS address through Tailscale, when it is on. */
      httpsUrl?: () => Promise<string | undefined>;
      startTunnel: () => Promise<string | undefined>;
      gpu: () => Promise<string | undefined>;
      /** This computer's capability profile (device-profile.ts `localProfile`); optional for tests. */
      profile?: () => Promise<DeviceProfile>;
      version: () => Promise<string>;
      save: () => Promise<void>;
    },
  ) {}

  /** This computer's id (made once). */
  private get id(): string {
    this.d.config.id ??= randomUUID();
    return this.d.config.id;
  }

  /** Starts checking every few minutes. */
  start(): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.sync().catch(() => undefined), 3 * 60_000);
    this.timer.unref?.();
    // At start: look, then tell the others this computer is back (it may have said "asleep" before a restart or an update).
    setTimeout(() => void this.sync().then(() => this.announce("awake", false), () => undefined), 5_000).unref?.();
    this.startBeacon();
  }

  /** Stops checking. */
  close(): void {
    clearInterval(this.timer);
    clearTimeout(this.retry);
    clearInterval(this.beaconTimer);
    try {
      this.beacon?.close();
    } catch {
      // already closed
    }
    this.beacon = undefined;
  }

  /**
   * The home-network signal: this computer says "I'm here" (its id only) by UDP
   * broadcast when it starts and every minute; a computer that hears one of the
   * user's other computers it cannot reach checks it again at once, at the
   * addresses that computer published itself (never at the sender's address,
   * so a stranger on the network cannot pose as one of them).
   */
  private startBeacon(): void {
    if (this.beacon || process.env.KESHER_NO_BEACON) return;
    try {
      const sock = createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {
        try {
          sock.close();
        } catch {
          // closed
        }
        if (this.beacon === sock) this.beacon = undefined;
      });
      sock.on("message", (buf) => this.heard(buf.toString("utf8")));
      sock.bind(BEACON_PORT, () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // no broadcast here: listening still works
        }
        this.say();
      });
      sock.unref();
      this.beacon = sock;
      // Every minute, and at once when this computer's network addresses change (Wi-Fi switched, VPN on, back from sleep).
      let seen = networkSignature();
      this.beaconTimer = setInterval(() => {
        const now = networkSignature();
        if (now !== seen) {
          seen = now;
          this.say();
        } else if (++this.beaconTick % 4 === 0) this.say();
      }, 15_000);
      this.beaconTimer.unref?.();
    } catch {
      // no UDP here: Google Drive still finds the computers
    }
  }

  /** Sends "I'm here" to the home network (only when this computer is shared). */
  private say(): void {
    if (!this.beacon || !this.d.config.share) return;
    const msg = Buffer.from(JSON.stringify({ t: BEACON_TAG, id: this.id }));
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.family !== "IPv4" || a.internal || !a.netmask) continue;
        const ip = a.address.split(".").map(Number);
        const mask = a.netmask.split(".").map(Number);
        const bcast = ip.map((x, i) => (x & (mask[i] ?? 0)) | (~(mask[i] ?? 0) & 255)).join(".");
        this.beacon.send(msg, BEACON_PORT, bcast, () => undefined);
      }
    }
  }

  /**
   * Another computer said "I'm here". If it is one of the user's computers that
   * is not reachable now, it is checked again at once.
   *
   * @param text - The datagram.
   * @returns Whether a check started.
   */
  heard(text: string): boolean {
    let m: { t?: unknown; id?: unknown };
    try {
      m = JSON.parse(text.slice(0, 500)) as typeof m;
    } catch {
      return false;
    }
    if (m.t !== BEACON_TAG || typeof m.id !== "string" || m.id === this.id) return false;
    const e = this.entries.find((x) => x.id === m.id);
    if (!e) {
      // A computer not known yet (just turned on sharing): read the list again, at most once a minute.
      if (!this.lastHeardSync || Date.now() - this.lastHeardSync > 60_000) {
        this.lastHeardSync = Date.now();
        void this.sync().catch(() => undefined);
        return true;
      }
      return false;
    }
    const v = this.views.find((x) => x.id === e.id);
    if (v?.online && !v.asleepSince) return false;
    // At most one check per computer every 10 s, however many datagrams arrive (a flood cannot make this computer call out).
    const last = this.heardAt.get(e.id) ?? 0;
    if (Date.now() - last < 10_000) return false;
    this.heardAt.set(e.id, Date.now());
    void this.useDevice(e).then((nv) => (this.views = this.views.map((x) => (x.id === e.id ? nv : x))), () => undefined);
    return true;
  }
  private lastHeardSync?: number;
  private readonly heardAt = new Map<string, number>();

  /** After a round: the computers that did not answer are tried again soon, then less often. */
  private planRetry(): void {
    clearTimeout(this.retry);
    const missing = this.entries.filter((e) => e.id !== this.id && !this.views.find((v) => v.id === e.id)?.online);
    if (!missing.length) {
      this.retryStep = 0;
      return;
    }
    const wait = Math.min(160_000, 20_000 * 2 ** this.retryStep);
    if (wait >= 160_000) return; // the 3-minute round takes over
    this.retryStep++;
    this.retry = setTimeout(() => {
      void Promise.all(missing.map((e) => this.useDevice(e).then((nv) => (this.views = this.views.map((x) => (x.id === e.id ? nv : x))))))
        .catch(() => undefined)
        .finally(() => this.planRetry());
    }, wait);
    this.retry.unref?.();
  }

  /** @returns The settings page's view. */
  status() {
    return {
      connected: this.d.google.connected,
      share: this.d.config.share,
      syncSettings: this.d.config.syncSettings,
      me: { id: this.id, name: hostname() },
      devices: this.views,
      lastRun: this.lastRun ?? null,
      error: this.lastError ?? null,
      running: !!this.running,
      step: this.step ?? null,
      checking: [...this.checking.values()],
    };
  }

  /**
   * Where a job runs (CH-15 laptop guard): here, on another of the user's computers, or nowhere now. Light jobs stay
   * here; heavy ones never run on this computer while it is on battery or short of graphics memory.
   *
   * @param job - What the job needs.
   * @param runOn - The chat's own choice (`Conversation.runOn`; undefined = auto). A refused choice is reported in `refused`.
   * @returns The pick, this computer's profile, and its name.
   */
  async target(job: JobNeed, runOn?: RunChoice): Promise<JobTarget & { here: DeviceProfile; me: string }> {
    const here = (await this.d.profile?.().catch(() => undefined)) ?? { ramMb: 0 };
    const others = this.views.filter((v) => !v.me).map((v) => ({ id: v.id, name: v.name, online: v.online && !v.asleepSince, ...(v.profile ? { profile: v.profile } : {}) }));
    return { ...pickWithChoice(job, here, others, runOn), here, me: hostname() };
  }

  /**
   * The user's other shared computers, with their addresses and tokens, for
   * the phone app (which already holds this computer's token) to add them.
   */
  peers(): Array<{ name: string; urls: string[]; token: string; gpu?: string; online: boolean }> {
    return this.entries
      .filter((e) => e.id !== this.id)
      .map((e) => {
        const v = this.views.find((x) => x.id === e.id);
        return { name: e.name, urls: v?.url ? [v.url, ...e.urls.filter((u) => u !== v.url)] : e.urls, token: e.token, ...(e.gpu ? { gpu: e.gpu } : {}), online: !!v?.online };
      });
  }

  /**
   * One of the user's other computers, by id, with its best address and token
   * (for the desktop app's "Open" in My devices; never sent to a page).
   */
  peer(id: string): { name: string; url: string; token: string } | undefined {
    const e = this.entries.find((x) => x.id === id && x.id !== this.id);
    if (!e) return undefined;
    const v = this.views.find((x) => x.id === id);
    const url = v?.url ?? e.urls[0];
    return url && e.token ? { name: e.name, url, token: e.token } : undefined;
  }

  /**
   * Another of the user's computers says it is going to sleep (or shutting
   * down), or that it is back: its models stop being waited on at once, and
   * come back the moment it returns.
   *
   * @param id - Its device id (must be one of the user's computers).
   * @param state - "asleep" or "awake".
   * @param note - What was running on it (counts), when it went to sleep.
   * @returns Whether that computer is known.
   */
  presence(id: string, state: "asleep" | "awake", note: AwayNote = {}): boolean {
    const e = this.entries.find((x) => x.id === id && x.id !== this.id);
    if (!e) return false;
    const providerId = `device-${e.id.slice(0, 8)}`;
    const v = this.views.find((x) => x.id === id);
    if (state === "asleep") {
      this.d.registry.setAway(providerId, `${e.name} went to sleep or was turned off; its models come back when it wakes up.`);
      if (v) Object.assign(v, { online: false, asleepSince: new Date().toISOString(), asleepNote: cleanAwayNote(note) });
    } else {
      this.d.registry.setAway(providerId, undefined);
      if (v) {
        delete v.asleepSince;
        delete v.asleepNote;
      }
      // Reach it again now (it may have a new address after waking).
      void this.useDevice(e).then((nv) => (this.views = this.views.map((x) => (x.id === id ? nv : x))), () => undefined);
    }
    return true;
  }

  /**
   * Tells the user's other online computers that this one is going away
   * (sleep, shutdown) or is back. Quick: the system gives a moment before sleeping.
   *
   * @param state - "asleep" or "awake".
   * @param look - When back, also look for the others again (default yes).
   * @param note - What is running here (counts), told with "asleep".
   */
  async announce(state: "asleep" | "awake", look = true, note: AwayNote = {}): Promise<void> {
    if (!this.d.config.share) return;
    const others = this.entries.filter((x) => x.id !== this.id);
    await Promise.allSettled(
      others.map(async (e) => {
        const v = this.views.find((x) => x.id === e.id);
        const urls = v?.url ? [v.url] : e.urls;
        await Promise.any(
          urls.map((u) =>
            fetch(`${u.replace(/\/$/, "")}/api/devices/presence`, {
              method: "POST",
              headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
              body: JSON.stringify({ id: this.id, state, ...(state === "asleep" ? { note: cleanAwayNote(note) } : {}) }),
              signal: AbortSignal.timeout(state === "asleep" ? 2500 : 8000),
            }).then((r) => {
              if (!r.ok) throw new Error(String(r.status));
            }),
          ),
        );
      }),
    );
    if (state === "awake") {
      this.say();
      if (look) void this.sync().catch(() => undefined);
    }
  }

  /**
   * "Update all my computers": starts the update on every other computer in
   * My devices that is online (through its own token-protected address),
   * then, when each one has the new version, restarts it so it runs. This
   * computer is updated by the caller as usual.
   *
   * @returns Which computers started updating, and why the others did not.
   */
  async updateOthers(): Promise<Array<{ name: string; started: boolean; message: string }>> {
    const out: Array<{ name: string; started: boolean; message: string }> = [];
    for (const e of this.entries.filter((x) => x.id !== this.id)) {
      const v = this.views.find((x) => x.id === e.id);
      const url = (v?.url ?? e.urls[0])?.replace(/\/$/, "");
      if (!v?.online || !url) {
        out.push({ name: e.name, started: false, message: "not reachable now (off, asleep or KesherAI closed)" });
        continue;
      }
      const auth = { authorization: `Bearer ${e.token}` };
      try {
        const r = await fetch(`${url}/api/updates/apply`, { method: "POST", headers: auth, signal: AbortSignal.timeout(20_000) });
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        if (!r.ok) {
          out.push({ name: e.name, started: false, message: j.error ?? `answered ${r.status}` });
          continue;
        }
        out.push({ name: e.name, started: true, message: "updating" });
        // In the background: wait until it has the new version, then restart it.
        void (async () => {
          for (let i = 0; i < 180; i++) {
            await new Promise((res) => setTimeout(res, 5000));
            const p = (await fetch(`${url}/api/updates/progress`, { headers: auth, signal: AbortSignal.timeout(10_000) }).then((x) => x.json(), () => undefined)) as { running?: boolean; step?: string; error?: string; restartRequired?: boolean } | undefined;
            if (!p || p.running) continue;
            if (!p.error && p.restartRequired) await fetch(`${url}/api/system/restart`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
            return;
          }
        })();
      } catch (err) {
        out.push({ name: e.name, started: false, message: (err as Error).message });
      }
    }
    return out;
  }

  /**
   * Turns sharing this computer with the user's other devices on or off.
   * Turning it on also turns on remote access and "access from anywhere".
   */
  async setShare(on: boolean): Promise<void> {
    this.d.config.share = on;
    if (on) {
      this.d.remote.enabled = true;
      this.d.remote.anywhere = true;
      if (!this.d.remote.token) this.d.remote.token = randomUUID().replace(/-/g, "");
    }
    await this.d.save();
    if (on) await this.d.startTunnel().catch(() => undefined);
    await this.sync();
  }

  /** Turns syncing of API keys and MCP servers on or off. */
  async setSyncSettings(on: boolean): Promise<void> {
    this.d.config.syncSettings = on;
    await this.d.save();
    if (on) await this.sync();
  }

  private lanUrls(): string[] {
    if (!this.d.remote.enabled) return [];
    const out: string[] = [];
    for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push(`http://${a.address}:${this.d.port()}`);
    // Tailscale (100.64.0.0/10) first: it works from anywhere, like the tunnel.
    return out.sort((a, b) => Number(/\/\/100\./.test(b)) - Number(/\/\/100\./.test(a)));
  }

  /** Publishes this computer, finds the others, and syncs settings. */
  sync(): Promise<void> {
    this.running ??= this.syncOnce().finally(() => (this.running = undefined));
    return this.running;
  }

  private async syncOnce(): Promise<void> {
    if (!this.d.google.connected) return;
    this.checking.clear();
    try {
      this.step = "reading your devices from Google Drive";
      // Every devices.json KesherAI can see (each computer may have its own KesherAI folder); the newest entry of each computer wins.
      const files = this.d.google.readAllJson ? await this.d.google.readAllJson<{ devices?: DeviceEntry[] }>("devices.json") : [(await this.d.google.readJson<{ devices: DeviceEntry[] }>("devices.json")) ?? { devices: [] }];
      const newest = new Map<string, DeviceEntry>();
      for (const f of files) for (const x of f?.devices ?? []) {
        if (!x?.id || typeof x.updatedAt !== "string") continue;
        const had = newest.get(x.id);
        if (!had || Date.parse(x.updatedAt) > Date.parse(had.updatedAt)) newest.set(x.id, x);
      }
      let devices = [...newest.values()].filter((x) => x.id !== this.id && Date.now() - Date.parse(x.updatedAt) < 30 * 86_400_000);
      if (this.d.config.share && this.d.remote.token) {
        const tunnel = this.d.tunnelUrl() ?? (this.d.remote.anywhere ? await this.d.startTunnel().catch(() => undefined) : undefined);
        const https = await this.d.httpsUrl?.().catch(() => undefined);
        const urls = [...(https ? [https] : []), ...(tunnel ? [tunnel] : []), ...this.lanUrls()];
        const gpu = await this.d.gpu().catch(() => undefined);
        const profile = await this.d.profile?.().catch(() => undefined);
        devices = [...devices, { id: this.id, name: hostname(), platform: process.platform, urls, token: this.d.remote.token, ...(gpu ? { gpu } : {}), ...(profile ? { profile } : {}), version: await this.d.version(), updatedAt: new Date().toISOString() }];
      }
      this.step = "checking which computers answer";
      for (const x of devices) if (x.id !== this.id) this.checking.set(x.id, { name: x.name, state: "checking" });
      // Publishing this computer and reaching the others happen at the same time.
      const [views] = await Promise.all([Promise.all(devices.map((x) => this.useDevice(x))), this.d.google.writeJson("devices.json", { devices })]);
      this.entries = devices;
      this.views = views;
      this.retryStep = 0;
      this.planRetry();
      if (this.d.config.syncSettings) await this.syncSettings();
      this.lastError = undefined;
    } catch (e) {
      this.lastError = (e as Error).message;
    } finally {
      this.lastRun = new Date().toISOString();
      this.step = undefined;
    }
  }

  /** Finds a working address for another computer and adds its models here. */
  private async useDevice(x: DeviceEntry): Promise<DeviceView> {
    const profile = cleanProfile(x.profile);
    const view: DeviceView = { id: x.id, name: x.name, platform: x.platform, ...(x.gpu ? { gpu: x.gpu } : {}), ...(profile ? { profile } : {}), me: x.id === this.id, online: false, models: 0, lastSeen: x.updatedAt, ...(x.version ? { version: x.version } : {}) };
    if (view.me) return { ...view, online: true };
    const providerId = `device-${x.id.slice(0, 8)}`;
    // A computer that said it went to sleep stays away until it says it is back (or a check later finds it).
    const prev = this.views.find((v) => v.id === x.id);
    // The address that worked last time first (a short wait), then every address at once; the first that answers wins.
    const found = await findAddress(x.urls, this.d.config.lastUrls?.[x.id], async (url) => {
      const res = await fetch(`${url}/v1/models`, { headers: { authorization: `Bearer ${x.token}` }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`answered ${res.status}`);
      const j = (await res.json()) as { data?: unknown[] };
      return j.data?.length ?? 0;
    });
    if (found) {
      const { url, value: count } = found;
      if (this.d.config.lastUrls?.[x.id] !== url) {
        (this.d.config.lastUrls ??= {})[x.id] = url;
        void this.d.save().catch(() => undefined);
      }
      await this.d.addProvider({ id: providerId, type: "openai-compatible", name: `${x.name} (your computer)`, location: "server", baseUrl: `${url}/v1`, apiKey: x.token }, false);
      this.d.registry.setAway(providerId, undefined);
      // Its models show at once in every model list (the list asks it again later).
      const provider = this.d.registry.get(providerId);
      if (provider) {
        const models = await provider.listModels(AbortSignal.timeout(15_000)).catch(() => undefined);
        if (models) this.d.registry.rememberModels(providerId, models);
      }
      this.checking.set(x.id, { name: x.name, state: "online" });
      return { ...view, online: true, url, models: count, providerId };
    }
    this.checking.set(x.id, { name: x.name, state: prev?.asleepSince ? "asleep" : "offline" });
    if (prev?.asleepSince) Object.assign(view, { asleepSince: prev.asleepSince, ...(prev.asleepNote ? { asleepNote: prev.asleepNote } : {}) });
    // Not reachable now (asleep, restarting, offline): keep its connection, so a chat that uses its model
    // still knows it and says it cannot reach the computer, and works again the moment it is back.
    const url = x.urls[0]?.replace(/\/$/, "");
    if (url && !this.d.registry.get(providerId)) await this.d.addProvider({ id: providerId, type: "openai-compatible", name: `${x.name} (your computer)`, location: "server", baseUrl: `${url}/v1`, apiKey: x.token }, false).catch(() => undefined);
    return { ...view, providerId };
  }

  /** API keys (cloud connections) and MCP servers: the newer change wins on every computer. */
  private async syncSettings(): Promise<void> {
    const remote = (await this.d.google.readJson<SettingsFile>("settings.json")) ?? { providers: {}, mcp: {} };
    // Only connections that make sense on another computer: cloud ones with a key, not this computer's local engines or devices.
    const localProviders = Object.fromEntries(this.d.providers().filter((p) => !p.id.startsWith("device-") && p.apiKey && !isLocalUrl(p.baseUrl)).map((p) => [p.id, p]));
    // Unity's relay path is per computer: synced as a placeholder, filled in on each computer.
    const localMcp = Object.fromEntries((await this.d.mcp.exportRaw()).map((m) => [m.id, m.preset === "unity" && m.transport === "stdio" ? { ...m, command: UNITY_RELAY } : m]));
    const stamps = this.d.config.stamps;
    const p = mergeSynced(localProviders, remote.providers ?? {}, stamps, "p:");
    const m = mergeSynced(localMcp, remote.mcp ?? {}, stamps, "m:");
    for (const cfg of p.apply) await this.d.addProvider(cfg, true);
    for (const cfg of m.apply) {
      // Unity's relay lives in each computer's own home folder.
      const fixed = cfg.command === UNITY_RELAY ? { ...cfg, command: unityRelay() } : cfg;
      await this.d.mcp.upsert(fixed).catch(() => undefined);
    }
    await this.d.save();
    await this.d.google.writeJson("settings.json", { providers: p.merged, mcp: m.merged });
  }
}
