/**
 * change_setting (audit F12, like Locally Uncensored 3.0.8): the user asks the chat to change one of KesherAI's
 * settings ("keep meeting recordings for a week", "use Qwen for pictures") and the chat does it, always after an
 * approval card that shows the old and the new value. Only a short list of settings can change this way; access,
 * keys, remote-control access, permissions and business settings never can (they stay in Settings).
 */
import type { AgentTool } from "@kesher/agent";
import { CODEX_DEFAULTS, CLAUDE_DEFAULTS, CLAUDE_EFFORTS, CODEX_EFFORTS, isCodexModel } from "@kesher/shared";
import type { KesherConfig } from "./config.js";

/** One setting the chat may change: what it means, and how a value is checked. */
interface Settable {
  about: string;
  /** The checked value, or an error message. */
  check(v: unknown): { value: unknown } | { error: string };
}

const bool = (about: string): Settable => ({ about, check: (v) => (typeof v === "boolean" ? { value: v } : v === "true" || v === "false" ? { value: v === "true" } : { error: "Give true or false." }) });
const int = (about: string, min: number, max: number): Settable => ({
  about,
  check: (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? { value: n } : { error: `Give a whole number from ${min} to ${max}.` };
  },
});

/** Kinds of model the active-models settings have. */
const MODEL_KINDS = ["chat", "image", "video", "music", "speech-to-text", "text-to-speech", "embedding", "3d"];

const codexModel = (about: string, valid: (model: string) => boolean): Settable => ({
  about,
  check: (v) => typeof v === "string" && (v.trim() === "" || valid(v.trim()))
    ? { value: v.trim() }
    : { error: "Enter a model ID or an empty string. הזינו מזהה מודל או מחרוזת ריקה." },
});
const codexEffort = (about: string): Settable => ({
  about,
  check: (v) => (CODEX_EFFORTS as readonly unknown[]).includes(v)
    ? { value: v }
    : { error: "Choose low, medium or high. בחרו low, medium או high." },
});
const dailyCap = (about: string, max: number): Settable => ({
  about,
  check: (v) => {
    const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : v;
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max
      ? { value: n }
      : { error: `Enter a whole number from 0 to ${max}. הזינו מספר שלם בין 0 ל־${max}.` };
  },
});

