/**
 * Optional Direct Home-LAN Mode: lets a watch (or any paired device) on the same Wi-Fi reach KesherAI directly over
 * TLS/mTLS, bypassing the phone proxy. The PC advertises its LAN address and a self-signed CA fingerprint via the
 * existing beacon/hello channel; the client tries the direct HTTPS endpoint first and falls back to the phone proxy
 * when the LAN is unreachable or the certificate does not match.
 *
 * This module is shared between the desktop server and clients (phone/watch). It contains only types and pure helpers,
 * no Node-specific APIs, so it stays safe for mobile bundlers.
 */

/** What the PC publishes about its LAN endpoint. All fields optional for backwards compatibility. */
export interface LanDirectInfo {
  /** IPv4 address on the home network (e.g. "192.168.1.42"). */
  ip?: string;
  /** Port of the mTLS listener (separate from the main HTTP port). */
  port?: number;
  /** SHA-256 fingerprint of the self-signed CA certificate ("AA:BB:CC:..."), upper case. */
  caFingerprint?: string;
  /** Bonjour service name advertised on the LAN (e.g. "kesher-pc.local"). */
  bonjourName?: string;
}

/** A probe result from trying the direct LAN endpoint. */
export interface LanProbe {
  /** Whether the TLS handshake succeeded and the certificate matched the published fingerprint. */
  ok: boolean;
  /** HTTP status when reachable but refused (e.g. 403 for bad cert). Undefined when unreachable. */
  status?: number;
  /** Human-readable failure reason for diagnostics. */
  error?: string;
}

/** Which path a client uses to reach the PC. */
export type ClientPath = "lan" | "proxy" | "none";

/**
 * Chooses the best available path given a LAN probe and proxy availability.
 *
 * @param lan - Result of probing the direct LAN endpoint.
 * @param proxyAvailable - Whether the phone proxy is currently reachable.
 * @returns The chosen path and a short label for UI/logging.
 */
export function chooseClientPath(lan: LanProbe | undefined, proxyAvailable: boolean): { path: ClientPath; label: string } {
  if (lan?.ok) return { path: "lan", label: "Direct LAN (mTLS)" };
  if (proxyAvailable) return { path: "proxy", label: "Phone proxy" };
  return { path: "none", label: "Not connected" };
}

/**
 * Validates that a LAN info payload is well-formed before publishing or trusting it.
 * Strips unknown fields and rejects unsafe values.
 *
 * @param raw - Untrusted input from a hello frame or config.
 * @returns Cleaned info, or undefined when nothing usable remains.
 */
export function cleanLanDirectInfo(raw: unknown): LanDirectInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const x = raw as Record<string, unknown>;
  const out: LanDirectInfo = {};
  if (typeof x.ip === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(x.ip)) out.ip = x.ip;
  if (typeof x.port === "number" && Number.isInteger(x.port) && x.port > 0 && x.port <= 65535) out.port = x.port;
  if (typeof x.caFingerprint === "string" && /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(x.caFingerprint.toUpperCase())) {
    out.caFingerprint = x.caFingerprint.toUpperCase();
  }
  if (typeof x.bonjourName === "string" && x.bonjourName.length <= 63 && /^[a-z0-9-]+$/i.test(x.bonjourName)) {
    out.bonjourName = x.bonjourName;
  }
  return out.ip && out.port ? out : undefined;
}

/** Labels for each path, Hebrew and English. */
export const LAN_PATH_LABELS: Record<ClientPath, { he: string; en: string }> = {
  lan: { he: "ישיר ברשת הבית (mTLS)", en: "Direct LAN (mTLS)" },
  proxy: { he: "דרך הטלפון", en: "Through phone proxy" },
  none: { he: "אין חיבור", en: "Not connected" },
};