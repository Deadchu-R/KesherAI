/** A reply as the audit sees it (only what the checks need). */
export interface ProbeReply {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
}

/** One read-only probe: asks the local server something and judges the reply. */
export interface AuditProbe {
  id: string;
  title: string;
  /** Request headers to send. */
  headers: Record<string, string>;
  path: string;
  /** Returns the problem text, or undefined when the reply is fine. */
  judge: (r: ProbeReply) => string | undefined;
  /** Reproduction steps, shown to the person. */
  steps: string[];
  severity: "low" | "medium" | "high";
}

/** The 7-Question Gate: each answer is yes (true) or no. */
export const GATE_QUESTIONS = [
  "Is it reproducible right now?",
  "Does it affect real data or access?",
  "Can it be reached without being signed in?",
  "Is the proof a real server reply, not a guess?",
  "Is it in KesherAI's own code (not a tool you installed)?",
  "Is the fix small and safe?",
  "Was the check read-only (nothing changed)?",
] as const;

/** One verified finding with its reproduction steps and gate answers. */
export interface AuditFinding {
  id: string;
  title: string;
  severity: AuditProbe["severity"];
  detail: string;
  steps: string[];
  /** CONFIRMED: the second run showed it again. FAILED: it did not come back. */
  verdict: "CONFIRMED" | "FAILED";
  /** Seven answers, in GATE_QUESTIONS order. */
  gate: boolean[];
}

/** The counts shown on the summary card. */
export interface AuditSummary {
  confirmed: number;
  failed: number;
  /** Findings that pass at least 5 of the 7 questions. */
  passed: number;
}

/** The header value as one lowercase string. */
function header(r: ProbeReply, name: string): string {
  const v = r.headers[name];
  return (Array.isArray(v) ? v.join(",") : String(v ?? "")).toLowerCase();
}

/** The probes (all GET, all read-only). */
export const AUDIT_PROBES: AuditProbe[] = [
  {
    id: "cors-foreign-origin",
    title: "A foreign website is allowed to read local replies",
    path: "/api/self-audit/none",
    headers: { origin: "http://audit.invalid" },
    severity: "high",
    steps: [
      "Send GET /api/self-audit/none with the header Origin: http://audit.invalid",
      "Look at the access-control-allow-origin header in the reply",
      "It must not be * and must not repeat the foreign origin",
    ],
    judge: (r) => {
      const v = header(r, "access-control-allow-origin");
      return v === "*" || v.includes("audit.invalid") ? `access-control-allow-origin was "${v}"` : undefined;
    },
  },
  {
    id: "nosniff-missing",
    title: "Replies can be sniffed as another file type",
    path: "/api/self-audit/none",
    headers: {},
    severity: "low",
    steps: [
      "Send GET /api/self-audit/none",
      "Look at the x-content-type-options header in the reply",
      "It should be nosniff",
    ],
    judge: (r) => (header(r, "x-content-type-options") === "nosniff" ? undefined : "x-content-type-options is not nosniff"),
  },
];

/**
 * Answers the gate for a finding.
 *
 * @param p - The probe.
 * @param confirmed - Whether the repeat run reproduced it.
 */
export function gateAnswers(p: AuditProbe, confirmed: boolean): boolean[] {
  return [confirmed, p.severity !== "low", p.path.startsWith("/api/"), confirmed, true, p.severity !== "high", true];
}

/**
 * Runs each probe twice: the first run finds, the second verifies (CONFIRMED / FAILED). Nothing is changed.
 *
 * @param send - Sends one request to the local server.
 */
export async function runSelfAudit(send: (p: AuditProbe) => Promise<ProbeReply>): Promise<AuditFinding[]> {
  const out: AuditFinding[] = [];
  for (const p of AUDIT_PROBES) {
    const first = p.judge(await send(p));
    if (!first) continue;
    const again = p.judge(await send(p));
    out.push({
      id: p.id,
      title: p.title,
      severity: p.severity,
      detail: first,
      steps: p.steps,
      verdict: again ? "CONFIRMED" : "FAILED",
      gate: gateAnswers(p, !!again),
    });
  }
  return out;
}

/**
 * The counts for the summary card.
 *
 * @param findings - The findings.
 */
export function summarizeAudit(findings: AuditFinding[]): AuditSummary {
  return {
    confirmed: findings.filter((f) => f.verdict === "CONFIRMED").length,
    failed: findings.filter((f) => f.verdict === "FAILED").length,
    passed: findings.filter((f) => f.gate.filter(Boolean).length >= 5).length,
  };
}
