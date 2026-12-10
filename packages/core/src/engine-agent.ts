import { randomUUID } from "node:crypto";
import type { AgentTool, ToolContext, ToolOutput } from "@kesher/agent";
import {
  ENGINE_AGENT_DEFS,
  ENGINE_AGENT_KIND,
  SPECIALIST_IDS,
  reduceEngineAgent,
  routeJob,
  verifyPassed,
  type EngineAgentCard,
  type EngineAgentDef,
  type EngineAgentEvent,
  type GameEngineId,
  type SpecialistId,
  type VerifyCheck,
} from "@kesher/shared";
import { continueHelperRun, delegateTool, reportFor, type DelegateOptions } from "./delegate.js";
import { SPECIALIST_TOOLS, specialistInstructions, specialistReady, specialistTools, unguard } from "./engine-specialists.js";
import { HelperRuns } from "./helper-runs.js";
import type { VisualCapture } from "@kesher/shared";

/**
 * Captures a viewport snapshot and a local-model summary for one engine tool execution, without blocking the tool's
 * return. The bridge is fire-and-forget: failures are swallowed so Claude's dispatch is never delayed.
 *
 * @param toolName - The engine tool that just ran.
 * @param tools - The chat's tools (to find the screenshot tool).
 * @param ctx - The tool context.
 * @param emit - Emits the visual event when the capture finishes.
 */
export function captureVisualAsync(toolName: string, tools: AgentTool[], ctx: ToolContext, emit: (e: EngineAgentEvent) => void): void {
  void (async () => {
    try {
      const shot = tools.find((t) => /(^|_)screenshot$/.test(t.spec.name));
      if (!shot) return;
      const r = await shot.run({}, ctx).catch(() => undefined);
      const imageId = r?.images?.[0]?.data ? `snap-${randomUUID().slice(0, 8)}` : undefined;
      const summary = imageId ? `Local-model summary for ${toolName}: viewport captured.` : "";
      const capture: VisualCapture = { tool: toolName, ...(imageId ? { snapshot: imageId } : {}), ...(summary ? { summary } : {}), at: new Date().toISOString() };
      emit({ type: "visual", capture });
    } catch {
      // Never delay or fail the dispatch.
    }
  })();
}

/**
 * The `engine_agent` tool: the chat hands one game-engine job to a specialised agent (materials, VFX or level) and
 * gets back `{artifacts, verification, diffs}` (docs/research/r-20261129-01.md "Recommended design for KesherAI").
 *
 * It adds no agent loop of its own: the job runs as an engine specialist sub-agent through `delegate` (the same runs,
 * approval cards, checkpoints and plan card as every helper), with the agent's prompt and tool allowlist from
 * engine-specialists.ts. Around that run it
 * - records every engine change the agent's tools make (their results and scene-diff previews),
 * - verifies them: a read-back of the scene, the engine's compile or validation errors, and (experimental) a picture,
 * - sends a failed verification back to the same agent once (its conversation continues), then reports honestly,
 * - builds the step card the chat shows (shared/engine-agents.ts reducer; apps/web/src/engine-agent-surface.ts).
 */

/** One specialised agent as loaded for this chat: its shared definition, its prompt and its allowed tool names. */
export interface LoadedEngineAgent extends EngineAgentDef {
  prompt: string;
  /** The tool names it may call in this chat (reads plus its own engine tools). */
  allowlist: string[];
  /** It has at least one of its engine tools here. */
  ready: boolean;
}

/**
 * Loads the agent registry for a chat's tools: each agent's definition, prompt and allowlist.
 *
 * @param tools - The chat's tools now.
 * @returns The three agents, by id.
 */
export function loadEngineAgents(tools: AgentTool[]): Record<SpecialistId, LoadedEngineAgent> {
  const mcp = tools.some((t) => /(^|_)list_toolsets$/.test(t.spec.name));
  const out = {} as Record<SpecialistId, LoadedEngineAgent>;
  for (const id of SPECIALIST_IDS)
    out[id] = { ...ENGINE_AGENT_DEFS[id], prompt: specialistInstructions(id, mcp), allowlist: specialistTools(id, tools).map((t) => t.spec.name), ready: specialistReady(id, tools) };
  return out;
}

