import { z } from "zod";

/**
 * Zod-validated JSON contracts between the roles of a model team (research 1.12, "models talking to each other":
 * planner / worker / critic, as in `packages/agent/src/debate.ts` and `fanout.ts`). Every role that hands work on
 * answers with one of these small JSON objects instead of prose, so the next role gets validated facts and the
 * inter-agent message size drops (see {@link contractSize}). The `parse*` helpers are tolerant of what small local
 * models really write (markdown fences, prose around the object, snake_case keys) and return `{ ok: false }` when
 * the Zod contract is violated, so the caller can ask the role again (fail validation, then retry).
 */

/** Caps shared by every contract, so one role can never flood the next with a huge object. */
export const ROLE_CONTRACT_LIMITS = {
  requestChars: 20_000,
  contextChars: 40_000,
  questionChars: 500,
  subtaskChars: 500,
  maxSubtasks: 6,
  summaryChars: 1_000,
  maxFindings: 8,
  findingChars: 300,
  maxFileRefs: 10,
  fileRefChars: 300,
  maxOpenQuestions: 5,
  openQuestionChars: 200,
  maxIssues: 5,
  issueChars: 300,
  focusChars: 300,
} as const;

/** A file path inside the project: relative, no `..`, no drive or root, no control characters. */
const SAFE_PROJECT_PATH = /^(?!.*(?:\.\.|[a-zA-Z]:[\\/]|[\\/]))[^\x00-\x1f\\]+$/u;

/* ---------------------------------- planner ---------------------------------- */

/** What the planner receives: the user's request plus optional context, in one object. */
export const PlannerTaskInputSchema = z.object({
  /** The user's request, verbatim. */
  request: z.string().min(1).max(ROLE_CONTRACT_LIMITS.requestChars),
  /** Optional extra context (chat summary, pinned facts). */
  context: z.string().max(ROLE_CONTRACT_LIMITS.contextChars).optional(),
  /** Language the plan should be written in, e.g. `"he"`. */
  language: z.string().max(8).optional(),
  /** How many subtasks to plan (3-6). */
  maxSubtasks: z.number().int().min(3).max(ROLE_CONTRACT_LIMITS.maxSubtasks).optional(),
});

/** What the planner receives; see {@link PlannerTaskInputSchema}. */
export type PlannerTaskInput = z.infer<typeof PlannerTaskInputSchema>;

/** One subtask the planner hands to a worker. */
export const PlannerSubtaskSchema = z.object({
  /** Short stable id, e.g. `"q1"`. */
  id: z.string().min(1).max(40),
  /** The small independent question for one worker. */
  question: z.string().min(1).max(ROLE_CONTRACT_LIMITS.subtaskChars),
});

/** One subtask the planner handed out; see {@link PlannerSubtaskSchema}. */
export type PlannerSubtask = z.infer<typeof PlannerSubtaskSchema>;

/** What the planner returns: a short list of subtasks, nothing else (summary-only, no prose answer). */
export const PlannerPlanSchema = z.object({
  subtasks: z.array(PlannerSubtaskSchema).min(1).max(ROLE_CONTRACT_LIMITS.maxSubtasks),
  /** One line on what the whole answer should focus on. */
  focus: z.string().max(ROLE_CONTRACT_LIMITS.focusChars).optional(),
});

/** What the planner returns; see {@link PlannerPlanSchema}. */
export type PlannerPlan = z.infer<typeof PlannerPlanSchema>;

/* ---------------------------------- worker ----------------------------------- */

/** The task payload handed to one worker (one subtask of the planner's plan). */
export const WorkerTaskSchema = z.object({
  /** The subtask id from {@link PlannerSubtaskSchema}. */
  id: z.string().min(1).max(40),
  /** The worker's own question. */
  question: z.string().min(1).max(ROLE_CONTRACT_LIMITS.questionChars),
  /** The original user request, for context. */
  request: z.string().min(1).max(ROLE_CONTRACT_LIMITS.requestChars),
  /** Language the report should be written in. */
  language: z.string().max(8).optional(),
});

/** The task payload handed to one worker; see {@link WorkerTaskSchema}. */
export type WorkerTask = z.infer<typeof WorkerTaskSchema>;

/**
 * What a worker returns: a summary-only report (findings, file refs, confidence, open questions), never raw prose.
 * Same shape as the fan-out role report in `packages/agent/src/role-report.ts`, as a Zod contract.
 */
