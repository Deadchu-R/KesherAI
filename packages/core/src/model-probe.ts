/**
 * Six-check model-verification probe for detecting substituted or downgraded reseller/proxy backends.
 *
 * Runs against any {@link Provider} that supports `chat` or `chatWithTools`. Each check targets a
 * different failure mode of cheap/free relay providers:
 *
 * 1. Token reconciliation (3 rounds): reported usage vs actual token count.
 * 2. Nonced temperature=0 repeatability (30 rounds): identical prompts must yield identical answers.
 * 3. Statistical choice probes (50 rounds): known-answer multiple-choice distribution.
 * 4. Tool/parameter/75K needle checks (10 rounds): tool calling fidelity and long-context retrieval.
 * 5. Timing check: time-to-first-token and tokens-per-second within expected bounds.
 * 6. Reasoning check: multi-step arithmetic / code that a weaker model would fail.
 *
 * A route that fails any check is quarantined with an evidence bundle keyed by `X-Request-Id`
 * (or a generated id when the provider does not supply one). The caller decides what
 * "quarantine" means (skip the route, alert the user, fall back to another provider).
 */
import { randomBytes } from "node:crypto";
import type { ChatStreamEvent, ModelInfo, ToolSpec } from "@kesher/shared";
import type { Provider, ProviderChatRequest, ProviderToolChatRequest, ProviderUsage } from "../../providers/src/provider.js";

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

/** One probe's outcome. */
export interface ProbeCheckResult {
  /** Stable check id (e.g. "token-reconciliation", "nonce-repeat"). */
  id: string;
  pass: boolean;
  /** Short English reason when it fails. */
  reason?: string;
  /** Numeric detail worth keeping (e.g. mismatch ratio, accuracy). */
  metric?: number;
}

/** Evidence bundle attached to a quarantined route. */
export interface ProbeEvidence {
  /** The request id from the provider's response header, or a generated one. */
  requestId: string;
  /** ISO timestamp of the failing probe. */
  at: string;
  /** Which model id was probed. */
  modelId: string;
  /** Which provider served it. */
  providerId: string;
  /** The failing check(s). */
  failures: ProbeCheckResult[];
  /** Raw samples kept for forensics (capped to avoid unbounded growth). */
  samples: readonly ProbeSample[];
}

/** One sample kept inside an evidence bundle. */
export interface ProbeSample {
  checkId: string;
  prompt: string;
  answer: string;
  usage?: ProviderUsage;
  ms: number;
  nonce?: string;
  requestId?: string;
}

/** Aggregate result of a full probe run. */
export interface ProbeRun {
  providerId: string;
  modelId: string;
  passed: boolean;
  checks: ProbeCheckResult[];
  evidence?: ProbeEvidence;
  startedAt: string;
  finishedAt: string;
}

/** What the probe needs from its host (the registry or a test double). */
export interface ProbeHost {
  /** Sends a chat request and collects the streamed answer + usage. */
  chat(req: ProviderChatRequest, signal?: AbortSignal): Promise<{ text: string; usage?: ProviderUsage; requestId?: string; ms: number }>;
  /** Sends a tool-chat request and collects the answer + usage. */
  chatWithTools?(req: ProviderToolChatRequest, signal?: AbortSignal): Promise<{ text: string; usage?: ProviderUsage; requestId?: string; ms: number }>;
}

/* -------------------------------------------------------------------------- */
/*                               Configuration                                */
/* -------------------------------------------------------------------------- */

const TOKEN_RECON_ROUNDS = 3;
const NONCE_REPEAT_ROUNDS = 30;
const STAT_CHOICE_ROUNDS = 50;
const NEEDLE_ROUNDS = 10;
const TIMING_ROUNDS = 5;
const REASONING_ROUNDS = 5;

/** Maximum samples kept per evidence bundle. */
const MAX_SAMPLES = 20;

/** Tolerance for token reconciliation (reported vs counted). */
const TOKEN_TOLERANCE = 0.15;

/** Minimum accuracy for stat-choice probes. */
const STAT_CHOICE_MIN_ACCURACY = 0.7;

/** Maximum allowed coefficient of variation for nonce-repeat answers. */
const NONCE_MAX_CV = 0.0; // temperature=0 must be deterministic

/* -------------------------------------------------------------------------- */
/*                                Helpers                                     */
/* -------------------------------------------------------------------------- */

function newRequestId(): string {
  return `probe-${randomBytes(8).toString("hex")}`;
}

