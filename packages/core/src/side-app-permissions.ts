/**
 * Permissions for side apps (KesherAI tools split into standalone apps, research 15.12 "modular side apps").
 *
 * Three tiers:
 *  - Tier 1: first-party apps shipped with KesherAI.
 *  - Tier 2: verified apps from the KesherAI store.
 *  - Tier 3: community or local apps.
 *
 * Every grant is pinned to the SHA-256 of the app's bundle (see {@link bundleHash}): a bundle with other files has
 * another hash, so the grant no longer applies and the user is asked again. In Tier 2 and 3 the bundle must be
 * static: a remote script (`<script src="https://…">`, `import("https://…")`) is refused unless the grant pins its
 * SHA-256. Revoking a grant kills the app's child process trees at once (taskkill /T on Windows, the process group
 * elsewhere), before the call returns.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";

export { bundleHash } from "./mcpb.js";

/** 1 = first-party, 2 = verified store app, 3 = community or local app. */
export type SideAppTier = 1 | 2 | 3;

/** One granted permission set, pinned to a bundle. */
export interface SideAppGrant {
  appId: string;
  tier: SideAppTier;
  /** SHA-256 (hex) of the bundle the user approved. */
  bundleSha256: string;
  /** Permission names, like `"fs.read"` or `"net"`. */
  permissions: string[];
  /** Remote script URL to its pinned SHA-256 (hex); only these may load in Tier 2 and 3. */
  remoteScripts?: Record<string, string>;
  grantedAt: string;
}

/** Why a check said no. */
export type DenyReason = "no-grant" | "bundle-changed" | "not-granted" | "remote-script-unpinned" | "remote-script-hash";

/** The answer of a check. */
export type CheckResult = { ok: true } | { ok: false; reason: DenyReason; detail?: string };

/** Kills one process and all its children. */
export type KillTree = (pid: number) => Promise<void>;

const HEX64 = /^[0-9a-f]{64}$/;

/** True for an `http:`, `https:` or protocol-relative (`//host/…`) address. */
function isRemote(src: string): boolean {
  return /^(?:https?:)?\/\//i.test(src.trim());
}

/**
 * Finds the remote scripts a bundle would load: `<script src>` in HTML, and `import`/`import()`/`importScripts()`
 * of an http(s) address in scripts.
 *
 * @param files - The bundle's files (name to content).
 * @returns Each remote address with the file it is in.
 */