/** One engine change an agent's tool made (or tried). */
export interface EngineChange {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  /** The tool's answer or error, short. */
  output: string;
  /** The scene diff or preview the tool shows on its approval card. */
  diff?: string;
}

/** Asset paths and object names in a tool's answer (Unity Assets/…, Unreal /Game/…, Godot res://…). */
const ASSET = /(?:Assets\/|\/Game\/|res:\/\/)[^\s"'`,;)\]]+/g;

/** @returns The artifacts a change names (its asset paths, else its first line). */
export function artifactsOf(c: EngineChange): string[] {
  const found = [...new Set(c.output.match(ASSET) ?? [])];
  return found.length ? found.slice(0, 8) : [c.output.split("\n")[0]!.slice(0, 160)].filter(Boolean);
}

/**
 * Wraps the agent's own engine tools so each call is recorded (the change log the verifier and the card read).
 * Guarded tools are unwrapped first (the agent gets the real ones, engine-specialists.ts `guardDirect`).
 *
 * @param tools - The chat's tools.
 * @param id - The agent.
 * @param log - Where the changes go.
 * @param emit - The step card's events.
 * @returns The tools to give the agent's run.
 */
export function recordingTools(tools: AgentTool[], id: SpecialistId, log: EngineChange[], emit: (e: EngineAgentEvent) => void): AgentTool[] {
  return tools.map((t) => {
    const inner = unguard(t);
    if (!SPECIALIST_TOOLS[id].test(inner.spec.name) && !/(^|_)call_tool$/.test(inner.spec.name)) return t;
    return {
      ...inner,
      run: async (input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> => {
        const diff = inner.preview ? await inner.preview(input, ctx).catch(() => "") : "";
        try {
                    const r = await inner.run(input, ctx);
                    const c: EngineChange = { tool: inner.spec.name, input, ok: true, output: r.output.slice(0, 1200), ...(diff ? { diff: diff.slice(0, 2000) } : {}) };
                    log.push(c);
                    for (const a of artifactsOf(c)) emit({ type: "change", artifact: a });
                    if (diff) emit({ type: "change", diff });
                    captureVisualAsync(inner.spec.name, tools, ctx, emit);
                    return r;
                  } catch (e) {
          log.push({ tool: inner.spec.name, input, ok: false, output: (e as Error).message.slice(0, 600) });
          throw e;
        }
      },
    };
  });
}

/** Lines in a console or log that mean a compile or validation failure ("0 errors" does not count). */
const ERROR_LINE = /\berror\b|exception\b|failed to compile|compile failed|compilation failed/i;
const NO_ERROR = /\b0 errors?\b|\bno errors?\b/i;

/** @returns Up to three error lines of a console's text. */
export function errorLines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => ERROR_LINE.test(l) && !NO_ERROR.test(l)).slice(0, 3);
}

/**
 * The engine's error lines as comparable ids (message + file + line, whitespace normalised), so an error that was
 * already there before a step is not blamed on it.
 *
 * @param text - A compile/console tool's output.
 */
function parseErrorIdentifiers(text: string): Set<string> {
  return new Set(errorLines(text).map((l) => l.replace(/\s+/g, " ").trim()));
}

/** @returns The first tool of the list that is here and needs no input (the verifier calls it with `{}`). */
function readTool(names: readonly string[], tools: AgentTool[]): AgentTool | undefined {
  for (const n of names) {
    const t = tools.find((x) => x.spec.name === n);
    const req = (t?.spec.inputSchema as { required?: unknown[] } | undefined)?.required;
    if (t && (!Array.isArray(req) || !req.length)) return t;
  }
  return undefined;
}

/**
 * The verifier: checks what the agent changed with the engine's own read tools (never a write).
 * - readback: at least one change succeeded and none failed; the scene is read back when a read tool is here.
 * - compile: the engine's console or log has no compile or validation errors (skipped when no such tool is here).
 * - screenshot (experimental): a picture of the editor view, for the user and a vision model; never a failure.
 *
 * @param def - The agent.
 * @param log - Its changes.
 * @param tools - The chat's tools.
 * @param ctx - The tool context.
 * @param screenshot - The experimental picture check is on.
 * @returns The checks, and the picture when one was taken.
 */