export const WorkerReportSchema = z.object({
  /** Which task this answers (the {@link WorkerTaskSchema.id}). */
  taskId: z.string().min(1).max(40),
  /** The one-paragraph summary of the answer to the question. */
  summary: z.string().min(1).max(ROLE_CONTRACT_LIMITS.summaryChars),
  /** Short factual findings. */
  findings: z.array(z.string().min(1).max(ROLE_CONTRACT_LIMITS.findingChars)).max(ROLE_CONTRACT_LIMITS.maxFindings),
  /** Project files the findings rely on (safe relative paths only). */
  fileRefs: z.array(z.string().min(1).max(ROLE_CONTRACT_LIMITS.fileRefChars).regex(SAFE_PROJECT_PATH, "not a project-relative path")).max(ROLE_CONTRACT_LIMITS.maxFileRefs),
  /** How sure the worker is, clamped by the schema to 0-1. */
  confidence: z.number().min(0).max(1),
  /** What is still unknown. */
  openQuestions: z.array(z.string().min(1).max(ROLE_CONTRACT_LIMITS.openQuestionChars)).max(ROLE_CONTRACT_LIMITS.maxOpenQuestions),
});

/** What a worker returns; see {@link WorkerReportSchema}. */
export type WorkerReport = z.infer<typeof WorkerReportSchema>;

/* ---------------------------------- critic ----------------------------------- */

/** One problem the critic found in the worker's answer. */
export const CriticIssueSchema = z.object({
  severity: z.enum(["low", "medium", "high"]),
  /** One short line: what is wrong and what to change. */
  text: z.string().min(1).max(ROLE_CONTRACT_LIMITS.issueChars),
});

/** One problem the critic found; see {@link CriticIssueSchema}. */
export type CriticIssue = z.infer<typeof CriticIssueSchema>;

/** What the critic returns: accept or a short list of fixes (summary-only feedback). */
export const CriticFeedbackSchema = z.object({
  /** True when the answer is good as it is. */
  ok: z.boolean(),
  /** What to fix, empty (or absent) when ok. At most 5 short issues. */
  issues: z.array(CriticIssueSchema).max(ROLE_CONTRACT_LIMITS.maxIssues).default([]),
  /** One-line reason for the verdict. */
  summary: z.string().max(ROLE_CONTRACT_LIMITS.focusChars).optional(),
});

/** What the critic returns; see {@link CriticFeedbackSchema}. */
export type CriticFeedback = z.infer<typeof CriticFeedbackSchema>;

/* ---------------------------------- parsing ---------------------------------- */

/** A successful parse of a role's JSON output. */
export type ContractParseOk<T> = { ok: true; value: T };
/** A failed parse: the Zod contract was violated, the caller should ask the role again. */
export type ContractParseFail = { ok: false; error: string };
/** Result of parsing one role's reply; see {@link parsePlannerPlan}, {@link parseWorkerReport}, {@link parseCriticFeedback}. */
export type ContractParseResult<T> = ContractParseOk<T> | ContractParseFail;

/** Pulls the first JSON object out of a model reply: fenced block or prose around it. Returns undefined when none. */
function extractJsonObject(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  const body = fenced ? fenced[1]! : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** snake_case keys of small local models to the camelCase keys of the contracts. */
function camelKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camelKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        const ck = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
        return [k === ck ? ck : ck, camelKeys(x)];
      }),
    );
  }
  return v;
}

/** Runs one contract parser: extract the JSON object, normalize keys, safeParse, report the first violation. */
function parseContract<T>(text: string, schema: z.ZodType<T>): ContractParseResult<T> {
  const raw = extractJsonObject(text);
  if (raw === undefined) return { ok: false, error: "no JSON object in the reply" };
  const r = schema.safeParse(camelKeys(raw));
  if (!r.success) {
    const issue = r.error.issues[0];
    return { ok: false, error: issue ? `${issue.path.join(".") || "root"}: ${issue.message}` : "invalid" };
  }
  return { ok: true, value: r.data };
}

/**
 * Parses the planner's reply into a {@link PlannerPlan}. On `{ ok: false }` the reply violated the contract and the
 * planner should be asked again.
 *
 * @param text - What the planner wrote.
 * @returns The plan, or the first contract violation.
 */
export function parsePlannerPlan(text: string): ContractParseResult<PlannerPlan> {
  return parseContract(text, PlannerPlanSchema);
}

/**
 * Parses a worker's reply into a {@link WorkerReport}. On `{ ok: false }` the reply violated the contract and the
 * worker should be asked again.
 *
 * @param text - What the worker wrote.
 * @returns The report, or the first contract violation.
 */
export function parseWorkerReport(text: string): ContractParseResult<WorkerReport> {
  return parseContract(text, WorkerReportSchema);
}

/**
 * Parses the critic's reply into {@link CriticFeedback}. On `{ ok: false }` the reply violated the contract and the
 * critic should be asked again.
 *
 * @param text - What the critic wrote.
 * @returns The feedback, or the first contract violation.
 */
export function parseCriticFeedback(text: string): ContractParseResult<CriticFeedback> {
  return parseContract(text, CriticFeedbackSchema);
}

/**
 * The size a validated contract message takes on the wire (its JSON), for comparing against raw prose forwarding.
 *
 * @param value - A validated contract value.
 * @returns JSON length in characters.
 */
export function contractSize(value: unknown): number {
  return JSON.stringify(value).length;
}
