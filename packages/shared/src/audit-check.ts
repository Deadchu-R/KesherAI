/**
 * Dependency-advisory gate (board: "Automated test system per version"). Reads the JSON of `pnpm audit --prod --json`
 * and fails only on high and critical advisories that are not on the explicit ignore list (`docs/audit-ignore.json`,
 * every entry needs a reason and an expiry date). Pure functions over already-read data; `scripts/audit-check.ts`
 * runs pnpm and reads the file. A registry that cannot be reached is a warning, never a failure, so a network
 * outage cannot block a release by itself.
 */
import type { ReleaseFinding } from "./release-check.js";

/** One accepted advisory in the ignore file. */
export interface AuditIgnoreEntry {
  /** The advisory id: a GHSA id, a CVE id or the registry's numeric id. */
  id: string;
  /** Why it is acceptable (required; shown when the entry is used). */
  reason: string;
  /** Last day (`YYYY-MM-DD`) the exception is valid; after it the advisory fails the check again. */
  expires: string;
}

/** What the gate decided. */
export interface AuditResult {
  /** Blocking findings (empty when the audit is clean or fully covered by the ignore list). */
  findings: ReleaseFinding[];
  /** Notes that do not block: ignored advisories in use, an unreachable registry. */
  notes: string[];
}

/** The parts of a `pnpm audit --json` advisory this check reads. */
interface RawAdvisory {
  id?: number | string;
  github_advisory_id?: string;
  cves?: string[];
  severity?: string;
  module_name?: string;
  title?: string;
}

/** Severities that block a release. */
const BLOCKING = new Set(["high", "critical"]);

/**
 * Validates the ignore file's content.
 *
 * @param raw - The parsed JSON (expected `{ "ignore": [...] }`; `undefined` or an empty file means no exceptions).
 * @returns The entries, plus one finding per malformed entry (missing id, reason or a bad date).
 */
export function parseAuditIgnore(raw: unknown): { entries: AuditIgnoreEntry[]; findings: ReleaseFinding[] } {
  const entries: AuditIgnoreEntry[] = [];
  const findings: ReleaseFinding[] = [];
  const list = raw && typeof raw === "object" && Array.isArray((raw as { ignore?: unknown }).ignore) ? ((raw as { ignore: unknown[] }).ignore) : [];
  list.forEach((item, i) => {
    const e = (item ?? {}) as Partial<AuditIgnoreEntry>;
    const ok = typeof e.id === "string" && e.id.trim() && typeof e.reason === "string" && e.reason.trim().length >= 10 && typeof e.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.expires);
    if (ok) entries.push({ id: e.id!.trim(), reason: e.reason!.trim(), expires: e.expires! });
    else findings.push({ check: "audit", message: `audit-ignore entry ${i + 1} needs an id, a reason (10+ characters) and an expires date (YYYY-MM-DD)` });
  });
  return { entries, findings };
}

/**
 * Judges the output of `pnpm audit --prod --json`.
 *
 * @param audit - The parsed JSON (pnpm's `advisories` map, or an `error` object when the registry was unreachable).
 * @param ignore - Valid ignore entries.
 * @param today - Today as `YYYY-MM-DD` (an expired exception no longer counts).
 * @returns Blocking findings and non-blocking notes.
 */
export function checkAudit(audit: unknown, ignore: readonly AuditIgnoreEntry[], today: string): AuditResult {
  const result: AuditResult = { findings: [], notes: [] };
  const a = (audit ?? {}) as { advisories?: Record<string, RawAdvisory>; error?: { code?: string; message?: string } };
  if (!a.advisories) {
    // No advisory list: the registry could not be asked (offline CI, proxy, outage). Say so, but do not block.
    result.notes.push(`audit skipped: no advisory data${a.error?.code ? ` (${a.error.code})` : ""}`);
    return result;
  }
  const active = new Map<string, AuditIgnoreEntry>();
  for (const e of ignore) {
    if (e.expires >= today) active.set(e.id.toLowerCase(), e);
    else result.notes.push(`audit-ignore entry ${e.id} expired on ${e.expires}`);
  }
  for (const adv of Object.values(a.advisories)) {
    const severity = (adv.severity ?? "").toLowerCase();
    if (!BLOCKING.has(severity)) continue;
    const ids = [adv.github_advisory_id, ...(adv.cves ?? []), adv.id].filter((x) => x !== undefined && x !== "").map((x) => String(x));
    const hit = ids.map((id) => active.get(id.toLowerCase())).find(Boolean);
    const label = `${adv.module_name ?? "package"} ${ids[0] ?? ""} (${severity})`.trim();
    if (hit) result.notes.push(`${label} ignored until ${hit.expires}: ${hit.reason}`);
    else result.findings.push({ check: "audit", message: `${label}: ${adv.title ?? "known vulnerability"} (fix it, or add it to docs/audit-ignore.json with a reason)` });
  }
  return result;
}

/**
 * Verifies that the CI workflow really runs the security gates, so removing one is noticed.
 *
 * @param ciYaml - The text of `.github/workflows/ci.yml`.
 * @returns One finding per missing gate: the dependency check, and the gitleaks secret scan (which runs in CI itself).
 */
export function checkSecurityWiring(ciYaml: string): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  if (!/audit:check/.test(ciYaml)) out.push({ check: "wiring", message: "ci.yml does not run `pnpm audit:check` (the dependency gate)" });
  if (!/gitleaks\/gitleaks-action@/.test(ciYaml)) out.push({ check: "wiring", message: "ci.yml does not run the gitleaks secret scan" });
  if (!/fetch-depth:\s*0/.test(ciYaml)) out.push({ check: "wiring", message: "ci.yml checks out with a shallow history, so gitleaks cannot scan past commits" });
  return out;
}