/** The settings the chat may change, by key. */
export const SETTABLE: Record<string, Settable> = {
  // Settings › Model team (PUT /api/model-team); choosing model files stays there.
  "shortAnswers": bool("Keep answers short like Claude, on local models (default on). תשובות קצרות."),
  "shortAnswerLines": int("The most lines of a short answer (default 25). אורך תשובה בשורות.", 10, 100),
  "smallTurns": bool("Simple messages go to a smaller model beside the main one (default on). מודל קטן להודעות פשוטות."),
  "toolCap": int("The most tools offered to the model in one turn. כמה כלים מוצעים למודל.", 8, 80),
  "stopOnLowMemory": bool("Stop a run when this computer's memory is nearly full (default on). לעצור כשהזיכרון נגמר."),
  "chat.runGuardAdvise": bool("The run guard advises a chat that repeats itself (default on). עצה לצ'אט שנתקע בלולאה."),
  "chat.outputFilter": {
    about: "The noise filter for command output in chats: off, light (default), normal or strict. סינון פלט של פקודות.",
    check: (v) => (v === "off" || v === "light" || v === "normal" || v === "strict" ? { value: v } : { error: "Choose off, light, normal or strict. בחרו off, light, normal או strict." }),
  },
  "kesherd.enabled": bool("kesherd (the Rust service beside the app): the desktop app starts it when its program is installed, and the health page shows its version."),
  "computer.visionGpu": int("The graphics card (number from 0) the screen-reading (vision) model keeps to on a PC with two cards; -1: the usual choice. Applies from its next picture. כרטיס המסך של מודל הראייה.", -1, 15),
  "engines.noDayLoads": bool("No local model loads on its own between 08:00 and 23:00 unless you acted (off: allowed by day too)."),
  "meetings.keepRecording": bool("Keep meeting recordings (off: deleted after the write-up)."),
  "meetings.keepRecordingDays": int("How many days a kept meeting recording stays.", 1, 3650),
  "meetings.speakers": bool("Tell the people on a call apart."),
  "notifications.desktop": bool("A notification on this computer when long work ends."),
  "notifications.waiting": bool("Tell when an agent waits for an approval or an answer."),
  "notifications.minSeconds": int("Notify only for work that took at least this many seconds.", 0, 86_400),
  "notifications.includeText": bool("Put the start of the answer in the notification."),
  "remoteDesktop.defaultMonitor": {
    about: "The monitor the phone's remote-control view opens on: a monitor id, primary (the main one) or all. A view choice only; access and the PIN stay in Settings. המסך שנפתח בטלפון בשליטה מרחוק.",
    check: (v) => (typeof v === "string" && /^[\w.-]{1,40}$/.test(v.trim()) ? { value: v.trim() } : { error: "Give a monitor id, primary or all. תנו מזהה מסך, primary או all." }),
  },
  "taskInbox.batchApi": bool("Batch API: at night, research tasks without sensitive content go to the Anthropic or Gemini batch endpoint (about half price, answers within a day; needs a paid API key in that connection). Off by default. מחקר לילי דרך Batch API בחצי מחיר."),
  "taskInbox.leadAutoResume": bool("Start the lead session again, as a Claude Code run on this PC (uses the Claude plan), when it does not come back after KesherAI restarts."),
  "taskInbox.nightSelfCheck": bool("The night self-check: every 20 minutes between 23:00 and 08:00, without a model, starts waiting tasks on an idle Claude Code, moves stuck tasks and re-runs one that failed on a test approval (on unless false)."),
  "taskInbox.worktreeCleanup": bool("Clean up merged, empty and duplicate task worktrees and branches by itself while the PC is idle (default on; never unmerged work, never a running task)."),
  "taskInbox.hangMinutes": {
    about: "Stop a running task with no new step for this many minutes as hung and free its executor (10-240, default 45; 0 = off). עצירת משימה תקועה.",
    check: (v) => {
      const n = Number(v);
      return Number.isInteger(n) && (n === 0 || (n >= 10 && n <= 240)) ? { value: n } : { error: "Give 0 (off) or a whole number from 10 to 240." };
    },
  },
  "taskInbox.dispatch.on": bool("The task dispatcher: orders the waiting tasks and picks the agent for \"auto\" tasks (default on). מתזמן המשימות."),
  "taskInbox.dispatch.exploration": {
    about: "How much the dispatcher tries agents with few runs, 0 to 1 (default 0.3). כמה המתזמן מנסה סוכנים עם מעט ריצות.",
    check: (v) => {
      const n = typeof v === "string" && v.trim() === "" ? NaN : Number(v);
      return n >= 0 && n <= 1 ? { value: n } : { error: "Give a number from 0 to 1. תנו מספר בין 0 ל־1." };
    },
  },
  "taskInbox.notWhileGame": bool("Waiting tasks do not start while a game runs on this PC (default on). לא להתחיל משימות בזמן משחק."),
  "taskInbox.claude.maxTurns": int("Claude Code: the most turns one task run may take (default 80); a run past it is stopped.", 5, 500),
  "taskInbox.claude.maxTokens": int("Claude Code: the most tokens one task run may use, cache reads included (0 = no cap); a run past it is stopped.", 0, 2_000_000_000),
  "taskInbox.claude.sameFailureStop": int("Claude Code: stop a task run when the same check fails this many times with the same error (default 2; 0 = off) and ask for a narrower task.", 0, 10),
  "taskInbox.claude.model": codexModel(`Claude Code task model (default ${CLAUDE_DEFAULTS.model}; empty uses Claude Code's own default). מודל Claude Code למשימות.`, (v) => /^[\w.:[\]-]{1,80}$/.test(v)),
  "taskInbox.claude.effort": {
    about: `Claude Code task reasoning (low, medium, high, or empty for Claude Code's own; default ${CLAUDE_DEFAULTS.effort}). רמת חשיבה למשימות Claude Code.`,
    check: (v) => (v === "" || (CLAUDE_EFFORTS as readonly unknown[]).includes(v) ? { value: v } : { error: "Choose low, medium, high or an empty string. בחרו low, medium, high או ריק." }),
  },
  "taskInbox.claude.cheapSmall": bool("Run small Claude Code tasks (docs only, style, one file) on the small Claude model at low effort (default on). משימות קטנות על מודל Claude קטן."),
  "taskInbox.localThinking": {
    about: "Local model reasoning in self-work task runs (low, high, or empty for the model's own; default low). רמת חשיבה למודל המקומי בהרצות עצמיות.",
    check: (v) => (v === "" || v === "low" || v === "high" ? { value: v } : { error: "Choose low, high or an empty string. בחרו low, high או ריק." }),
  },
  "taskInbox.ghostcli.thinking": {
    about: "GhostCLI task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות GhostCLI.",
    check: (v) => (v === "" || v === "low" || v === "high" ? { value: v } : { error: "Choose low, high or an empty string. בחרו low, high או ריק." }),
  },
  "taskInbox.opencode.thinking": {
    about: "OpenCode Go task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות OpenCode Go.",
    check: (v) => (v === "" || v === "low" || v === "high" ? { value: v } : { error: "Choose low, high or an empty string. בחרו low, high או ריק." }),
  },
  "taskInbox.geminiCode.thinking": {
    about: "Gemini code task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות Gemini קוד.",
    check: (v) => (v === "" || v === "low" || v === "high" ? { value: v } : { error: "Choose low, high or an empty string. בחרו low, high או ריק." }),
  },
  "taskInbox.failover.askFirst": bool("When a provider runs out, ask the lead chat before moving waiting tasks to another provider (default on; off: they move by themselves). לשאול לפני העברת משימות לספק אחר."),
  "taskInbox.codex.model": codexModel(`Codex task model (default ${CODEX_DEFAULTS.model}; empty uses the CLI default). מודל Codex למשימות.`, (v) => /^[\w.:/-]{1,80}$/.test(v)),
  "taskInbox.codex.effort": codexEffort(`Codex task reasoning (low, medium, high; default ${CODEX_DEFAULTS.effort}). רמת חשיבה למשימות Codex.`),
  "taskInbox.codex.askModel": codexModel("Codex quick-answer model (empty uses the task model). מודל Codex לתשובות מהירות.", isCodexModel),
  "taskInbox.codex.askEffort": codexEffort(`Codex quick-answer reasoning (low, medium, high; default ${CODEX_DEFAULTS.askEffort}). רמת חשיבה לתשובות מהירות של Codex.`),
  "taskInbox.codex.askCap": dailyCap("Codex quick answers per day (0 disables them). מכסה יומית לתשובות מהירות של Codex.", 2000),
  "taskInbox.codex.parallel": int("Codex tasks that run at once, each in its own worktree (default 3; more loads this PC). כמה משימות Codex רצות במקביל.", 1, 12),
  "taskInbox.codex.dailyCap": dailyCap("Codex tasks started a day (default 500; 0 stops them). מכסה יומית למשימות Codex.", 1000),
  "taskInbox.ghostcli.parallel": int("GhostCLI tasks that run at once (default 3; more than 3 was refused with too many requests before). כמה משימות GhostCLI רצות במקביל.", 1, 12),
  "quickAsk.providerCap": dailyCap("Default daily cap per named quick-answer provider (0 disables it). מכסה יומית לתשובות מהירות לכל ספק.", 5000),
  "travel.origin": {
    about: "The home airport trip searches start from, a 3-letter code (default TLV). שדה התעופה הביתי.",
    check: (v) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v.trim()) ? { value: v.trim().toUpperCase() } : { error: "Give a 3-letter airport code (TLV). תנו קוד שדה תעופה בן 3 אותיות." }),
  },
  "travel.everyHours": int("Price watches: how often a watched trip is checked, in hours (default 6). כל כמה שעות לבדוק מעקבי מחיר.", 1, 24),
  "travel.dropPercent": int("Price watches: tell the phone on a drop of at least this percent (default 8). ירידת מחיר באחוזים להתראה.", 1, 90),
  "travel.dropShekel": int("Price watches: tell the phone on a drop of at least this many shekels (default 150). ירידת מחיר בשקלים להתראה.", 10, 5000),
  "speech.language": { about: 'The spoken language for dictation, e.g. "he", "en" or "auto".', check: (v) => (typeof v === "string" && /^(auto|[a-z]{2,3}(-[A-Za-z]{2})?)$/.test(v) ? { value: v } : { error: 'Give a language code like "he" or "auto".' }) },
  ...Object.fromEntries(
    MODEL_KINDS.map((k): [string, Settable] => [
      `activeModels.${k}`,
      { about: `The ${k} model (its full id, as the models list shows it).`, check: (v) => (typeof v === "string" && v.length > 0 && v.length <= 300 && !/[\r\n]/.test(v) ? { value: v } : { error: "Give the model's id." }) },
    ]),
  ),
};