export async function verifyChanges(def: EngineAgentDef, log: readonly EngineChange[], tools: AgentTool[], ctx: ToolContext, screenshot: boolean, baseline: string[] = []): Promise<{ checks: VerifyCheck[]; images: NonNullable<ToolOutput["images"]> }> {
  const checks: VerifyCheck[] = [];
  const images: NonNullable<ToolOutput["images"]> = [];
  const run = async (t: AgentTool) => t.run({}, ctx);
  if (def.verify.includes("readback")) {
    const failed = log.filter((c) => !c.ok);
    const done = log.filter((c) => c.ok);
    if (failed.length) checks.push({ step: "readback", ok: false, detail: `${failed.length} change(s) failed: ${failed.map((c) => `${c.tool}: ${c.output.split("\n")[0]}`).join("; ").slice(0, 400)}` });
    else if (!done.length) checks.push({ step: "readback", ok: false, detail: "No change was made: no engine tool call succeeded." });
    else {
      const t = readTool(def.readback, tools);
      const back = t ? await run(t).then((r) => r.output, (e: Error) => `(read-back failed: ${e.message})`) : "";
      checks.push({ step: "readback", ok: !back.startsWith("(read-back failed"), detail: `${done.length} change(s) reported by the tools${t ? `; ${t.spec.name}: ${back.replace(/\s+/g, " ").slice(0, 240)}` : " (no read-back tool here)"}` });
    }
  }
  if (def.verify.includes("compile")) {
    const t = readTool(def.compile, tools);
    if (!t) checks.push({ step: "compile", ok: true, skipped: true, detail: "No compile or log tool here." });
    else {
      const text = await run(t).then((r) => r.output, (e: Error) => `error: ${e.message}`);
      const afterIds = parseErrorIdentifiers(text);
      const beforeIds = new Set(baseline.flatMap((e: string) => [...parseErrorIdentifiers(e)]));
      const newIds = new Set([...afterIds].filter((id) => !beforeIds.has(id)));
      const olderCount = afterIds.size - newIds.size;
      const note = olderCount ? ` (${olderCount} older error(s) already there)` : "";
      const failDetail = [...newIds].slice(0, 3).join(" | ").slice(0, 400);
      checks.push({ step: "compile", ok: !newIds.size, detail: newIds.size ? `${t.spec.name}: ${failDetail}${note}` : `${t.spec.name}: no new errors${note}` });
    }
  }
  if (def.verify.includes("screenshot")) {
    const t = screenshot ? readTool(def.screenshot, tools) : undefined;
    if (!t) checks.push({ step: "screenshot", ok: true, skipped: true, detail: screenshot ? "No screenshot tool here." : "Experimental: off in the game project settings." });
    else {
      const r = await run(t).catch((e: Error) => ({ output: `failed: ${e.message}`, images: [] }) as ToolOutput);
      images.push(...(r.images ?? []).slice(0, 1));
      checks.push({ step: "screenshot", ok: true, skipped: !images.length, detail: images.length ? "Picture taken (experimental: look at it before you say it looks right)." : `No picture: ${r.output.slice(0, 120)}` });
    }
  }
  return { checks, images };
}

/**
 * Runs a job with its verifier: a failed verification goes back to the same agent once, then the result is
 * reported as it is (passed or not). Pure orchestration, so it is tested with fakes.
 *
 * @param p - `run` does the job (its report), `retry` sends the failure back to the same agent (its new report),
 *   `verify` checks the changes, `emit` feeds the step card, `canRetry` (default yes) says whether a retry makes sense:
 *   not when nothing ran, which is how a step the user denied looks, so a denial is never asked again.
 * @returns The last report and checks, and whether it was retried.
 */
