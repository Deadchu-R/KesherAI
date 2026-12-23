/**
 * The deadline planner (owner, 23.12): "I need this category by tomorrow morning" gives how many agents it takes, whether
 * it can be met (else the best finish and what still fits) and how much of the Claude quota it is reasonable to spend.
 * Pure: the caller passes the item estimates, the limits, the measured quota data and the clock. Nothing is invented:
 * without a measured quota cost per agent-hour no share is suggested, and the text says so.
 */
import type { CategoryPlanItem } from "./work-estimate.js";
import type { ClaudeCostMeasure } from "./quota-cost.js";
import { QUOTA_COST_MIN } from "./quota-cost.js";
import { CLAUDE_DEFAULTS, type ClaudeQuota, type ClaudeWindow } from "./claude-code.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FIVE_HOURS = 5 * HOUR;
const WEEK = 7 * DAY;

/** One open item of the category or set. */
export interface PlanItem {
  id: string;
  /** Who runs it (the task's `runBy`): parallel limits are per provider. */
  provider: string;
  /** Likely minutes of its own run (running: what is left), without waiting in line. */
  minutes: number;
  /** The 90% figure; missing or smaller counts as `minutes`. */
  minutes90?: number;
  /** Running now: it already holds an agent. */
  running?: boolean;
}

/** Quota percent (of the whole window) one hour of one Claude agent was measured to spend. */
export interface ClaudeCost {
  fiveHourPctPerAgentHour?: number;
  weekPctPerAgentHour?: number;
}

/** What {@link planDeadline} reads. */
export interface PlanInput {
  /** In priority order: when not all fit, earlier ones are taken first. */
  items: readonly PlanItem[];
  /** The deadline (ms since epoch), for example from {@link parseDeadline}. */
  deadline: number;
  now: number;
  /** Agents a provider runs at once; default {@link planLanes}. Pass `defaultLanes` of task-eta to share its rule. */
  lanes?: (provider: string) => number;
  /** The last Claude quota reading. */
  quota?: ClaudeQuota;
  /** Measured only; leave out what was not measured. */
  claudeCost?: ClaudeCost;
  /** How far the measurement of that cost got (quota-cost.ts), for the "still measuring" line. */
  measuring?: ClaudeCostMeasure;
  /** The percent of each window KesherAI stops at (the Claude settings). */
  ceilings?: { fiveHourMax: number; weekMax: number };
  /** Providers that spend the Claude subscription. */
  claudeProviders?: readonly string[];
}

/** One sentence in both languages. */
export interface PlanText {
  he: string;
  en: string;
}

/** `met`: the 90% figures fit. `risk`: only the likely ones fit. `missed`: cannot be met. */
export type PlanVerdict = "met" | "risk" | "missed";

/** One provider's part. */
export interface PlanProvider {
  provider: string;
  items: number;
  /** Agents to use. */
  agents: number;
  /** The most it runs at once. */
  limit: number;
  /** When its likely and 90% work ends with those agents; absent when it runs none (limit 0). */
  finishAt?: number;
  finishAt90?: number;
}

/** One Claude window in the plan. All percents are of a whole window. */
export interface PlanWindow {
  /** Percent left now, up to 100 (from the reading). */
  leftPct: number;
  /** Percent left now under KesherAI's stop percent. */
  usableNowPct: number;
  resetsAt: number;
  /** What the work is expected to spend (likely, 90%); absent when the cost was not measured. */
  needPct?: number;
  needPct90?: number;
  /** The reasonable budget: the 90% need, at most what the windows until the deadline allow. */
  suggestedPct?: number;
}

/** The answer. */
export interface DeadlinePlan {
  verdict: PlanVerdict;
  /** True unless `missed`. */
  feasible: boolean;
  /** Agents in total, over all providers. */
  agents: number;
  providers: PlanProvider[];
  /** The expected finish (likely and 90%) with those agents and the quota; absent when some item cannot run at all. */
  finishAt?: number;
  finishAt90?: number;
  /** The longest item: nothing finishes sooner than it, with any number of agents. */
  floor?: { id: string; minutes: number };
  /** Items whose likely time fits by the deadline (all of them unless `missed`), and the rest. */
  fitIds: string[];
  leftIds: string[];
  quota?: {
    agentHours: number;
    agentHours90: number;
    fiveHour?: PlanWindow;
    week?: PlanWindow;
  };
  /** The answer in short sentences, then what it rests on. */
  summary: PlanText[];
  assumptions: PlanText[];
}