/**
 * Reads a setting's current value.
 *
 * @param config - KesherAI's settings.
 * @param key - A key of SETTABLE ("meetings.keepRecordingDays").
 * @returns The value, or undefined.
 */
export function currentSetting(config: KesherConfig, key: string): unknown {
  if (!Object.hasOwn(SETTABLE, key)) return undefined;
  const { target, name } = settingTarget(config, key);
  return target?.[name];
}

function settingTarget(config: KesherConfig, key: string): { target: Record<string, unknown> | undefined; name: string } {
  const parts = key.split(".");
  const name = parts.pop()!;
  const target = parts.reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], config);
  return { target: target as Record<string, unknown> | undefined, name };
}

/**
 * Changes one setting (after the approval card) and saves.
 *
 * @param config - KesherAI's settings.
 * @param key - A key of SETTABLE.
 * @param value - The new value, checked.
 * @param save - Saves the settings.
 * @returns What happened, for the model.
 */
export async function applySetting(config: KesherConfig, key: string, value: unknown, save: () => Promise<void> | void): Promise<string> {
  const s = SETTABLE[key];
  if (!s || !Object.hasOwn(SETTABLE, key)) return `That setting can only be changed in Settings. These can change from a chat: ${Object.keys(SETTABLE).join(", ")}.`;
  const r = s.check(value);
  if ("error" in r) return `Not changed: ${r.error}`;
  const found = settingTarget(config, key);
  const name = found.name;
  let target = found.target;
  // An optional group that was never saved (taskInbox.failover) starts empty; its defaults stay.
  if (!target && /^taskInbox\.\w+\.\w+$/.test(key)) {
    const inbox = (config as unknown as { taskInbox?: Record<string, unknown> }).taskInbox;
    const group = key.split(".")[1]!;
    if (inbox) target = (inbox[group] ??= {}) as Record<string, unknown>;
  }
  if (!target && key.startsWith("chat.")) target = (config.chat = {}) as Record<string, unknown>;
  if (!target) return "Not changed: that part of the settings is missing.";
  const before = target[name];
  target[name] = r.value;
  await save();
  return `Changed ${key}: ${show(before)} → ${show(r.value)}. It works from now on; Settings shows it too.`;
}