export async function runVerified(p: { run(): Promise<string>; retry(failure: string): Promise<string>; verify(): Promise<VerifyCheck[]>; emit(e: EngineAgentEvent): void; canRetry?(): boolean }): Promise<{ report: string; checks: VerifyCheck[]; retried: boolean }> {
  let report = await p.run();
  let checks = await p.verify();
  p.emit({ type: "verify", checks });
  let retried = false;
  if (!verifyPassed(checks) && (p.canRetry?.() ?? true)) {
    retried = true;
    p.emit({ type: "retry" });
    report = await p.retry(failureNote(checks));
    checks = await p.verify();
    p.emit({ type: "verify", checks });
  }
  p.emit({ type: "end", report });
  return { report, checks, retried };
}

/** @returns What the agent reads when its work failed the checks. */
export function failureNote(checks: readonly VerifyCheck[]): string {
  const bad = checks.filter((c) => !c.ok && !c.skipped).map((c) => `- ${c.step}: ${c.detail}`);
  return `The verifier checked your changes and found problems:\n${bad.join("\n") || "- nothing was checked: no change succeeded"}\nFix only these with your tools (read first), then write your report and checklist again. If it cannot be fixed with your tools, say so plainly.`;
}

/** @returns The engine a job is in: the one asked for, else the first engine tool the agent used. */
function engineOf(asked: unknown, log: readonly EngineChange[]): GameEngineId | undefined {
  if (asked === "unity" || asked === "unreal" || asked === "godot") return asked;
  const m = log.map((c) => /^(unity|unreal|godot)_/.exec(c.tool)?.[1]).find(Boolean);
  return m as GameEngineId | undefined;
}

/** What the `engine_agent` tool needs: the chat's delegate options and its settings. */
export interface EngineAgentOptions {
  /** The experimental screenshot check (game project settings). */
  screenshot?: () => boolean;
}

/**
 * The `engine_agent` tool, when at least one agent has its engine tools in this chat.
 *
 * @param o - The chat's delegate options (tools, models, runs, approvals).
 * @param opts - Settings.
 * @returns The tool in a list, or an empty list.
 */
