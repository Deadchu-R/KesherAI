/**
 * Security-audit scope guard and evidence hygiene (research r-20261221-10). Deny by default: a host may be audited only
 * when it is loopback/private-LAN or on the user's own allowlist. Evidence (logs, headers) is redacted before display.
 * Pure functions.
 */
import { redactLeaks } from "./leak-guard.js";

/** Result of a scope check. */
export interface ScopeDecision {
  allowed: boolean;
  host: string;
  reason: string;
}

/** Pulls the lower-case host out of a URL or `host:port` string ("" when none). */
export function auditHostOf(target: string): string {
  const t = target.trim();
  if (!t) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
    return u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  } catch {
    return "";
  }
}

/** True for loopback and private-LAN literals (never names: a name can resolve anywhere). */
export function isLocalAuditHost(host: string): boolean {
  if (host === "localhost" || host === "::1") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const n = m.slice(1).map(Number);
  if (n.some((x) => x > 255)) return false;
  const [a, b] = n as [number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * Decides whether a target may be audited. Allowed: local/private literals, and hosts exactly on `allowlist`
 * (an entry `*.example.com` also allows its subdomains). Everything else, and any unparsable target, is rejected.
 */
export function checkAuditScope(target: string, allowlist: readonly string[] = []): ScopeDecision {
  const host = auditHostOf(target);
  if (!host) return { allowed: false, host, reason: "unparsable target" };
  if (isLocalAuditHost(host)) return { allowed: true, host, reason: "local host" };
  for (const raw of allowlist) {
    const e = raw.trim().toLowerCase();
    if (!e) continue;
    const ok = e.startsWith("*.") ? host.endsWith(e.slice(1)) : host === e;
    if (ok) return { allowed: true, host, reason: "allowlisted" };
  }
  return { allowed: false, host, reason: "host is not on the audit allowlist" };
}

/** Throws when the target is out of scope; returns the host otherwise. */
export function assertAuditScope(target: string, allowlist: readonly string[] = []): string {
  const d = checkAuditScope(target, allowlist);
  if (!d.allowed) throw new Error(`Audit refused for "${d.host || target}": ${d.reason}`);
  return d.host;
}

const HEADER_RE = /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)(\s*[:=]\s*)([^\r\n]*)/gi;
const PARAM_RE = /([?&;\s"'](?:access_token|refresh_token|id_token|token|session|sessionid|sid|api_key|apikey|key|password|secret|code)=)([^&\s"';]+)/gi;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;

/** Hides cookies, auth headers, tokens, secret URL parameters, JWTs and personal data in audit evidence. */
export function redactEvidence(text: string): string {
  let out = text.replace(HEADER_RE, (_m, name: string, sep: string) => `${name}${sep}[hidden]`);
  out = out.replace(BEARER_RE, "$1 [hidden]").replace(JWT_RE, "[token hidden]").replace(PARAM_RE, "$1[hidden]");
  return redactLeaks(out).text;
}
