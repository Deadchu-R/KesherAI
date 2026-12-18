import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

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
  /**
   * A device that paired with the shared token (`POST /api/remote/devices/exchange`) waits for approval on the
   * computer before its key works; the user allows it on the Settings → Phone card. Absent = trusted already.
   */
  trust?: "pending" | "trusted";
  /** A guest who signed in with Google: their verified email (guests.ts). */
  email?: string;
  /** The phone app's language (it says so when it opens), for the notification buttons' labels. */
  lang?: "he" | "en";
  /** The phone app's UnifiedPush address and Web Push keys (see phone-push.ts). Removed with the device. */
  push?: { endpoint: string; p256dh: string; auth: string };
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** The device keys in config.remote.devices. */
export class DeviceKeys {
  /**
   * @param list - config.remote.devices (changed in place).
   * @param save - Persists the config.
   */
  constructor(
    private readonly list: () => DeviceKey[],
    private readonly save: () => Promise<void>,
  ) {}

  /**
   * Makes a key for a newly paired device.
   *
   * @param name - What the device called itself.
   * @param scope - What the key may open (see DeviceKey.scope); none: everything.
   * @param email - A guest's verified email (Google sign-in).
   * @param pending - The key waits for approval on the computer before it works (a new phone pairing).
   * @returns The key (given to the device once; only its hash is kept).
   */
  async issue(name: string, scope?: DeviceKey["scope"], email?: string, pending = false): Promise<string> {
    const key = `kd_${randomBytes(32).toString("base64url")}`;
    this.list().push({ id: randomUUID(), name: name.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 40) || "Device", hash: hashOf(key), createdAt: new Date().toISOString(), ...(scope ? { scope } : {}), ...(email ? { email } : {}), ...(pending ? { trust: "pending" as const } : {}) });
    await this.save();
    return key;
  }

  /**
   * Allows a device that waits for approval (Settings → Phone): its key starts working.
   *
   * @param id - The device's id.
   * @returns Whether it existed and was waiting for approval.
   */
  async approve(id: string): Promise<boolean> {
    const d = this.list().find((x) => x.id === id);
    if (!d || d.trust !== "pending") return false;
    d.trust = "trusted";
    await this.save();
    return true;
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
    await this.save();
    return true;
  }
}