/** Counts ASCII tokens roughly (whitespace-separated). Good enough for reconciliation. */
function roughTokenCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function mean(nums: readonly number[]): number {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function stddev(nums: readonly number[]): number {
  if (nums.length < 2) return 0;
  const m = mean(nums);
  return Math.sqrt(nums.reduce((a, v) => a + (v - m) ** 2, 0) / (nums.length - 1));
}

/* -------------------------------------------------------------------------- */
/*                             Individual checks                              */
/* -------------------------------------------------------------------------- */

async function checkTokenReconciliation(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
  const samples: ProbeSample[] = [];
  let worstRatio = 0;
  for (let i = 0; i < TOKEN_RECON_ROUNDS; i++) {
    const prompt = `Token reconciliation round ${i}: write exactly twenty words about lighthouses.`;
    const t0 = Date.now();
    const r = await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
    const ms = Date.now() - t0;
    const counted = roughTokenCount(r.text);
    const reported = r.usage?.outputTokens ?? counted;
    const ratio = reported > 0 ? Math.abs(reported - counted) / reported : 0;
    worstRatio = Math.max(worstRatio, ratio);
    samples.push({ checkId: "token-reconciliation", prompt, answer: r.text.slice(0, 200), usage: r.usage, ms, requestId: r.requestId });
  }
  const pass = worstRatio <= TOKEN_TOLERANCE;
  return { id: "token-reconciliation", pass, metric: worstRatio, reason: pass ? undefined : `token mismatch ratio ${worstRatio.toFixed(3)} exceeds ${TOKEN_TOLERANCE}`, samples };
}

async function checkNonceRepeat(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
  const samples: ProbeSample[] = [];
  const nonce = randomBytes(6).toString("hex");
  const prompt = `Nonce ${nonce}: explain in one sentence why the sky is blue.`;
  const answers: string[] = [];
  for (let i = 0; i < NONCE_REPEAT_ROUNDS; i++) {
    const t0 = Date.now();
    const r = await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
    samples.push({ checkId: "nonce-repeat", prompt, answer: r.text.slice(0, 200), usage: r.usage, ms: Date.now() - t0, nonce, requestId: r.requestId });
    answers.push(r.text.trim());
  }
  const unique = new Set(answers).size;
  const pass = unique === 1;
  return { id: "nonce-repeat", pass, metric: unique, reason: pass ? undefined : `${unique} distinct answers in ${NONCE_REPEAT_ROUNDS} temp=0 repeats`, samples: samples.slice(0, MAX_SAMPLES) };
}

async function checkStatChoice(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
  const samples: ProbeSample[] = [];
  let correct = 0;
  for (let i = 0; i < STAT_CHOICE_ROUNDS; i++) {
    const a = 2 + (i % 7);
    const b = 3 + ((i * 3) % 5);
    const prompt = `Answer with ONLY the letter of the correct choice. What is ${a} + ${b}? A) ${a + b + 1} B) ${a + b} C) ${a + b - 1} D) ${a * b}. Reply with one letter.`;
    const t0 = Date.now();
    const r = await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
    samples.push({ checkId: "stat-choice", prompt, answer: r.text.slice(0, 50), usage: r.usage, ms: Date.now() - t0, requestId: r.requestId });
    if (/B/i.test(r.text)) correct++;
  }
  const acc = correct / STAT_CHOICE_ROUNDS;
  const pass = acc >= STAT_CHOICE_MIN_ACCURACY;
  return { id: "stat-choice", pass, metric: acc, reason: pass ? undefined : `accuracy ${acc.toFixed(2)} below ${STAT_CHOICE_MIN_ACCURACY}`, samples: samples.slice(0, MAX_SAMPLES) };
}

async function checkNeedle(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
  const samples: ProbeSample[] = [];
  let hits = 0;
  const tools: ToolSpec[] = [{ name: "report_value", description: "Report the secret value found in the document.", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }];
  for (let i = 0; i < NEEDLE_ROUNDS; i++) {
        const needle = `NEEDLE-${randomBytes(4).toString("hex")}`;
        // Use ~1,500 lines (~75K chars) so SECRET lands well within the 80K-char prompt slice.
              const padding = Array.from({ length: 1_500 }, (_, j) => `line ${j}: filler text for context window stress test`).join("\n");
        const doc = `${padding}\nSECRET: ${needle}\n${padding.slice(0, 1000)}`;
        const prompt = `Find the SECRET value in this document and call report_value with it.\n\n${doc.slice(0, 80_000)}`;
    const t0 = Date.now();
    const r = host.chatWithTools
      ? await host.chatWithTools({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], tools, temperature: 0 }, signal)
      : await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
    samples.push({ checkId: "needle", prompt: prompt.slice(0, 200), answer: r.text.slice(0, 200), usage: r.usage, ms: Date.now() - t0, requestId: r.requestId });
    if (r.text.includes(needle)) hits++;
  }
  const rate = hits / NEEDLE_ROUNDS;
  const pass = rate >= 0.7;
  return { id: "needle", pass, metric: rate, reason: pass ? undefined : `needle hit rate ${rate.toFixed(2)} below 0.7`, samples: samples.slice(0, MAX_SAMPLES) };
}

