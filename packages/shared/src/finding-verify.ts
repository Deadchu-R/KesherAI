/**
 * Read-only verification of a security finding, and the "7-Question Gate" summary. Pure: it judges evidence that was
 * already collected by read-only checks (a GET's status, a header, a file line); it never fetches or runs anything.
 * A check whose URL is outside the scope ({@link checkScope}) is skipped, and evidence excerpts are masked with
 * {@link redactEvidence} before they are kept.
 */
import { checkScope, type ScopeRules } from "./scope-guard.js";
import { redactEvidence } from "./evidence-redact.js";

/** CONFIRMED: the evidence shows it. FAILED: the evidence contradicts it. PLAUSIBLE: not enough or mixed. */
export type FindingVerdict = "CONFIRMED" | "FAILED" | "PLAUSIBLE";

/** One read-only observation and what the finding expects to see in it. */
export interface EvidenceCheck {
  /** Short name for the log, e.g. "GET /api/tasks without a key". */
  label: string;
  /** The URL the observation was made on; checked against the scope when given. */
  url?: string;
  /** What was seen (a response body or header line, a file line). */
  observed: string;
  /** Text that must appear in `observed` for the finding to hold (case-insensitive). */
  expect: string;
  /** True when the finding holds if `expect` is absent (for example a missing security header). */
  expectAbsent?: boolean;
}

/** What one check came to. */
export interface CheckOutcome {
  label: string;
  result: "pass" | "fail" | "skipped";
  reason: string;
  /** The observation, masked and cut to 200 characters. Empty for a skipped check. */
  excerpt: string;
}

/** The verdict with its reasons. */
export interface VerifyResult {
  verdict: FindingVerdict;
  reasons: string[];
  checks: CheckOutcome[];
}

/** Known facts for the gate; a missing one is "unknown". */
export interface GateFacts {
  attackerReachable?: boolean;
  needsAuth?: boolean;
  realDataExposed?: boolean;
  /** Where it can be exploited: only on this computer, or also from the network. */
  exposure?: "loopback" | "remote";
  alreadyMitigated?: boolean;
}

/** A security finding to verify. */
export interface Finding {
  id: string;
  title: string;
  /** The target; when given it must be in scope. */
  url?: string;
  checks: readonly EvidenceCheck[];
  facts?: GateFacts;
}

const EXCERPT_MAX = 200;

/**
 * Verifies a finding from read-only evidence. CONFIRMED needs at least one passing check and none failing; FAILED
 * needs at least one failing check and none passing; anything else (no checks, all skipped, mixed) is PLAUSIBLE.
 *
 * @param finding - The finding and its evidence.
 * @param scope - What may be touched; a check outside it is skipped.
 * @returns The verdict, the reasons and the per-check outcomes.
 */
export function verifyFinding(finding: Finding, scope: ScopeRules): VerifyResult {
  const checks: CheckOutcome[] = finding.checks.map((c) => {
    if (c.url !== undefined) {
      const s = checkScope(c.url, scope);
      if (!s.allowed) return { label: c.label, result: "skipped", reason: `out of scope: ${s.reason}`, excerpt: "" };
    }
    const found = c.observed.toLowerCase().includes(c.expect.toLowerCase());
    const holds = c.expectAbsent ? !found : found;
    const excerpt = redactEvidence(c.observed).slice(0, EXCERPT_MAX);
    return { label: c.label, result: holds ? "pass" : "fail", reason: holds ? "evidence matches" : "evidence contradicts", excerpt };
  });
  const pass = checks.filter((c) => c.result === "pass").length;
  const fail = checks.filter((c) => c.result === "fail").length;
  const skipped = checks.length - pass - fail;
  let verdict: FindingVerdict = "PLAUSIBLE";
  const reasons: string[] = [];
  if (pass > 0 && fail === 0) {
    verdict = "CONFIRMED";
    reasons.push(`${pass} read-only check(s) match`);
  } else if (fail > 0 && pass === 0) {
    verdict = "FAILED";
    reasons.push(`${fail} read-only check(s) contradict it`);
  } else if (pass > 0 && fail > 0) reasons.push("checks disagree");
  else if (checks.length === 0) reasons.push("no evidence checks");
  else reasons.push("no check could run");
  if (skipped > 0) reasons.push(`${skipped} check(s) skipped (out of scope)`);
  return { verdict, reasons, checks };
}

/** An answer to one gate question. */
export type GateAnswer = "yes" | "no" | "unknown";

/** The seven questions, in order. */
export const GATE_QUESTIONS = [
  "attacker-reachable",
  "needs-auth",
  "real-data-exposed",
  "remote-exploitable",
  "reproduced-read-only",
  "already-mitigated",
  "in-scope",
] as const;

/** One question's key. */
export type GateQuestion = (typeof GATE_QUESTIONS)[number];

/** The compact gate summary for the card. */
export interface GateSummary {
  id: string;
  title: string;
  verdict: FindingVerdict;
  answers: Record<GateQuestion, GateAnswer>;
  yes: number;
  unknown: number;
  /** fix-now: confirmed, in scope, reachable, real data, not mitigated. drop: failed, out of scope or mitigated. else review. */
  action: "fix-now" | "review" | "drop";
}

const yn = (v: boolean | undefined): GateAnswer => (v === undefined ? "unknown" : v ? "yes" : "no");

/**
 * Answers the 7 yes/no questions for a finding and says what to do with it.
 * "Exploitable remotely" is yes only when the exposure is `remote`; `loopback` is no.
 *
 * @param finding - The finding.
 * @param scope - What may be touched (for the in-scope answer).
 * @param result - The verification result; computed when not given.
 * @returns The compact summary.
 */
export function sevenQuestionGate(finding: Finding, scope: ScopeRules, result: VerifyResult = verifyFinding(finding, scope)): GateSummary {
  const f = finding.facts ?? {};
  const inScope = finding.url === undefined ? undefined : checkScope(finding.url, scope).allowed;
  const answers: Record<GateQuestion, GateAnswer> = {
    "attacker-reachable": yn(f.attackerReachable),
    "needs-auth": yn(f.needsAuth),
    "real-data-exposed": yn(f.realDataExposed),
    "remote-exploitable": f.exposure === undefined ? "unknown" : f.exposure === "remote" ? "yes" : "no",
    "reproduced-read-only": result.verdict === "CONFIRMED" ? "yes" : result.verdict === "FAILED" ? "no" : "unknown",
    "already-mitigated": yn(f.alreadyMitigated),
    "in-scope": yn(inScope),
  };
  const vals = Object.values(answers);
  let action: GateSummary["action"] = "review";
  if (result.verdict === "FAILED" || answers["in-scope"] === "no" || answers["already-mitigated"] === "yes") action = "drop";
  else if (result.verdict === "CONFIRMED" && answers["in-scope"] === "yes" && answers["attacker-reachable"] === "yes" && answers["real-data-exposed"] === "yes" && answers["already-mitigated"] === "no") action = "fix-now";
  return { id: finding.id, title: finding.title, verdict: result.verdict, answers, yes: vals.filter((v) => v === "yes").length, unknown: vals.filter((v) => v === "unknown").length, action };
}
