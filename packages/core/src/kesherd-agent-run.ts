/**
 * The app's side of a GhostCLI or Gemini code run for the engine in kesherd: `agent.plan` says whether the task may be
 * sent and on which models, and `coder.run` is checked again on the exact text before it is sent. kesherd owns the
 * work folder, the daily counts and the cooldowns; the keys, the content checks and the model lists stay here. What
 * cannot be checked is not sent.
 */
import { GHOSTCLI_DEFAULTS, GEMINI_CODE_DEFAULTS, OPENCODE_PROVIDER, RELAY_PROVIDERS, allowedRelayBands, freeProviderOf, inboxModelAllowed, nextAllowedBand, relayProviderOf, trainingRiskOf, type InboxSettings, type InboxTaskView, type RelayHourBand } from "@kesher/shared";
import { geminiModelOf, ghostcliModelOrder, sendChecks, type SentTask } from "./inbox-agent-send.js";
import { relayRuleMark, type TaskInboxDeps } from "./inbox-runner.js";
import { taskSize } from "./task-inbox.js";

/** What the engine asks `agent.plan`. */
export interface AgentPlanAsk {
  agent: string;
  task: InboxTaskView;
  /** Exactly the text a run would send. */
  prompt: string;
  /** GhostCLI's hour bands, when kesherd's state file has them. */
  relayHours?: { bands?: RelayHourBand[] };
}

/** `wait`: nothing is sent now; `refuse`: this agent may not get the task (`claude`: it goes to Claude instead). */
export type AgentPlan = { wait: string } | { refuse: string; claude: boolean } | { models: Array<{ id: string; mayTrain: boolean }>; thinking?: string };

type Coder = TaskInboxDeps["coder"];
type Me = { username?: string; home?: string };

const sized = (t: InboxTaskView): SentTask => ({ ...t, size: taskSize(t) }) as SentTask;

/**
 * @param ask - The task and the text.
 * @param settings - The inbox settings now.
 * @param coder - The app's connections.
 * @param me - This computer's user name and home folder.
 * @param now - The time (ms).
 */
export async function planAgentRun(ask: AgentPlanAsk, settings: Partial<InboxSettings>, coder: Coder, me: Me = {}, now = Date.now()): Promise<AgentPlan> {
  const { agent, task: t, prompt } = ask;
  if (agent !== "ghostcli" && agent !== "gemini-code") throw new Error(`This KesherAI cannot plan a run of ${agent}.`);
  if (!t || typeof prompt !== "string") throw new Error("The engine sent no task to check.");
  const gh = agent === "ghostcli";
  const s = gh ? (settings.ghostcli ?? GHOSTCLI_DEFAULTS) : (settings.geminiCode ?? GEMINI_CODE_DEFAULTS);
  if (!s.enabled) return { wait: gh ? "GhostCLI is off (Settings > Task inbox > GhostCLI)." : "Gemini code is off (Settings > Task inbox)." };
  if (t.kind === "research") return { wait: gh ? "GhostCLI research is not available here." : "Gemini code takes code tasks only." };
  const conn = coder?.free?.[gh ? "ghostcli" : "gemini"];
  if (!conn?.ready()) return { wait: gh ? "Waiting for the GhostCLI connection: add it with your key (Settings > Connections)." : "Waiting for the Gemini connection: add your free key (Settings > Connections)." };
  const thinking = s.thinking ? { thinking: s.thinking } : {};
  const checks = sendChecks(agent, sized(t), prompt, settings.geminiCode?.freeTrainingOk ?? GEMINI_CODE_DEFAULTS.freeTrainingOk, me);
  if (gh) {
    // Security tasks go to Claude (Roee): the block reason stays in the note.
    if (!checks.relayOk) return { refuse: `not sent to GhostCLI: the task's text looks sensitive (the privacy scan found something)${relayRuleMark(t, prompt, me)}`, claude: true };
    const wait = goodHoursWait(settings, ask.relayHours?.bands ?? [], now);
    if (wait) return { wait };
    const listed: string[] = [];
    for (const r of RELAY_PROVIDERS) {
      const c = coder?.free?.[r.id];
      if (c?.ready()) listed.push(...r.pick(await c.models()));
    }
    const order = ghostcliModelOrder((s as typeof GHOSTCLI_DEFAULTS).models, listed, t.model).filter((m) => relayProviderOf(m) && inboxModelAllowed(m, false, true));
    if (!order.length) return { wait: "GhostCLI has no model to offer now (check its key in Settings > Connections)." };
    return { models: order.map((id) => ({ id, mayTrain: !!trainingRiskOf(id) })), ...thinking };
  }
  if (taskSize(t) === "L") return { refuse: "too large for Gemini code (it takes S and M tasks only)", claude: true };
  if (!checks.trainOk) {
    const why = !checks.clean ? `the task's text looks sensitive (the privacy scan found something)${relayRuleMark(t, prompt, me)}` : (settings.geminiCode?.freeTrainingOk ?? GEMINI_CODE_DEFAULTS.freeTrainingOk) === false ? "sending to a service that may train is off (Settings > Task inbox)" : (checks.safeTrain.why ?? "not safe for a service that may train");
    return { refuse: `Not sent to Gemini code: ${why}.`, claude: false };
  }
  const model = geminiModelOf(settings.geminiCode);
  return { models: [{ id: model, mayTrain: !!trainingRiskOf(model) }], ...thinking };
}