export function findRemoteScripts(files: ReadonlyMap<string, Uint8Array>): { file: string; url: string }[] {
  const out: { file: string; url: string }[] = [];
  const dec = new TextDecoder();
  for (const [file, bytes] of files) {
    if (!/\.(?:html?|m?js|cjs|jsx|tsx?|svg)$/i.test(file)) continue;
    const text = dec.decode(bytes);
    const patterns = [
      /<script\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)/gi,
      /\bimport\s*(?:\(\s*)?["'`]([^"'`]+)["'`]/g,
      /\bfrom\s*["'`]([^"'`]+)["'`]/g,
      /\bimportScripts\s*\(\s*["'`]([^"'`]+)["'`]/g,
    ];
    for (const re of patterns) {
      for (const m of text.matchAll(re)) {
        const url = m[1]!;
        if (isRemote(url) && !out.some((o) => o.file === file && o.url === url)) out.push({ file, url });
      }
    }
  }
  return out;
}

/**
 * The static-bundle rule: in Tier 2 and 3 every remote script must be pinned by the grant. Tier 1 may load any.
 *
 * @param tier - The app's tier.
 * @param files - The bundle's files.
 * @param pins - Remote script URL to its pinned SHA-256.
 * @returns OK, or the first remote script that is not pinned.
 */
export function checkStaticBundle(tier: SideAppTier, files: ReadonlyMap<string, Uint8Array>, pins: Record<string, string> = {}): CheckResult {
  if (tier === 1) return { ok: true };
  for (const { file, url } of findRemoteScripts(files)) {
    if (!HEX64.test(pins[url] ?? "")) return { ok: false, reason: "remote-script-unpinned", detail: `${file}: ${url}` };
  }
  return { ok: true };
}

/** The default {@link KillTree}: `taskkill /T /F` on Windows, SIGKILL to the process group elsewhere. */
export const defaultKillTree: KillTree = (pid) => {
  if (process.platform === "win32") {
    return new Promise<void>((done) => execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => done()));
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  return Promise.resolve();
};

/** Keeps the grants of side apps and the processes they started. */
export class SideAppPermissions {
  private readonly grants = new Map<string, SideAppGrant>();
  private readonly pids = new Map<string, Set<number>>();

  /**
   * @param killTree - How a process tree is killed (tests pass a fake).
   * @param now - The clock, for `grantedAt`.
   */
  constructor(private readonly killTree: KillTree = defaultKillTree, private readonly now: () => Date = () => new Date()) {}

  /**
   * Grants permissions to an app, pinned to its bundle's hash. In Tier 2 and 3 the bundle must pass
   * {@link checkStaticBundle}; otherwise nothing is granted.
   *
   * @param appId - The app.
   * @param tier - Its tier.
   * @param bundleSha256 - The SHA-256 (hex) of the bundle the user saw.
   * @param permissions - What it may do.
   * @param opts - The bundle's files (to check them now) and the pinned remote scripts.
   * @returns The grant, or why it was refused.
   */
  grant(appId: string, tier: SideAppTier, bundleSha256: string, permissions: string[], opts: { files?: ReadonlyMap<string, Uint8Array>; remoteScripts?: Record<string, string> } = {}): SideAppGrant | { error: string } {
    const hash = bundleSha256.toLowerCase();
    if (!HEX64.test(hash)) return { error: "bundle hash must be a SHA-256 in hex" };
    if (![1, 2, 3].includes(tier)) return { error: "tier must be 1, 2 or 3" };
    const remoteScripts: Record<string, string> = {};
    for (const [url, sha] of Object.entries(opts.remoteScripts ?? {})) {
      if (!isRemote(url) || !HEX64.test(sha.toLowerCase())) return { error: `bad remote script pin: ${url}` };
      remoteScripts[url] = sha.toLowerCase();
    }
    if (opts.files) {
      const r = checkStaticBundle(tier, opts.files, remoteScripts);
      if (!r.ok) return { error: `${r.reason}: ${r.detail ?? ""}` };
    }
    const g: SideAppGrant = { appId, tier, bundleSha256: hash, permissions: [...new Set(permissions)], remoteScripts, grantedAt: this.now().toISOString() };
    this.grants.set(appId, g);
    return g;
  }

  /** The app's grant, if any. */
  get(appId: string): SideAppGrant | undefined {
    return this.grants.get(appId);
  }

  /**
   * Whether the app, running the bundle with this hash, may use a permission.
   *
   * @param appId - The app.
   * @param bundleSha256 - The hash of the bundle that runs now.
   * @param permission - The permission asked for.
   */
  check(appId: string, bundleSha256: string, permission: string): CheckResult {
    const g = this.grants.get(appId);
    if (!g) return { ok: false, reason: "no-grant" };
    if (g.bundleSha256 !== bundleSha256.toLowerCase()) return { ok: false, reason: "bundle-changed" };
    if (!g.permissions.includes(permission)) return { ok: false, reason: "not-granted", detail: permission };
    return { ok: true };
  }

  /**
   * Whether a remote script the app wants to load may run: always in Tier 1; in Tier 2 and 3 only when its URL is
   * pinned and the fetched bytes have the pinned SHA-256.
   *
   * @param appId - The app.
   * @param url - The script's address.
   * @param body - The fetched script.
   */
  checkRemoteScript(appId: string, url: string, body: Uint8Array | string): CheckResult {
    const g = this.grants.get(appId);
    if (!g) return { ok: false, reason: "no-grant" };
    if (g.tier === 1) return { ok: true };
    const pin = g.remoteScripts?.[url];
    if (!pin) return { ok: false, reason: "remote-script-unpinned", detail: url };
    const got = createHash("sha256").update(body).digest("hex");
    if (got !== pin) return { ok: false, reason: "remote-script-hash", detail: url };
    return { ok: true };
  }

  /**
   * Records a process the app started, so revoking can kill it.
   *
   * @param appId - The app.
   * @param pid - The process id.
   */
  track(appId: string, pid: number): void {
    if (!Number.isInteger(pid) || pid <= 0) return;
    let set = this.pids.get(appId);
    if (!set) this.pids.set(appId, (set = new Set()));
    set.add(pid);
  }

  /**
   * Forgets a process that ended by itself.
   *
   * @param appId - The app.
   * @param pid - The process id.
   */
  untrack(appId: string, pid: number): void {
    this.pids.get(appId)?.delete(pid);
  }

  /**
   * Revokes the app's grant and kills every process tree it started, at once. The grant is gone before any kill
   * starts, so nothing new is allowed while the processes stop.
   *
   * @param appId - The app.
   * @returns The process ids that were killed.
   */
  async revoke(appId: string): Promise<number[]> {
    this.grants.delete(appId);
    const pids = [...(this.pids.get(appId) ?? [])];
    this.pids.delete(appId);
    await Promise.all(pids.map((pid) => this.killTree(pid).catch(() => undefined)));
    return pids;
  }
}
