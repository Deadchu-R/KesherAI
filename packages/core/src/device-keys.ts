import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * A key of its own for each device that pairs (the phone app, a browser on
 * another computer): only its hash is kept here, it can be removed alone,
 * and the request log shows which device came in.
 */

/** One paired device, as kept in config.json. */
export interface DeviceKey {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
  lastSeen?: string;
  lastAddress?: string;
  /**
   * "mcp": the key opens only /mcp (a connector for an AI app such as Claude), nothing else of KesherAI.
   * `project:<id>:read|edit`: a guest in one shared project; the key opens only /api/guest/* (guests.ts).
   */
  scope?: string;
  /** A guest who signed in with Google: their verified email (guests.ts). */
  email?: string;
  /** The phone app's language (it says so when it opens), for the notification buttons' labels. */
  lang?: "he" | "en";
  /** The phone app's UnifiedPush address and Web Push keys (see phone-push.ts). Removed with the device. */
  push?: { endpoint: string; p256dh: string; auth: string };
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");
/** A device name as kept (letters, digits and a few marks, at most 40). */
const cleanName = (name: string) => name.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 40) || "Device";

/** A device whose link was revoked, as kept in config.remote.blocked. */
export interface BlockedDevice {
  name: string;
  address?: string;
  at: string;
}

/** One open request of a device (an event stream, a websocket, a long answer), so a revoke can close it. */
interface LiveRequest {
  req: IncomingMessage;
  res: ServerResponse;
}

/** The device keys in config.remote.devices. */
export class DeviceKeys {
  /** Each device's requests still open, by device id (dropped as each one closes). */
  private readonly live = new Map<string, Set<LiveRequest>>();

  /**
   * @param list - config.remote.devices (changed in place).
   * @param save - Persists the config.
   * @param blockedList - config.remote.blocked (changed in place); none: revoking does not block.
   */
  constructor(
    private readonly list: () => DeviceKey[],
    private readonly save: () => Promise<void>,
    private readonly blockedList?: () => BlockedDevice[],
  ) {}

  /**
   * Remembers a device's open request until it ends, so revoke() can close it at once.
   *
   * @param id - The device's id.
   * @param req - The raw request.
   * @param res - The raw response.
   */
  track(id: string, req: IncomingMessage, res: ServerResponse): void {
    let set = this.live.get(id);
    if (!set) this.live.set(id, (set = new Set()));
    const entry = { req, res };
    set.add(entry);
    res.once("close", () => {
      set.delete(entry);
      if (!set.size && this.live.get(id) === set) this.live.delete(id);
    });
  }

  /**
   * Closes every request a device still has open: a websocket's socket is destroyed (it is that device's alone), an
   * open answer (an event stream) is ended without touching the shared connection a tunnel may carry it on.
   *
   * @param id - The device's id.
   * @returns How many were closed.
   */
  closeLive(id: string): number {
    const set = this.live.get(id);
    if (!set) return 0;
    this.live.delete(id);
    let n = 0;
    for (const { req, res } of set) {
      if (req.headers.upgrade) req.socket.destroy();
      else if (!res.writableEnded) res.end();
      else continue;
      n++;
    }
    return n;
  }

  /**
   * @param name - What a device calls itself.
   * @param address - Where it comes from.
   * @returns Whether a revoked device by that name or from that address is blocked from coming back silently.
   */
  isBlocked(name: string | undefined, address: string | undefined): boolean {
    const clean = name ? cleanName(name) : undefined;
    return (this.blockedList?.() ?? []).some((b) => (clean !== undefined && b.name === clean) || (address !== undefined && b.address === address));
  }

  /**
   * Lifts a block once the user allowed the device's pairing on this computer.
   *
   * @param name - The device's name.
   * @param address - Where it paired from.
   */
  async unblock(name: string, address?: string): Promise<void> {
    const l = this.blockedList?.();
    if (!l) return;
    const clean = cleanName(name);
    const before = l.length;
    for (let i = l.length - 1; i >= 0; i--) if (l[i]!.name === clean || (address !== undefined && l[i]!.address === address)) l.splice(i, 1);
    if (l.length !== before) await this.save();
  }

  /**
   * "Revoke link": the key stops working, the device's open requests and websockets are closed at once (before the
   * config is saved), and the device is blocked, so it can come back only through a pairing the user allows.
   *
   * @param id - The device's id.
   * @returns The device's name and how many open requests were closed, or undefined when there is no such device.
   */
  async revoke(id: string): Promise<{ name: string; closed: number } | undefined> {
    const l = this.list();
    const i = l.findIndex((d) => d.id === id);
    if (i < 0) return undefined;
    const [d] = l.splice(i, 1);
    const closed = this.closeLive(id);
    const blocked = this.blockedList?.();
    if (blocked) {
      blocked.push({ name: d!.name, ...(d!.lastAddress ? { address: d!.lastAddress } : {}), at: new Date().toISOString() });
      if (blocked.length > 200) blocked.splice(0, blocked.length - 200);
    }
    await this.save();
    return { name: d!.name, closed };
  }

  /** @returns The revoked devices, newest last (for Settings). */
  blocked(): BlockedDevice[] {
    return [...(this.blockedList?.() ?? [])];
  }

  /**
   * Makes a key for a newly paired device.
   *
   * @param name - What the device called itself.
   * @param scope - What the key may open (see DeviceKey.scope); none: everything.
   * @param email - A guest's verified email (Google sign-in).
   * @returns The key (given to the device once; only its hash is kept).
   */
  async issue(name: string, scope?: DeviceKey["scope"], email?: string): Promise<string> {
    const key = `kd_${randomBytes(32).toString("base64url")}`;
    this.list().push({ id: randomUUID(), name: cleanName(name), hash: hashOf(key), createdAt: new Date().toISOString(), ...(scope ? { scope } : {}), ...(email ? { email } : {}) });
    await this.save();
    return key;
  }

  /**
   * @param key - What a request presented.
   * @returns The device, or undefined.
   */
  find(key: string | undefined): DeviceKey | undefined {
    if (!key?.startsWith("kd_")) return undefined;
    const h = Buffer.from(hashOf(key));
    return this.list().find((d) => d.hash.length === h.length && timingSafeEqual(Buffer.from(d.hash), h));
  }

  private lastSave = 0;

  /** Notes that a device came in (saved at most once a minute). */
  seen(d: DeviceKey, address: string): void {
    d.lastSeen = new Date().toISOString();
    d.lastAddress = address;
    if (Date.now() - this.lastSave > 60_000) {
      this.lastSave = Date.now();
      void this.save().catch(() => undefined);
    }
  }

  /** @returns The devices for Settings (no hashes). */
  devices(): Array<Omit<DeviceKey, "hash" | "push"> & { push?: boolean }> {
    return this.list().map(({ hash: _h, push, ...d }) => ({ ...d, ...(push ? { push: true } : {}) }));
  }

  /** Removes one device: its key stops working at once. */
  async remove(id: string): Promise<boolean> {
    const l = this.list();
    const i = l.findIndex((d) => d.id === id);
    if (i < 0) return false;
    l.splice(i, 1);
    this.closeLive(id);
    await this.save();
    return true;
  }
}