/** The same rule as `defaultLanes` in core's task-eta: GhostCLI three, the others one. */
export const planLanes = (provider: string): number => (provider === "ghostcli" ? 3 : 1);

const two = (n: number): string => String(n).padStart(2, "0");
const clock = (t: number): string => {
  const d = new Date(t);
  return `${d.getDate()}.${d.getMonth() + 1} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const pct = (n: number): number => Math.ceil(n - 1e-9);

interface Job {
  id: string;
  ms: number;
  running: boolean;
}

/** Running jobs first (each holds its own agent), then longest first onto the least busy agent. */
function makespan(jobs: readonly Job[], agents: number): number {
  const load = Array.from({ length: agents }, () => 0);
  for (const j of [...jobs].sort((a, b) => Number(b.running) - Number(a.running) || b.ms - a.ms)) {
    let at = 0;
    for (let i = 1; i < load.length; i++) if (load[i]! < load[at]!) at = i;
    load[at]! += j.ms;
  }
  return Math.max(0, ...load);
}

/** The fewest agents that finish within `budget`; when none do, the fewest that finish soonest. */
function fewest(jobs: readonly Job[], limit: number, budget: number): { agents: number; ms: number; fits: boolean } {
  const max = Math.min(limit, jobs.length);
  let best = { agents: 1, ms: makespan(jobs, 1), fits: false };
  for (let k = 1; k <= max; k++) {
    const ms = makespan(jobs, k);
    if (ms <= budget) return { agents: k, ms, fits: true };
    if (ms < best.ms) best = { agents: k, ms, fits: false };
  }
  return best;
}

interface Win {
  left: number;
  usable: number;
  ceiling: number;
  resetsAt: number;
  period: number;
}

function windowOf(w: ClaudeWindow | undefined, ceiling: number, period: number, now: number): Win | undefined {
  if (!w || w.resetsAt <= now) return undefined;
  return { left: Math.max(0, 100 - w.usedPercentage), usable: Math.max(0, ceiling - w.usedPercentage), ceiling, resetsAt: w.resetsAt, period };
}

/** What may be spent until `until`: what is usable now, plus a full ceiling per reset before it. */
const capacity = (w: Win, until: number): number => w.usable + (until > w.resetsAt ? (Math.floor((until - w.resetsAt - 1) / w.period) + 1) * w.ceiling : 0);

/** When work that takes `ms` from `now` and spends `need` percent ends, waiting for resets as needed. */
function quotaFinish(w: Win, need: number, ms: number, now: number): number {
  const free = now + ms;
  if (need <= w.usable) return free;
  const extra = need - w.usable;
  const k = Math.max(1, Math.ceil(extra / w.ceiling - 1e-9));
  const share = (extra - (k - 1) * w.ceiling) / need;
  return Math.max(free, w.resetsAt + (k - 1) * w.period + ms * share);
}

/**
 * Plans the items against a deadline.
 *
 * @param input - Items, deadline, clock, limits and the measured quota data.
 * @returns Agents needed, the verdict, finish times, the quota share and the sentences to show.
 */
export function planDeadline(input: PlanInput): DeadlinePlan {
  const { items, deadline, now } = input;
  const lanes = input.lanes ?? planLanes;
  const ceil = input.ceilings ?? CLAUDE_DEFAULTS;
  const claude = new Set(input.claudeProviders ?? ["claude", "opus"]);
  const likely = (i: PlanItem) => Math.max(0, i.minutes) * MIN;
  const high = (i: PlanItem) => Math.max(i.minutes, i.minutes90 ?? i.minutes, 0) * MIN;
  const summary: PlanText[] = [];
  const assumptions: PlanText[] = [];

  const claudeItems = items.filter((i) => claude.has(i.provider));
  const hours = claudeItems.reduce((s, i) => s + likely(i), 0) / HOUR;
  const hours90 = claudeItems.reduce((s, i) => s + high(i), 0) / HOUR;
  const five = claudeItems.length ? windowOf(input.quota?.fiveHour, ceil.fiveHourMax, FIVE_HOURS, now) : undefined;
  const week = claudeItems.length ? windowOf(input.quota?.sevenDay, ceil.weekMax, WEEK, now) : undefined;
  const cost5 = input.claudeCost?.fiveHourPctPerAgentHour;
  const costW = input.claudeCost?.weekPctPerAgentHour;
  const windows = [
    { w: five, cost: cost5 !== undefined && cost5 > 0 ? cost5 : undefined },
    { w: week, cost: costW !== undefined && costW > 0 ? costW : undefined },
  ];
  // A window already at its stop percent holds Claude back until it resets, measured cost or not.
  const claudeStart = Math.max(now, ...[five, week].map((w) => (w && w.usable <= 0 ? w.resetsAt : now)));
  /** The Claude finish after quota waits: `ms` of work, `agentHours` of it. */
  const afterQuota = (ms: number, agentHours: number): number => {
    let end = claudeStart + ms;
    for (const { w, cost } of windows) if (w && cost) end = Math.max(end, quotaFinish(w, agentHours * cost, ms, now));
    return end;
  };

  const byProvider = new Map<string, PlanItem[]>();
  for (const i of items) byProvider.set(i.provider, [...(byProvider.get(i.provider) ?? []), i]);

  const providers: PlanProvider[] = [];
  const fit = new Set<string>();
  let stuck = false;
  for (const [provider, list] of byProvider) {
    const running = list.filter((i) => i.running).length;
    const limit = Math.max(running, Math.floor(lanes(provider)) || 0);
    if (limit < 1) {
      stuck = true;
      providers.push({ provider, items: list.length, agents: 0, limit: 0 });
      continue;
    }
    const isClaude = claude.has(provider);
    const start = isClaude ? claudeStart : now;
    const jobs = (of: (i: PlanItem) => number): Job[] => list.map((i) => ({ id: i.id, ms: of(i), running: !!i.running }));
    const budget = Math.max(0, deadline - start);
    let pick = fewest(jobs(high), limit, budget);
    if (!pick.fits) {
      const l = fewest(jobs(likely), limit, budget);
      // The 90% figures do not fit: take the agents that shorten them most, never fewer than the likely ones need.
      pick = { ...pick, agents: Math.max(pick.agents, l.agents) };
    }
    const agents = Math.max(pick.agents, Math.min(running, limit));
    const end = (of: (i: PlanItem) => number, agentHours: number) => (isClaude ? afterQuota(makespan(jobs(of), agents), agentHours) : now + makespan(jobs(of), agents));
    providers.push({ provider, items: list.length, agents, limit, finishAt: end(likely, hours), finishAt90: end(high, hours90) });

    // What fits: in the given order, each item onto the least busy agent, as long as it ends in time and within quota.
    const load = Array.from({ length: limit }, () => 0);
    let spent = 0;
    for (const i of [...list].sort((a, b) => Number(!!b.running) - Number(!!a.running))) {
      load.sort((a, b) => a - b);
      const h = spent + likely(i) / HOUR;
      const inQuota = !isClaude || windows.every(({ w, cost }) => !w || !cost || h * cost <= capacity(w, deadline) + 1e-9);
      if (load[0]! + likely(i) > budget || !inQuota) continue;
      load[0]! += likely(i);
      if (isClaude) spent = h;
      fit.add(i.id);
    }
  }

  const finishAt = stuck ? undefined : Math.max(now, ...providers.map((p) => p.finishAt ?? now));
  const finishAt90 = stuck ? undefined : Math.max(now, ...providers.map((p) => p.finishAt90 ?? now));
  const verdict: PlanVerdict = !items.length ? "met" : finishAt === undefined || deadline <= now || finishAt > deadline ? "missed" : finishAt90! > deadline ? "risk" : "met";
  if (verdict !== "missed") for (const i of items) fit.add(i.id);
  const fitIds = items.filter((i) => fit.has(i.id)).map((i) => i.id);
  const leftIds = items.filter((i) => !fit.has(i.id)).map((i) => i.id);
  const agents = providers.reduce((s, p) => s + p.agents, 0);
  const longest = items.reduce<PlanItem | undefined>((a, b) => (!a || b.minutes > a.minutes ? b : a), undefined);
  const floor = longest ? { id: longest.id, minutes: longest.minutes } : undefined;
  const split = providers.map((p) => `${p.provider} ${p.agents}/${p.limit}`).join(", ");

  if (!items.length) {
    summary.push({ he: "אין משימות פתוחות.", en: "There are no open items." });
  } else if (verdict === "met") {
    summary.push({ he: `אפשר לעמוד בזה: סוכנים נדרשים: ${agents} (${split}). סיום צפוי ${clock(finishAt!)}, וב-90% עד ${clock(finishAt90!)}.`, en: `It can be met: agents needed: ${agents} (${split}). Likely done ${clock(finishAt!)}, 90% by ${clock(finishAt90!)}.` });
  } else if (verdict === "risk") {
    summary.push({ he: `אפשרי אבל בסיכון: סוכנים נדרשים: ${agents} (${split}). סיום צפוי ${clock(finishAt!)}, אבל ב-90% רק עד ${clock(finishAt90!)}, אחרי המועד.`, en: `Possible but at risk: agents needed: ${agents} (${split}). Likely done ${clock(finishAt!)}, but 90% only by ${clock(finishAt90!)}, after the deadline.` });
  } else {
    summary.push(deadline <= now ? { he: "אי אפשר לעמוד בזה: המועד כבר עבר.", en: "This cannot be met: the deadline has passed." } : { he: "אי אפשר לעמוד בזה.", en: "This cannot be met." });
    if (finishAt !== undefined) summary.push({ he: `הסיום המוקדם ביותר: ${clock(finishAt)} (ב-90% ${clock(finishAt90!)}), סוכנים: ${agents} (${split}).`, en: `Best finish: ${clock(finishAt)} (90% ${clock(finishAt90!)}), agents: ${agents} (${split}).` });
    else summary.push({ he: "לחלק מהמשימות אין כרגע ספק שיכול להריץ אותן.", en: "Some items have no provider that can run them now." });
    if (deadline > now) summary.push({ he: `עד המועד נכנסות ${fitIds.length} מתוך ${items.length} משימות.`, en: `${fitIds.length} of ${items.length} items fit before the deadline.` });
    if (floor && now + floor.minutes * MIN > deadline && deadline > now) summary.push({ he: `המשימה הארוכה ביותר (${floor.id}, כ-${Math.round(floor.minutes)} דקות) לבדה ארוכה מהזמן שנשאר.`, en: `The longest item (${floor.id}, about ${Math.round(floor.minutes)} min) alone is longer than the time left.` });
  }
  if (claudeItems.length && claudeStart > now) summary.push({ he: `Claude עצור בגלל המכסה עד ${clock(claudeStart)}.`, en: `Claude is held by the quota until ${clock(claudeStart)}.` });

  let quota: DeadlinePlan["quota"];
  if (claudeItems.length) {
    quota = { agentHours: hours, agentHours90: hours90 };
    const names = [
      { key: "fiveHour" as const, he: "חלון 5 השעות", en: "the 5-hour window" },
      { key: "week" as const, he: "השבוע", en: "the week" },
    ];
    windows.forEach(({ w, cost }, n) => {
      const name = names[n]!;
      if (!w) {
        summary.push({ he: `${name.he}: אין קריאת מכסה עדכנית.`, en: `${name.en}: no current quota reading.` });
        return;
      }
      const usable = capacity(w, deadline);
      const need = cost ? { needPct: pct(hours * cost), needPct90: pct(hours90 * cost), suggestedPct: Math.min(pct(hours90 * cost), Math.floor(usable)) } : {};
      quota![name.key] = { leftPct: Math.round(w.left), usableNowPct: Math.round(w.usable), resetsAt: w.resetsAt, ...need };
      const left = { he: `נשארו ${Math.round(w.left)}% (עד תקרת העצירה ${Math.round(w.usable)}%), איפוס ${clock(w.resetsAt)}`, en: `${Math.round(w.left)}% left (${Math.round(w.usable)}% up to the stop limit), resets ${clock(w.resetsAt)}` };
      if (!cost) {
        const m = input.measuring?.[name.key];
        const got = m
          ? { he: ` (עד עכשיו ${m.agentHours.toFixed(1)} מתוך ${QUOTA_COST_MIN.agentHours} שעות סוכן, ו-${Math.round(m.pct)} מתוך ${m.needPct} נקודות אחוז מכסה)`, en: ` (so far ${m.agentHours.toFixed(1)} of ${QUOTA_COST_MIN.agentHours} agent-hours and ${Math.round(m.pct)} of ${m.needPct} quota points)` }
          : { he: "", en: "" };
        summary.push({ he: `${name.he}: ${left.he}. עדיין מודדים כמה מכסה עולה שעת סוכן${got.he}, ולכן אין הצעה לחלק מהמכסה.`, en: `${name.en}: ${left.en}. Still measuring the quota cost per agent-hour${got.en}, so no share is suggested.` });
        return;
      }
      const measured = input.measuring?.[name.key];
      if (measured?.pctPerAgentHour !== undefined) assumptions.push({ he: `${name.he}: שעת סוכן עולה כ-${measured.pctPerAgentHour.toFixed(1)}% (נמדד מ-${measured.agentHours.toFixed(1)} שעות סוכן).`, en: `${name.en}: one agent-hour costs about ${measured.pctPerAgentHour.toFixed(1)}% (measured over ${measured.agentHours.toFixed(1)} agent-hours).` });
      summary.push({ he: `${name.he}: סביר להקצות עד ${need.suggestedPct}% (צפוי ${need.needPct}%, ב-90% ‏${need.needPct90}%). ${left.he}.`, en: `${name.en}: reasonable to spend up to ${need.suggestedPct}% (likely ${need.needPct}%, 90% ${need.needPct90}%). ${left.en}.` });
      if (need.suggestedPct! > w.usable) summary.push({ he: `${name.he}: החלק הזה כולל את מה שמתחדש באיפוס שלפני המועד.`, en: `${name.en}: this share includes what comes back at the reset before the deadline.` });
      if (need.needPct! > usable) summary.push({ he: `${name.he}: המכסה לא מספיקה עד המועד.`, en: `${name.en}: the quota is not enough before the deadline.` });
    });
    if (input.quota) {
      const age = Math.max(0, Math.round((now - input.quota.at) / MIN));
      assumptions.push({ he: `קריאת המכסה מלפני ${age} דקות, והיא כוללת את כל החשבון (גם את אפליקציית Claude).`, en: `The quota reading is ${age} min old and covers the whole account (the Claude app too).` });
    }
    assumptions.push({ he: `עוצרים ב-${ceil.fiveHourMax}% מחלון 5 השעות וב-${ceil.weekMax}% מהשבוע; אחרי איפוס יש חלון מלא.`, en: `Claude stops at ${ceil.fiveHourMax}% of the 5-hour window and ${ceil.weekMax}% of the week; after a reset the window is full.` });
  }
  if (items.length) {
    assumptions.push(
      { he: "המשימות לא תלויות זו בזו; כל משימה רצה אצל הספק שלה, בסוכן אחד, מהארוכה לקצרה.", en: "Items do not depend on each other; each runs on its own provider, on one agent, longest first." },
      { he: `מקביליות לכל ספק: ${providers.map((p) => `${p.provider} ${p.limit}`).join(", ")}.`, en: `Parallel limit per provider: ${providers.map((p) => `${p.provider} ${p.limit}`).join(", ")}.` },
      { he: "הזמנים הם הערכות; לא נלקחו בחשבון עבודה אחרת בתור, אישורים או המחשב כבוי.", en: "Times are estimates; other work in line, approvals and the computer being off are not counted." },
    );
  }

  return { verdict, feasible: verdict !== "missed", agents, providers, ...(finishAt !== undefined ? { finishAt, finishAt90: finishAt90! } : {}), ...(floor ? { floor } : {}), fitIds, leftIds, ...(quota ? { quota } : {}), summary, assumptions };
}

/** A deadline read from a phrase, with what was assumed about it (the hour, when none was said). */
export interface ParsedDeadline {
  at: number;
  assumption?: PlanText;
}

const HE_DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const EN_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const HE_NUM: Record<string, number> = { שעה: 1, שעתיים: 2, יום: 1, יומיים: 2 };
/** Parts of the day: the words and the hour they stand for. */
const PARTS: ReadonlyArray<[RegExp, number, number]> = [
  [/\bmorning\b|בבוקר|(?<![א-ת])בוקר/, 8, 0],
  [/\bnoon\b|\bmidday\b|בצהריים|(?<![א-ת])צהריים/, 12, 0],
  [/\bafternoon\b|אחר הצהריים|אחה"צ/, 16, 0],
  [/\bevening\b|(?<![א-ת])(?:ב|ה)ערב(?![א-ת])/, 20, 0],
  [/\bnight\b|\btonight\b|\bmidnight\b|בלילה|הלילה|חצות/, 23, 59],
];

/**
 * Reads a simple deadline phrase in Hebrew or English ("עד מחר בבוקר", "by tomorrow 9:00", "in 3 hours", "עד יום חמישי",
 * "24.12 at 10:00") in this computer's time zone.
 *
 * @param text - The owner's words.
 * @param now - The clock (ms).
 * @returns The time, or undefined when no deadline is recognised.
 */
export function parseDeadline(text: string, now: number): ParsedDeadline | undefined {
  const s = text.toLowerCase().replace(/\s+/g, " ").trim();

  const half = /(?:\bin|\bwithin|תוך|בעוד)\s+(?:half an hour|חצי שעה)/.exec(s);
  if (half) return { at: now + 30 * MIN };
  const rel = /(?:\bin|\bwithin|תוך|בעוד)\s+(\d+(?:\.\d+)?|an?)\s*(minutes?|mins?|hours?|hrs?|days?|דקות|שעות|ימים)(?![a-zא-ת])/.exec(s);
  if (rel) {
    const n = rel[1]!.startsWith("a") ? 1 : Number(rel[1]);
    const unit = /^m|דק/.test(rel[2]!) ? MIN : /^h|שע/.test(rel[2]!) ? HOUR : DAY;
    return { at: now + n * unit };
  }
  const heRel = /(?:תוך|בעוד)\s+(שעתיים|שעה|יומיים|יום)(?![א-ת])/.exec(s);
  if (heRel) return { at: now + HE_NUM[heRel[1]!]! * (heRel[1]!.startsWith("ש") ? HOUR : DAY) };

  const today = new Date(now);
  let day: number | undefined;
  let month = today.getMonth();
  let year = today.getFullYear();
  let rest = s;
  const date = /(?<![\d:.])(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?![\d:])/.exec(s);
  if (date && Number(date[2]) >= 1 && Number(date[2]) <= 12 && Number(date[1]) >= 1 && Number(date[1]) <= new Date(2024, Number(date[2]), 0).getDate()) {
    day = Number(date[1]);
    month = Number(date[2]) - 1;
    year = date[3] ? Number(date[3]) : year;
    if (!date[3] && new Date(year, month, day, 23, 59).getTime() < now) year++;
    rest = s.replace(date[0], " ");
  } else if (/\bday after tomorrow\b|מחרתיים/.test(s)) day = today.getDate() + 2;
  else if (/\btomorrow\b|(?<![א-ת])[ולבה]?מחר(?![א-ת])/.test(s)) day = today.getDate() + 1;
  else if (/\btoday\b|\btonight\b|(?<![א-ת])(?:היום|הערב|הלילה)(?![א-ת])/.test(s)) day = today.getDate();
  else {
    let wd = EN_DAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(s));
    if (wd < 0) wd = HE_DAYS.findIndex((d) => new RegExp(`(?:יום |עד |ב(?:יום )?)${d}(?![א-ת])`).test(s));
    if (wd >= 0) day = today.getDate() + (((wd - today.getDay() + 7) % 7) || 7);
  }

  const part = PARTS.find(([re]) => re.test(rest));
  const time =
    /(?<![\d.])([01]?\d|2[0-3]):([0-5]\d)(?!\d)\s*(am|pm)?/.exec(rest) ??
    /(?:\bat|\bby|\buntil|בשעה|השעה|(?<![א-ת])ב-|(?<![א-ת])עד)\s*([01]?\d|2[0-3])()(?![\d.:/])(?!\s*(?:minutes?|hours?|days?|agents?|items?|tasks?|דקות|שעות|ימים|סוכנים|משימות))\s*(am|pm)?/.exec(rest) ??
    /(?<![\d.:])(1[0-2]|[1-9])()\s*(am|pm|(?=בבוקר|בערב|בלילה|בצהריים))/.exec(rest);
  let hour: number | undefined;
  let minute = 0;
  if (time) {
    hour = Number(time[1]);
    minute = Number(time[2] || 0);
    const late = time[3] === "pm" || /בערב|בלילה|\bevening\b|\btonight\b|\bafternoon\b|אחר הצהריים|אחה"צ/.test(rest);
    const night = /בלילה|הלילה|\bnight\b|\btonight\b/.test(rest);
    // "12 at night" ends the day; "tonight at 1" is after midnight (both may roll into the next day below).
    const thisNight = !date && (day === undefined || day === today.getDate());
    if (night && hour === 12) hour = 24;
    else if (night && thisNight && hour >= 1 && hour < 6 && time[3] !== "pm") hour += 24;
    else if (late && hour < 12 && hour >= (night ? 6 : 1)) hour += 12;
    else if (time[3] === "am" && hour === 12) hour = 0;
  }
  if (day === undefined && hour === undefined && !part) return undefined;

  let assumption: PlanText | undefined;
  if (hour === undefined) {
    hour = part ? part[1] : 23;
    minute = part ? part[2] : 59;
    const at = `${two(hour)}:${two(minute)}`;
    assumption = { he: `לא נאמרה שעה: הנחתי ${at}.`, en: `No hour was said: I assumed ${at}.` };
  }
  let at = new Date(year, month, day ?? today.getDate(), hour, minute).getTime();
  // Only an hour or a part of the day: the next time it comes.
  const early = new Date(year, month, today.getDate(), hour - 24, minute).getTime();
  if (hour > 24 && (day === undefined || day === today.getDate()) && early > now) at = early;
  else if (day === undefined && at <= now) at = new Date(year, month, today.getDate() + 1, hour, minute).getTime();
  return { at, ...(assumption ? { assumption } : {}) };
}

/** What a deadline is planned from: the open units, the real parallel limits and the last quota reading. */
export interface PlanData {
  items: CategoryPlanItem[];
  /** Agents per provider (core task-eta's `defaultLanes`). */
  lanes: Record<string, number>;
  quota?: ClaudeQuota;
  ceilings?: { fiveHourMax: number; weekMax: number };
  /** How far the cost per agent-hour was measured; its figures are what the share is worked out from. */
  measuring?: ClaudeCostMeasure;
}

/**
 * The plan for the owner's typed deadline, for the chosen categories (none chosen: all of them).
 *
 * @param data - {@link PlanData}.
 * @param text - The deadline in the owner's words ({@link parseDeadline}).
 * @param categories - The ticked category or set.
 * @param now - ms.
 * @returns The plan, or undefined when no deadline is recognised.
 */
export function planForDeadline(data: PlanData, text: string, categories: readonly string[], now: number): (DeadlinePlan & { deadline: number }) | undefined {
  const parsed = parseDeadline(text, now);
  if (!parsed) return undefined;
  const items = categories.length ? data.items.filter((i) => categories.includes(i.category)) : data.items;
  const plan = planDeadline({ items, deadline: parsed.at, now, lanes: (p) => data.lanes[p] ?? planLanes(p), ...(data.quota ? { quota: data.quota } : {}), ...(data.ceilings ? { ceilings: data.ceilings } : {}), ...(data.measuring ? { measuring: data.measuring, claudeCost: claudeCostOf(data.measuring) } : {}) });
  const noTask = items.filter((i) => i.noTask).length;
  const extra: PlanText[] = [
    ...(parsed.assumption ? [parsed.assumption] : []),
    ...(noTask ? [{ he: `${noTask} פריטים בלי משימה נספרו כעבודה של Claude.`, en: `${noTask} item(s) with no task are counted as Claude's work.` }] : []),
    { he: "מה שמחכה לך (אישורים) לא נכלל.", en: "What waits for you (approvals) is not included." },
  ];
  return { ...plan, deadline: parsed.at, assumptions: [...extra, ...plan.assumptions] };
}

/** The measured figures as {@link planDeadline} takes them. */
export function claudeCostOf(m: ClaudeCostMeasure): ClaudeCost {
  const five = m.fiveHour.pctPerAgentHour;
  const week = m.week.pctPerAgentHour;
  return { ...(five !== undefined ? { fiveHourPctPerAgentHour: five } : {}), ...(week !== undefined ? { weekPctPerAgentHour: week } : {}) };
}

/** The plan as the `kesher_tasks` answer says it (English). */
export function deadlineText(data: PlanData, text: string, categories: readonly string[], now: number): string {
  const plan = planForDeadline(data, text, categories, now);
  if (!plan) return ` Deadline "${text}": not recognised (try "by tomorrow 9:00", "in 3 hours", "24.12 10:00").`;
  return ` Deadline ${clock(plan.deadline)} (PC time), for ${categories.length ? `categories ${categories.join(", ")}` : "all categories"}: ${plan.summary.map((s) => s.en).join(" ")} Assumptions: ${plan.assumptions.map((s) => s.en).join(" ")}`;
}