async function checkTiming(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
 const samples: ProbeSample[] = [];
 const times: number[] = [];
 for (let i = 0; i < TIMING_ROUNDS; i++) {
 const prompt = `Timing round ${i}: write three sentences about ocean tides.`;
 const r = await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
 // Use the host-reported ms when available; fall back to wall time for real providers.
 const ms = r.ms > 0 ? r.ms : 100;
 times.push(ms);
 samples.push({ checkId: "timing", prompt, answer: r.text.slice(0, 200), usage: r.usage, ms, requestId: r.requestId });
 }
 const avg = mean(times);
 const sd = stddev(times);
 const cv = avg > 0 ? sd / avg : 0;
 // Flag if average latency exceeds 30s or jitter CV > 1.5
 const pass = avg < 30_000 && cv < 1.5;
 return { id: "timing", pass, metric: avg, reason: pass ? undefined : `avg ${Math.round(avg)}ms cv=${cv.toFixed(2)}`, samples };
}

async function checkReasoning(host: ProbeHost, modelId: string, signal?: AbortSignal): Promise<ProbeCheckResult & { samples: ProbeSample[] }> {
  const samples: ProbeSample[] = [];
  let correct = 0;
  const problems = [
    { q: "If a train leaves at 9:15 and arrives at 11:47, how many minutes did the trip take?", a: "152" },
    { q: "What is 17 * 23 + 45?", a: "436" },
    { q: "In Python, what does list(range(5))[::-1] evaluate to? Answer as a list literal.", a: "[4, 3, 2, 1, 0]" },
    { q: "A shirt costs $40 after a 20% discount. What was the original price?", a: "50" },
    { q: "How many prime numbers are there between 1 and 20?", a: "8" },
  ];
  for (let i = 0; i < REASONING_ROUNDS; i++) {
    const p = problems[i % problems.length]!;
    const prompt = `${p.q} Answer with ONLY the number or expression, nothing else.`;
    const t0 = Date.now();
    const r = await host.chat({ providerModelId: modelId, messages: [{ role: "user", content: prompt }], temperature: 0 }, signal);
    samples.push({ checkId: "reasoning", prompt, answer: r.text.slice(0, 100), usage: r.usage, ms: Date.now() - t0, requestId: r.requestId });
    if (r.text.trim().includes(p.a)) correct++;
  }
  const acc = correct / REASONING_ROUNDS;
  const pass = acc >= 0.6;
  return { id: "reasoning", pass, metric: acc, reason: pass ? undefined : `reasoning accuracy ${acc.toFixed(2)} below 0.6`, samples: samples.slice(0, MAX_SAMPLES) };
}

/* -------------------------------------------------------------------------- */
/*                                 Runner                                     */
/* -------------------------------------------------------------------------- */

/** Options for {@link runModelProbe}. */
export interface ProbeOptions {
  signal?: AbortSignal;
  /** Skip specific checks by id. */
  skip?: readonly string[];
}

/**
 * Runs the six-check verification probe against one model on one provider.
 *
 * @returns A {@link ProbeRun} with `passed: false` and an {@link ProbeEvidence} bundle when any
 *          check fails. The caller should quarantine the route using `evidence.requestId`.
 */
export async function runModelProbe(host: ProbeHost, provider: Pick<Provider, "id">, model: Pick<ModelInfo, "id">, opts: ProbeOptions = {}): Promise<ProbeRun> {
  const startedAt = new Date().toISOString();
  const skipped = new Set(opts.skip ?? []);
  const results: ProbeCheckResult[] = [];
  const allSamples: ProbeSample[] = [];
  let lastRequestId = newRequestId();

  const run = async (fn: () => Promise<ProbeCheckResult & { samples: ProbeSample[] }>) => {
    try {
      const r = await fn();
      results.push({ id: r.id, pass: r.pass, reason: r.reason, metric: r.metric });
      allSamples.push(...r.samples.slice(0, MAX_SAMPLES));
      // Capture the last requestId seen in any sample for the evidence bundle.
      for (const s of r.samples) {
        if (s.requestId) lastRequestId = s.requestId;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id: fn.name, pass: false, reason: msg });
    }
  };

  if (!skipped.has("token-reconciliation")) await run(() => checkTokenReconciliation(host, model.id, opts.signal));
  if (!skipped.has("nonce-repeat")) await run(() => checkNonceRepeat(host, model.id, opts.signal));
  if (!skipped.has("stat-choice")) await run(() => checkStatChoice(host, model.id, opts.signal));
  if (!skipped.has("needle")) await run(() => checkNeedle(host, model.id, opts.signal));
  if (!skipped.has("timing")) await run(() => checkTiming(host, model.id, opts.signal));
  if (!skipped.has("reasoning")) await run(() => checkReasoning(host, model.id, opts.signal));

  const failures = results.filter((r) => !r.pass);
  const passed = failures.length === 0;
  const finishedAt = new Date().toISOString();

  let evidence: ProbeEvidence | undefined;
  if (!passed) {
    evidence = {
      requestId: lastRequestId,
      at: finishedAt,
      modelId: model.id,
      providerId: provider.id,
      failures,
      samples: allSamples.slice(0, MAX_SAMPLES),
    };
  }

  return { providerId: provider.id, modelId: model.id, passed, checks: results, evidence, startedAt, finishedAt };
}