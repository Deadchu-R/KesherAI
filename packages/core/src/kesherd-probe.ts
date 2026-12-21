/**
 * kesherd probe (docs/KESHERD.md): asks a running kesherd (the Rust service beside the app) for its version, for one
 * line on the health page: "kesherd: not running" or "kesherd: v0.1". Only behind `kesherd.enabled` (off by default);
 * it never starts kesherd, and it only talks to a loopback address so the token never leaves the computer.
 */
import { KESHERD_DEFAULT_PORT, KESHERD_TOKEN_ENV, KESHERD_URL_ENV, isKesherdVersion } from "@kesher/shared";

/** Where kesherd is and its token (the token only from the environment). */
export interface KesherdTarget {
  url: string;
  token?: string;
}

/** What the probe found. */
export type KesherdState = "off" | "bad-url" | "no-token" | "not-running" | "token-refused" | "error" | "running";

/** The probe's answer, for GET /api/kesherd. */
export interface KesherdStatus {
  enabled: boolean;
  state: KesherdState;
  /** kesherd's version ("0.1.0") when running. */
  version?: string;
  /** The contract version it serves ("v1") when running. */
  rpc?: string;
  /** The one line for the health page. */
  line: string;
}

/**
 * kesherd's address and token: the setting, else KESHERD_URL, else the default port on 127.0.0.1; the token from
 * KESHERD_TOKEN.
 *
 * @param settings - `config.kesherd`.
 * @param env - The environment (process.env).
 */
export function kesherdTarget(settings: { url?: string } | undefined, env: Record<string, string | undefined>): KesherdTarget {
  const url = (settings?.url?.trim() || env[KESHERD_URL_ENV]?.trim() || `http://127.0.0.1:${KESHERD_DEFAULT_PORT}`).replace(/\/+$/, "");
  const token = env[KESHERD_TOKEN_ENV]?.trim();
  return token ? { url, token } : { url };
}

/**
 * Whether an address is plain http on a loopback host (the only kind the probe sends a token to).
 *
 * @param url - The address.
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" || u.username || u.password) return false;
    const h = u.hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);
  } catch {
    return false;
  }
}

/**
 * The health page's line for a state ("kesherd: v0.1").
 *
 * @param state - What the probe found.
 * @param version - kesherd's version when running.
 */
export function kesherdLine(state: KesherdState, version?: string): string {
  switch (state) {
    case "running": {
      const short = /^(\d+)\.(\d+)/.exec(version ?? "");
      return `kesherd: v${short ? `${short[1]}.${short[2]}` : (version ?? "?")}`;
    }
    case "off": return "kesherd: off";
    case "bad-url": return "kesherd: address is not on this computer";
    case "no-token": return "kesherd: no token (KESHERD_TOKEN)";
    case "token-refused": return "kesherd: token refused";
    case "error": return "kesherd: unexpected answer";
    default: return "kesherd: not running";
  }
}

/**
 * Asks kesherd for `/v1/version`. Never throws; a refused connection or a timeout is "not running".
 *
 * @param opts.enabled - `kesherd.enabled`; off answers at once without a request.
 * @param opts.target - From kesherdTarget.
 * @param opts.fetch - fetch (a fake in tests).
 * @param opts.timeoutMs - How long to wait (default 1500 ms).
 */
export async function probeKesherd(opts: { enabled: boolean; target: KesherdTarget; fetch?: typeof fetch; timeoutMs?: number }): Promise<KesherdStatus> {
  const done = (state: KesherdState, extra: { version?: string; rpc?: string } = {}): KesherdStatus => ({ enabled: opts.enabled, state, ...extra, line: kesherdLine(state, extra.version) });
  if (!opts.enabled) return done("off");
  if (!isLoopbackUrl(opts.target.url)) return done("bad-url");
  if (!opts.target.token) return done("no-token");
  const f = opts.fetch ?? fetch;
  try {
    const r = await f(`${opts.target.url}/v1/version`, { headers: { authorization: `Bearer ${opts.target.token}` }, signal: AbortSignal.timeout(opts.timeoutMs ?? 1500) });
    if (r.status === 401 || r.status === 403) return done("token-refused");
    if (!r.ok) return done("error");
    const body: unknown = await r.json();
    return isKesherdVersion(body) ? done("running", { version: body.version, rpc: body.rpc }) : done("error");
  } catch {
    return done("not-running");
  }
}
