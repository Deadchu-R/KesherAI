import type { ThinkingLevel, ToolSpec } from "@kesher/shared";
import type { ModelTurn } from "./session.js";

/**
 * Dynamic effort calibration (task r-20261205-233). A step first runs at low thinking effort (fast, cheap). A
 * local verifier — plain code, no model — checks that the answer is usable. When it is not, the same step runs
 * again at high effort. The calibrator remembers how often low effort failed per key (model + kind of step), and
 * starts at high straight away where low keeps failing, so the retry is not paid twice.
 * Nothing here needs a dependency; it only wraps a {@link ModelTurn}.
 */

/** What a turn returns (the resolved value of {@link ModelTurn}). */
export type TurnResult = Awaited<ReturnType<ModelTurn>>;

/** The verifier's verdict: usable, or why not (a short English reason for the log). */
export type Verdict = { ok: true } | { ok: false; reason: string };

/** JSON-schema `type` names checked on a tool call's arguments. */
const TYPE_OK: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number" && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
};

/**
 * The local verifier: is a model turn usable as it stands? Checks only what code can know for sure — it is not a
 * judge of quality. A turn fails when it is cut off, empty (no text and no call), calls a tool that is not offered,
 * leaves out a required argument, or gives an argument the wrong basic type.
 *
 * @param turn - The model's answer.
 * @param tools - The tools that were offered for the step.
 * @returns `{ ok: true }`, or `{ ok: false, reason }`.
 */
export function verifyTurn(turn: TurnResult, tools: readonly ToolSpec[]): Verdict {
  if (turn.truncated) return { ok: false, reason: "truncated" };
  if (!turn.text.trim() && turn.toolCalls.length === 0) return { ok: false, reason: "empty" };
  for (const call of turn.toolCalls) {
    const spec = tools.find((t) => t.name === call.name);
    if (!spec) return { ok: false, reason: `unknown tool ${call.name}` };
    const schema = spec.inputSchema as { required?: unknown; properties?: Record<string, { type?: unknown }> };
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const key of required) {
      if (call.arguments[key] === undefined) return { ok: false, reason: `${call.name}: missing ${key}` };
    }
    for (const [key, value] of Object.entries(call.arguments)) {
      const want = schema.properties?.[key]?.type;
      const check = typeof want === "string" ? TYPE_OK[want] : undefined;
      if (check && !check(value)) return { ok: false, reason: `${call.name}: ${key} is not ${want}` };
    }
  }
  return { ok: true };
}

/** Low-effort passes and failures per key, newest last, capped at {@link EffortCalibrator} `window`. */
type History = boolean[];

/** Remembers how low effort did, and picks the starting level. */
export class EffortCalibrator {
  private readonly history = new Map<string, History>();

  /**
   * @param window - How many recent low-effort outcomes per key count.
   * @param minSamples - Outcomes needed before the calibrator dares to skip low effort.
   * @param maxFailRate - Start at high when the recent failure rate of low effort is above this (0..1).
   */
  constructor(private readonly window = 20, private readonly minSamples = 5, private readonly maxFailRate = 0.4) {}

  /**
   * Records how a low-effort attempt ended.
   *
   * @param key - The kind of step (for example the model id plus the tool set).
   * @param passed - Whether the verifier accepted the low-effort answer.
   */
  record(key: string, passed: boolean): void {
    const h = this.history.get(key) ?? [];
    h.push(passed);
    if (h.length > this.window) h.shift();
    this.history.set(key, h);
  }

  /**
   * The level a step of this kind starts at.
   *
   * @param key - The kind of step.
   * @returns `high` where low effort keeps failing, otherwise `low`.
   */
  startLevel(key: string): ThinkingLevel {
    const h = this.history.get(key);
    if (!h || h.length < this.minSamples) return "low";
    const failed = h.filter((ok) => !ok).length;
    return failed / h.length > this.maxFailRate ? "high" : "low";
  }

  /** Counts for the settings page and the log: attempts and failures kept for a key. */
  stats(key: string): { samples: number; failed: number } {
    const h = this.history.get(key) ?? [];
    return { samples: h.length, failed: h.filter((ok) => !ok).length };
  }
}

/** What {@link calibratedTurn} needs. */
export interface CalibratedOptions {
  /** Makes the model turn for a thinking level (the caller adds the level to its request fields). */
  forLevel: (level: ThinkingLevel) => ModelTurn;
  /** The calibrator that keeps the outcomes (one per session or chat). */
  calibrator: EffortCalibrator;
  /** The kind of step the outcomes are filed under. */
  key: string;
  /** The checker; defaults to {@link verifyTurn}. */
  verify?: (turn: TurnResult, tools: readonly ToolSpec[]) => Verdict;
  /** Called when a low-effort answer was refused and the step runs again at high effort. */
  onRerun?: (reason: string) => void;
}

/**
 * A model turn with calibrated effort: runs at the starting level, verifies locally, and runs once more at high
 * effort when a low-effort answer fails. A high-effort answer is returned as it is (a second verdict would only
 * loop). Text from the failed low-effort attempt is not shown twice: it is streamed only when it passes.
 *
 * @param opts - The level factory, calibrator, key and optional verifier.
 * @returns A {@link ModelTurn} that can stand in for the plain one.
 */
export function calibratedTurn(opts: CalibratedOptions): ModelTurn {
  const verify = opts.verify ?? verifyTurn;
  return async (request, signal, onText) => {
    const start = opts.calibrator.startLevel(opts.key);
    if (start === "high") return opts.forLevel("high")(request, signal, onText);
    const buffered: string[] = [];
    const turn = await opts.forLevel("low")(request, signal, (d) => buffered.push(d));
    const verdict = verify(turn, request.tools);
    opts.calibrator.record(opts.key, verdict.ok);
    if (verdict.ok || signal.aborted) {
      for (const d of buffered) onText(d);
      return turn;
    }
    opts.onRerun?.(verdict.reason);
    return opts.forLevel("high")(request, signal, onText);
  };
}

/** What {@link effortTurn} needs besides the calibration options. */
export interface EffortTurnOptions extends Omit<CalibratedOptions, "key"> {
  /** The step's key for a request (for example the model id plus whether tools are offered). */
  keyFor: (request: Parameters<ModelTurn>[0]) => string;
  /** The setting: read at every turn, so switching it applies to chats already open. Off by default. */
  enabled: () => boolean;
  /** Whether this chat's model has a reasoning-effort field (a provider without one is never changed). */
  supported: () => boolean;
  /** The chat's turn as it is without calibration (it keeps the user's own thinking choice). */
  plain: ModelTurn;
}

/**
 * The switchable model turn the chat uses: the plain turn while calibration is off or the model cannot take an
 * effort level, otherwise {@link calibratedTurn}. With the setting off the plain turn is called untouched.
 *
 * @param opts - The setting, support check, plain turn and calibration options.
 * @returns A {@link ModelTurn} that can stand in for the plain one.
 */
export function effortTurn(opts: EffortTurnOptions): ModelTurn {
  return (request, signal, onText) => {
    if (!opts.enabled() || !opts.supported()) return opts.plain(request, signal, onText);
    return calibratedTurn({ ...opts, key: opts.keyFor(request) })(request, signal, onText);
  };
}