/** The note while GhostCLI waits for its next good hours, or undefined. */
function goodHoursWait(settings: Partial<InboxSettings>, bands: readonly RelayHourBand[], now: number): string | undefined {
  const gc = settings.ghostcli ?? GHOSTCLI_DEFAULTS;
  if (gc.goodHoursOnly === false) return undefined;
  const tz = new Date(now).getTimezoneOffset();
  const next = nextAllowedBand(allowedRelayBands(bands, gc.hours).allowed, now, tz);
  if (!next) return undefined;
  const clock = new Date(next.start - tz * 60_000).toISOString().slice(11, 16);
  return `ממתין לשעות הטובות של GhostCLI (מ-${clock}) / Waiting for GhostCLI's good hours (from ${clock})`;
}

/**
 * The last guard of `coder.run`: throws unless the model may get this exact text. A run that names no agent (OpenCode Go)
 * never reaches GhostCLI's relay or another free service.
 *
 * @param ask - The run as kesherd sent it: `model`, `prompt`, and for another agent `agent`, `task` and `run`.
 * @param settings - The inbox settings now.
 * @param me - This computer's user name and home folder.
 */
export function checkAgentRun(ask: Record<string, unknown>, settings: Partial<InboxSettings>, me: Me = {}): void {
  const model = typeof ask.model === "string" ? ask.model : "";
  const refuse = (): never => {
    throw new Error(`The task inbox may not use ${model} for this task.`);
  };
  const free = freeProviderOf(model)?.id;
  if (ask.agent === undefined) {
    if (relayProviderOf(model) || (free && free !== OPENCODE_PROVIDER)) refuse();
    return;
  }
  const t = ask.task as InboxTaskView | undefined;
  const run = ask.run as { executor?: unknown; taskId?: unknown } | undefined;
  const prompt = ask.prompt;
  if ((ask.agent !== "ghostcli" && ask.agent !== "gemini-code") || !t || typeof prompt !== "string" || run?.executor !== ask.agent || run.taskId !== t.id || t.kind === "research") return refuse();
  const training = settings.geminiCode?.freeTrainingOk ?? GEMINI_CODE_DEFAULTS.freeTrainingOk;
  const checks = sendChecks(ask.agent, sized(t), prompt, training, me);
  if (ask.agent === "ghostcli") {
    if (!(settings.ghostcli ?? GHOSTCLI_DEFAULTS).enabled || !relayProviderOf(model) || !checks.relayOk) refuse();
  } else if (!(settings.geminiCode ?? GEMINI_CODE_DEFAULTS).enabled || model !== geminiModelOf(settings.geminiCode) || taskSize(t) === "L" || !checks.trainOk) refuse();
  if (!inboxModelAllowed(model, checks.trainOk, checks.relayOk)) refuse();
}
