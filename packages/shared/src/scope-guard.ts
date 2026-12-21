/**
 * Deny-by-default scope guard for local security checks. A target is allowed only when it matches an explicit allowed
 * host (and, when paths are given, a path prefix); everything else is denied, including an empty scope, bad input,
 * non-http(s) schemes and URLs with credentials. Pure: it only judges a URL, it never fetches anything.
 */

/** What a check may touch. */
export interface ScopeRules {
  /** Allowed host names, lower case, exact match (`localhost`, `127.0.0.1`). No wildcards. */
  hosts: readonly string[];
  /** Allowed path prefixes at a segment boundary (`/api`). Empty or missing: every path on an allowed host. */
  paths?: readonly string[];
  /** Allowed ports. Empty or missing: any port on an allowed host. */
  ports?: readonly number[];
}

/** The verdict, with a short reason for the finding's log. */
export interface ScopeVerdict {
  allowed: boolean;
  reason: string;
}

function pathInside(path: string, prefix: string): boolean {
  const p = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return path === p || path.startsWith(p + "/");
}

/**
 * Decides whether a URL is inside the scope. Denies unless every rule matches.
 *
 * @param url - The target as text.
 * @param rules - The allowed hosts, paths and ports.
 * @returns The verdict.
 */
export function checkScope(url: string, rules: ScopeRules): ScopeVerdict {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { allowed: false, reason: "not a valid URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { allowed: false, reason: `scheme ${u.protocol} not allowed` };
  if (u.username || u.password) return { allowed: false, reason: "credentials in URL" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!rules.hosts.some((h) => h.toLowerCase() === host)) return { allowed: false, reason: `host ${host} not in scope` };
  if (rules.ports?.length) {
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    if (!rules.ports.includes(port)) return { allowed: false, reason: `port ${port} not in scope` };
  }
  if (rules.paths?.length) {
    let path: string;
    try {
      path = decodeURIComponent(u.pathname);
    } catch {
      return { allowed: false, reason: "bad path encoding" };
    }
    if (path.split("/").includes("..")) return { allowed: false, reason: "path traversal" };
    if (!rules.paths.some((p) => pathInside(path, p))) return { allowed: false, reason: `path ${path} not in scope` };
  }
  return { allowed: true, reason: "in scope" };
}