const show = (v: unknown) => (v === undefined ? "(not set)" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * The chat's change_setting tool. It always shows a card ("meetings.keepRecordingDays: 30 → 7") before it changes
 * anything, whatever the chat's approvals mode.
 *
 * @param config - KesherAI's settings.
 * @param save - Saves them.
 * @returns The tool.
 */
export function settingsTool(config: KesherConfig, save: () => Promise<void> | void): AgentTool {
  const card = (input: Record<string, unknown>) => {
    const key = String(input.key);
    const checked = Object.hasOwn(SETTABLE, key) ? SETTABLE[key]!.check(input.value) : undefined;
    return `${key}: ${show(currentSetting(config, key))} → ${show(checked && "value" in checked ? checked.value : input.value)}`;
  };
  return {
    risk: "exec",
    askFirst: (input) => `${KEY_NOTE} ${card(input)}`,
    preview: async (input) => card(input),
    spec: {
      name: "change_setting",
      description:
        "Change one of KesherAI's own settings when the user asks for it (the user approves a card with the old and new value first). Only these keys: " +
        Object.entries(SETTABLE).map(([k, s]) => `${k} (${s.about})`).join("; ") +
        ". For the look (colours, text size, font) use change_look instead. Anything else is changed by the user in Settings: tell them where.",
      inputSchema: {
        type: "object",
        properties: { key: { type: "string", enum: Object.keys(SETTABLE) }, value: { description: "The new value (true/false, a number, or text)." } },
        required: ["key", "value"],
      },
    },
    run: async (input) => ({ output: await applySetting(config, String(input.key), input.value, save) }),
  };
}

const KEY_NOTE = "Change a KesherAI setting:";