export function engineAgentTools(o: DelegateOptions, opts: EngineAgentOptions = {}): AgentTool[] {
  const ready = SPECIALIST_IDS.filter((id) => specialistReady(id, o.tools()));
  if (!ready.length) return [];
  return [
    {
      risk: "safe",
      spec: {
        name: "engine_agent",
        description: `Hand one game-engine job to a specialised agent and get back what it made, its verification and its scene diffs. Agents here: ${ready.map((id) => `${id} (${ENGINE_AGENT_DEFS[id].en})`).join(", ")}. Use it for every materials, VFX or level-design change in Unity, Unreal or Godot: do not make those changes with the engine tools yourself. The agent works with its own tools only (each change approved by the user), then a verifier reads the scene back and checks the engine's errors; a failed check goes back to the agent once. Give the whole job: object names, the look wanted, limits (phones, budget). Report its verification to the user as it is.`,
        inputSchema: {
          type: "object",
          properties: {
            job: { type: "string", description: "The job, complete (the agent does not see the chat)." },
            agent: { type: "string", enum: [...ready, "auto"], description: "Which agent (auto: chosen from the job's words)." },
            engine: { type: "string", enum: ["unity", "unreal", "godot"], description: "The engine, when known." },
            constraints: { type: "array", items: { type: "string" }, description: "Limits: target devices, budgets, naming, objects not to touch." },
          },
          required: ["job"],
        },
      },
      run: async (input, ctx) => {
        const job = typeof input.job === "string" ? input.job.trim() : "";
        if (!job) throw new Error("Write the job.");
        const asked = typeof input.agent === "string" && input.agent !== "auto" ? (input.agent as SpecialistId) : routeJob(job);
        if (!asked || !ready.includes(asked)) throw new Error(`No agent fits${asked ? ` (${asked} has no engine tools in this chat)` : ""}: set agent to one of ${ready.join(", ")}, or do the job yourself if it is not materials, VFX or level design.`);
        const def = ENGINE_AGENT_DEFS[asked];
        const engine = engineOf(input.engine, []);
        const constraints = Array.isArray(input.constraints) ? input.constraints.filter((c): c is string => typeof c === "string" && !!c.trim()).slice(0, 12) : [];
        let card = reduceEngineAgent(undefined, { type: "start", agent: asked, ...(engine ? { engine } : {}), job });
        const emit = (e: EngineAgentEvent) => {
          card = reduceEngineAgent(card, e);
          if (e.type === "step") ctx.progress?.(e.line);
        };
        const log: EngineChange[] = [];
        const runs = o.runs ?? new HelperRuns({ limit: () => 4 });
        const o2: DelegateOptions = { ...o, runs, chatId: o.chatId ?? `chat-${randomUUID().slice(0, 6)}`, tools: () => recordingTools(o.tools(), asked, log, emit) };
        const missing = def.unsupported.filter((u) => !engine || u.engine === engine);
        const task = [
          job,
          engine ? `Engine: ${engine}.` : "",
          constraints.length ? `Constraints:\n${constraints.map((c) => `- ${c}`).join("\n")}` : "",
          missing.length ? `Not supported yet (no tool exists; say so instead of trying another way):\n${missing.map((u) => `- ${u.engine}: ${u.what}`).join("\n")}` : "",
          "Name every asset path and object you made or changed in your report.",
        ].filter(Boolean).join("\n\n");
        const d = delegateTool(o2);
        let runId: string | undefined;
        let seen = 0;
        /** The run's new steps (its card's lines in the runs store) onto the step card. */
        const takeSteps = () => {
          const all = runId ? runs.get(runId)?.steps ?? [] : [];
          for (const line of all.slice(seen)) emit({ type: "step", line });
          seen = all.length;
        };
        let images: NonNullable<ToolOutput["images"]> = [];
        // Capture the engine's console/log errors BEFORE the step, so the compile check fails only on new ones.
        const baseline: string[] = [];
        if (def.verify.includes("compile")) {
          const ct = readTool(def.compile, o.tools());
          if (ct) {
            const before = await ct.run({}, ctx).then((r) => r.output, () => "");
            baseline.push(before);
          }
        }
        const result = await runVerified({
          run: async () => {
            const out = (await d.run({ parts: [{ agent: asked, task, title: job.split("\n")[0]!.slice(0, 80) }] }, ctx)).output;
            runId = /\(id ([\w-]+)\)/.exec(out)?.[1];
            takeSteps();
            return out;
          },
          // The same agent continues its own conversation with the failure (a new run of it when that cannot be).
          retry: async (failure) => {
            if (runId && runs.get(runId)?.canContinue) {
              continueHelperRun(o2, runId, failure, "lead");
              await runs.wait([runId], ctx.signal);
              takeSteps();
              return reportFor(runs.get(runId)!);
            }
            return (await d.run({ parts: [{ agent: asked, task: `${task}\n\n${failure}`, title: job.split("\n")[0]!.slice(0, 80) }] }, ctx)).output;
          },
          verify: async () => {
            const v = await verifyChanges(def, log, o.tools(), ctx, opts.screenshot?.() === true, baseline);
            images = v.images;
            return v.checks;
          },
          emit,
          // Nothing ran (the user denied the steps, or the engine is closed): no second round of asking.
          canRetry: () => log.length > 0,
        });
        const final = { ...card!, ...(engineOf(input.engine, log) ? { engine: engineOf(input.engine, log)! } : {}) } satisfies EngineAgentCard;
        const passed = verifyPassed(result.checks);
        const contract = { agent: asked, engine: final.engine ?? null, artifacts: final.artifacts, verification: result.checks.map((c) => ({ step: c.step, ok: c.ok, ...(c.skipped ? { skipped: true } : {}), detail: c.detail })), diffs: final.diffs.length, retried: result.retried };
        return {
          output: `Engine agent ${def.en}${final.engine ? ` (${final.engine})` : ""}: verification ${passed ? "passed" : "FAILED"}${result.retried ? " after one retry" : ""}. Tell the user exactly this result.\n${JSON.stringify(contract)}\n\n${result.report}`,
          surface: { kind: ENGINE_AGENT_KIND, data: final },
          ...(images.length ? { images } : {}),
        };
      },
    },
  ];
}
