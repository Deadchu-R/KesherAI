/**
 * The engine agent chat surface (surfaces.ts; design board EngineAgentStepCard, desktop + phone): the step card of a
 * specialised engine agent's job, with no React here so it is tested on its own. The data is what the `engine_agent`
 * tool puts in its result's `surface` field (`kind: "engine-agent"`, packages/core/src/engine-agent.ts), built with
 * the shared reducer (packages/shared/src/engine-agents.ts): the agent, the engine, its steps, the verification
 * (✓ / ✗ / –) and the scene diffs. The phone sees the whole card and asks the chat; changes run on the PC.
 */
import { ENGINE_AGENT_KIND, SPECIALISTS, parseEngineAgentCard, verifyPassed, type EngineAgentCard, type VerifyCheck, type VerifyStep } from "@kesher/shared";
import type { ChatSurface, ResultExtra } from "./surfaces";

/** The checks' names, in both languages. */
export const CHECK_NAMES: Readonly<Record<VerifyStep, { he: string; en: string }>> = {
  readback: { he: "קריאה חוזרת של מה שהשתנה", en: "Read-back of what changed" },
  compile: { he: "קומפילציה ושגיאות במנוע", en: "Compile and engine errors" },
  screenshot: { he: "תמונה מהעורך (ניסיוני)", en: "Editor picture (experimental)" },
};

/** The engines' names on the card. */
export const ENGINE_NAMES = { unity: "Unity", unreal: "Unreal", godot: "Godot" } as const;

/** @returns The mark a check shows: ✓ passed, ✗ failed, – did not run. */
export function checkMark(c: VerifyCheck): "✓" | "✗" | "–" {
  return c.skipped ? "–" : c.ok ? "✓" : "✗";
}

/** @returns The card's headline state: running, checking, verified or failed (in the locale's words). */
export function cardState(d: EngineAgentCard, he: boolean): { text: string; tone: "run" | "ok" | "bad" } {
  if (d.state === "running") return { text: he ? (d.retried ? "מתקן אחרי בדיקה…" : "עובד…") : d.retried ? "Fixing after a check…" : "Working…", tone: "run" };
  if (d.state === "verifying") return { text: he ? "בודק…" : "Checking…", tone: "run" };
  const ok = d.state === "done" && verifyPassed(d.verification);
  const again = d.retried ? (he ? " (אחרי ניסיון נוסף)" : " (after one retry)") : "";
  return ok ? { text: (he ? "נבדק ✓" : "Verified ✓") + again, tone: "ok" } : { text: (he ? "הבדיקה נכשלה ✗" : "Check failed ✗") + again, tone: "bad" };
}

/** @returns The agent's name and icon. */
export function agentTitle(d: EngineAgentCard, he: boolean): string {
  const s = SPECIALISTS[d.agent];
  return `${s.icon} ${he ? s.he : s.en}`;
}

/**
 * The item an `engine_agent` step made.
 *
 * @param tool - The tool's name.
 * @param ok - It succeeded.
 * @param extra - Its surface data.
 * @returns The item, or undefined when the step is not one.
 */
export function engineAgentFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "engine_agent" || !ok || extra?.surface?.kind !== ENGINE_AGENT_KIND) return undefined;
  const d = parseEngineAgentCard(extra.surface.data);
  if (!d) return undefined;
  return { kind: "engine-agent", id: `${d.agent}-${d.job.slice(0, 40)}`, title: `${SPECIALISTS[d.agent].en}: ${d.job.split("\n")[0]!.slice(0, 60)}`, data: JSON.stringify(d) };
}

/** The engine agent surface: the step card in the message and its details panel; the phone views and asks. */
export const engineAgentSurface: ChatSurface = {
  id: "engine-agent",
  title: { he: "סוכן מנוע", en: "Engine agent" },
  kinds: ["engine-agent"],
  fromResult: (tool, ok, _output, extra) => engineAgentFromResult(tool, ok, extra),
  card: () => import("./EngineAgentCard").then((m) => ({ default: m.EngineAgentStepCard })),
  panel: () => import("./EngineAgentCard").then((m) => ({ default: m.EngineAgentPanel })),
  panelClass: "ea-panel",
  tools: ["engine_agent"],
  phone: "view+ask",
  versions: "none",
};
