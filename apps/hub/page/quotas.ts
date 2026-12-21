/**
 * "Quotas" (מכסות) page of the hub (`#quotas`, the design doc's HubQuotas board): what is left of every provider each
 * PC's agents use, as the PC reports it (a sealed `quotas` snapshot: names, numbers and times only; see
 * packages/shared/src/provider-quotas.ts). One row per provider with the Tasks tab's icon, a bar per window or model
 * group, "back at HH:MM" when it is used up, where its waiting work went (the quota failover), and how old the reading is. Anything the PC does not know is "unknown".
 * Reached from the Tasks and Agents tabs (the "📊 Quotas" button); nothing is stored here.
 */
import { shareLeft, type ProviderQuota, type QuotaBar, type QuotaKind, type QuotaState } from "../../../packages/shared/src/provider-quotas.js";
import type { HubPresence } from "../../../packages/shared/src/hub-protocol.js";
import { h, L } from "./dom.js";
import type { HubDevice } from "./device.js";

/** What the page needs from the app. */
export interface QuotasView {
  device: HubDevice;
  devices: () => HubPresence[];
}

/** The same icons as the Tasks tab's agent chips (work.ts). */
const ICON: Record<QuotaKind, string> = { antigravity: "✦", gemini: "✧", "gemini-code": "✧", "gemini-chat": "✧", opencode: "◈", ghostcli: "👻", local: "◆", claude: "✷", codex: "◎", free: "☁", batch: "⏳" };
const STATE: Record<QuotaState, [string, string, string]> = {
  ok: ["יש מכסה", "Available", "t-ok"],
  low: ["נמוך", "Low", "t-wait"],
  out: ["נגמר", "Used up", "t-bad"],
  off: ["כבוי", "Off", "t-off"],
  unknown: ["לא ידוע", "Unknown", "t-off"],
};
/** Bar labels the PC sends as words; model groups are shown as written. */
/** Why a row is off, in words. */
const OFF_WHY: Record<NonNullable<ProviderQuota["offWhy"]>, [string, string]> = {
  "not-installed": ["Claude Code לא מותקן במחשב", "Claude Code is not installed on the PC"],
  "signed-out": ["Claude Code לא מחובר למנוי", "Claude Code is not signed in to the plan"],
  "api-key": ["מחובר במפתח API (לא בשימוש: רק המנוי)", "Signed in with an API key (not used: the plan only)"],
};
/** The same for Codex (the ChatGPT Plus trial): its own program and sign-in. */
const CODEX_OFF_WHY: Record<NonNullable<ProviderQuota["offWhy"]>, [string, string]> = {
  "not-installed": ["Codex לא מותקן במחשב", "Codex is not installed on the PC"],
  "signed-out": ["Codex לא מחובר ל-ChatGPT", "Codex is not signed in with ChatGPT"],
  "api-key": ["מחובר במפתח API (לא בשימוש: רק ChatGPT)", "Signed in with an API key (not used: ChatGPT only)"],
};
const LABEL: Record<string, [string, string]> = { "5h": ["5 שעות", "5 hours"], week: ["שבוע", "Week"], day: ["היום", "Today"], month: ["חודש", "Month"] };

/** "HH:MM" today, or the weekday and time when it is another day. */
function clock(t: number, now: number): string {
  const d = new Date(t);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return d.toLocaleString(L("he-IL", "en-GB"), sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

/** "now", "N min ago", "N h ago". */
function ago(t: number, now: number): string {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 1) return L("עכשיו", "just now");
  if (m < 60) return L(`לפני ${m} דק׳`, `${m} min ago`);
  const hrs = Math.round(m / 60);
  return hrs < 48 ? L(`לפני ${hrs} שע׳`, `${hrs} h ago`) : L(`לפני ${Math.round(hrs / 24)} ימים`, `${Math.round(hrs / 24)} days ago`);
}

/** One bar: its label, the share left as a bar (or "unknown"), the count, and when it fills again. */
function bar(b: QuotaBar, now: number): HTMLElement {
  const left = shareLeft(b);
  const pct = left === undefined ? undefined : Math.round(left * 100);
  const cls = left === undefined ? "" : left <= 0 ? " q-out" : left < 0.2 ? " q-low" : "";
  const label = LABEL[b.label] ? L(...LABEL[b.label]!) : b.label;
  const count = b.used !== undefined ? (b.limit ? `${b.used}/${b.limit}` : L(`${b.used} (אין מגבלה ידועה)`, `${b.used} (no known limit)`)) : "";
  const back = b.resetAt && b.resetAt > now ? (left !== undefined && left <= 0 ? L(`חוזר ב-${clock(b.resetAt, now)}`, `back at ${clock(b.resetAt, now)}`) : L(`מתאפס ${clock(b.resetAt, now)}`, `resets ${clock(b.resetAt, now)}`)) : "";
  return h(
    "div",
    { class: "q-bar" },
    h("div", { class: "row wrap xs q-bar-head" }, h("span", { class: "grow", dir: "auto" }, label), count ? h("span", { class: "mono" }, count) : null, h("span", { class: "mono" }, pct === undefined ? (count ? "" : L("לא ידוע", "unknown")) : L(`${pct}% נשאר`, `${pct}% left`)), back ? h("span", { class: left !== undefined && left <= 0 ? "warn" : "mut" }, back) : null),
    pct === undefined ? null : h("div", { class: `q-track${cls}`, role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct), "aria-label": `${label}: ${pct}%` }, h("i", { style: `width:${pct}%` })),
  );
}

/** Today's runs and the report's totals (GhostCLI). */
function counts(q: ProviderQuota): HTMLElement | null {
  const t = q.today;
  const all = q.total;
  if (!t && !all) return null;
  const part = (c: NonNullable<ProviderQuota["today"]>) =>
    [L(`${c.runs} ריצות`, `${c.runs} runs`), c.done !== undefined ? L(`${c.done} הושלמו`, `${c.done} done`) : "", c.partial ? L(`${c.partial} חלקיות`, `${c.partial} partial`) : "", c.failed ? L(`${c.failed} נכשלו`, `${c.failed} failed`) : "", c.rateLimited ? L(`${c.rateLimited} הגבלות קצב`, `${c.rateLimited} rate-limited`) : ""].filter(Boolean).join(" · ");
  return h(
    "div",
    { class: "xs q-facts" },
    t ? h("div", null, h("b", null, L("היום: ", "Today: ")), part(t)) : null,
    all && (q.kind === "ghostcli" || q.kind === "codex") ? h("div", { class: "mut" }, L("מאז ההתחלה: ", "Since the start: "), part(all), q.avgMinutes !== undefined ? L(` · ממוצע ${q.avgMinutes} דק׳`, ` · avg ${q.avgMinutes} min`) : "") : null,
  );
}

/** A count in a short form ("1.2K", "3.4M"). */
const short = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));

/** Tokens today with cache reads, the 7-day total over every Claude Code user on the PC, and who used it (r-20261220-72). */
function usage(q: ProviderQuota): HTMLElement | null {
  // The Batch API row (r-20261205-236): tokens through batches and the estimated saving against the normal price.
  if (q.batchTokens !== undefined) return h("div", { class: "xs mut q-facts", dir: "auto" }, L(`Batch: ${short(q.batchTokens)} טוקנים · נחסכו כ-$${(q.batchSavedUsd ?? 0).toFixed(2)} (כ-50% מהמחיר הרגיל)`, `Batch: ${short(q.batchTokens)} tokens · saved about $${(q.batchSavedUsd ?? 0).toFixed(2)} (about 50% off the normal price)`));
  if (!q.tokensToday && !q.cacheReadToday && !q.week) return null;
  const today = q.tokensToday || q.cacheReadToday ? L(`היום: ${short(q.tokensToday ?? 0)} טוקנים + ${short(q.cacheReadToday ?? 0)} מטמון`, `Today: ${short(q.tokensToday ?? 0)} tokens + ${short(q.cacheReadToday ?? 0)} cache reads`) : "";
  return h(
    "div",
    { class: "xs mut q-facts", dir: "auto" },
    today,
    q.week ? h("div", null, L(`7 ימים במחשב: ${short(q.week.tokens)} טוקנים + ${short(q.week.cacheRead)} מטמון`, `7 days on this PC: ${short(q.week.tokens)} tokens + ${short(q.week.cacheRead)} cache reads`)) : null,
    q.sources?.length ? h("div", null, q.sources.map((x) => `${x.label} ${Math.round(x.share * 100)}%`).join(" · ")) : null,
  );
}

/** One provider's row. */
function row(q: ProviderQuota, now: number): HTMLElement {
  const st = STATE[q.state];
  const blocked = q.until && q.until > now ? q.until : undefined;
  const name = q.kind === "local" ? L("סוכן מקומי", "Local model") : q.id === "claude" ? L("Claude (מנוי)", "Claude (subscription)") : q.name;
  return h(
    "div",
    { class: `q-row q-${q.state}`, "data-id": q.id },
    h(
      "div",
      { class: "row wrap q-head" },
      h("span", { class: "q-ic", "aria-hidden": "true" }, ICON[q.kind]),
      h("b", { class: "grow min0 ell1", dir: "auto" }, name),
      h("span", { class: `tag ${st[2]}` }, L(st[0], st[1])),
    ),
    blocked ? h("div", { class: "xs warn" }, L(`חסום עד ${clock(blocked, now)}`, `Blocked until ${clock(blocked, now)}`)) : null,
    q.kind === "local" ? h("div", { class: "xs mut", dir: "auto" }, q.state === "ok" ? L(`טעון${q.model ? `: ${q.model}` : ""} · אין מכסה, רק המחשב`, `Loaded${q.model ? `: ${q.model}` : ""} · no quota, only the PC`) : q.state === "off" ? L("לא טעון עכשיו", "Not loaded now") : L("לא ידוע", "Unknown")) : null,
    q.health ? h("div", { class: `xs ${q.health.ok ? "mut" : "warn"}`, dir: "auto" }, q.health.ok ? L(`בדיקה אחרונה: ענה (${q.health.model}, ${(q.health.ms / 1000).toFixed(1)} ש׳) ${ago(q.health.at, now)}`, `Last check: answered (${q.health.model}, ${(q.health.ms / 1000).toFixed(1)} s) ${ago(q.health.at, now)}`) : L(`בדיקה אחרונה: לא ענה ${ago(q.health.at, now)}`, `Last check: no answer ${ago(q.health.at, now)}`)) : null,
    q.offWhy ? h("div", { class: "xs mut" }, L(...(q.kind === "codex" ? CODEX_OFF_WHY : OFF_WHY)[q.offWhy])) : null,
    q.bars.map((b) => bar(b, now)),
    counts(q),
    usage(q),
    q.movedAwayToday || q.takenOverToday ? h("div", { class: "xs q-moved", dir: "auto" }, L(`היום: ${q.movedAwayToday ?? 0} עברו הלאה · ${q.takenOverToday ?? 0} נקלטו`, `Today: ${q.movedAwayToday ?? 0} moved away · ${q.takenOverToday ?? 0} taken over`)) : null,
    q.movedTo?.length ? h("div", { class: "xs q-moved", dir: "auto" }, L("↪ העבודה עברה ל: ", "↪ Its work went to: "), q.movedTo.map((m) => L(`${m.name} (${m.tasks} משימות)`, `${m.name} (${m.tasks} ${m.tasks === 1 ? "task" : "tasks"})`)).join(" · ")) : null,
    q.lastRateLimitAt ? h("div", { class: "xs mut" }, L(`הגבלת קצב אחרונה ${ago(q.lastRateLimitAt, now)}`, `Last rate limit ${ago(q.lastRateLimitAt, now)}`)) : null,
    !q.bars.length && !q.offWhy && q.kind !== "local" && q.kind !== "ghostcli" ? h("div", { class: "xs mut" }, q.state === "unknown" ? L("המחשב עוד לא קרא את המכסה", "The PC has not read its quota yet") : L("אין מכסה מדווחת", "No quota reported")) : null,
    h("div", { class: "xs mut q-age" }, q.readAt ? L(`נקרא ${ago(q.readAt, now)}`, `Read ${ago(q.readAt, now)}`) : L("לא נקרא", "Not read")),
  );
}

/** One PC's rows: the task agents, then the chat's free cloud helpers. */
function pcQuotas(pc: HubPresence, snap: { items: ProviderQuota[]; at: number }, single: boolean, now: number): HTMLElement {
  const tasks = snap.items.filter((q) => q.group === "tasks");
  const chat = snap.items.filter((q) => q.group === "chat");
  return h(
    "section",
    { class: "card clip q-pc", "aria-label": L(`מכסות ${pc.name}`, `Quotas of ${pc.name}`) },
    h("div", { class: "row wrap head" }, h("b", null, single ? L("🖥 מחשב", "🖥 Computer") : `🖥 ${pc.name}`), pc.online ? null : h("span", { class: "tag t-off" }, L("המחשב כבוי · כפי שהיה", "PC off · as it was")), h("span", { class: "grow" }), h("span", { class: "mut xs" }, L(`עודכן ${ago(snap.at, now)}`, `Updated ${ago(snap.at, now)}`))),
    h("div", { class: "q-sub mut xs" }, L("סוכני המשימות", "Task agents")),
    h("div", { class: "q-list" }, tasks.map((q) => row(q, now))),
    chat.length ? h("div", { class: "q-sub mut xs" }, L("עוזרי ענן חינמיים (צ׳אט)", "Free cloud helpers (chat)")) : null,
    chat.length ? h("div", { class: "q-list" }, chat.map((q) => row(q, now))) : null,
  );
}

/**
 * The Quotas page: each PC that reported, or a short hint when none did yet (an older KesherAI, or the PC is off).
 *
 * @param v - The page's parts.
 * @returns The page.
 */
export function quotasPage(v: QuotasView): HTMLElement {
  const now = Date.now();
  const pcs = v.devices().filter((p) => p.kind === "pc");
  const reported = pcs.filter((p) => v.device.quotas.has(p.id));
  return h(
    "main",
    { class: "page" },
    h("div", { class: "row wrap" }, h("h1", null, L("📊 מכסות", "📊 Quotas")), h("span", { class: "mut sm" }, L("כמה נשאר לכל ספק, ומתי הוא חוזר", "What is left of each provider, and when it is back")), h("span", { class: "grow" }), h("a", { class: "btn", href: "#agents" }, L("סוכנים ›", "Agents ›"))),
    reported.length
      ? reported.map((pc) => pcQuotas(pc, v.device.quotas.get(pc.id)!, reported.length === 1, now))
      : h("section", { class: "card" }, h("div", { class: "trow mut sm" }, !v.device.paired ? L("חברו את המכשיר הזה כדי לראות את המכסות (לשונית חיבור).", "Pair this device to see the quotas (Pair tab).") : pcs.some((p) => p.online) ? L("המחשב עוד לא שלח מכסות. עדכנו את KesherAI במחשב ודאו שהוא פתוח.", "The PC has not sent its quotas yet. Update KesherAI on the PC and keep it open.") : L("המחשב כבוי: המכסות יגיעו כשהוא יפעל.", "The PC is off: the quotas come when it is on."))),
    h("div", { class: "mut xs q-note" }, L("נשלח נעול מהמחשב: שמות, מספרים ושעות בלבד. מה שהמחשב לא יודע מסומן \"לא ידוע\".", "Sealed on the PC: names, numbers and times only. What the PC does not know shows as \"unknown\".")),
  );
}

/**
 * The "📊 Quotas" button for the Tasks and Agents headers.
 *
 * @returns The link.
 */
export function quotasLink(): HTMLElement {
  return h("a", { class: "btn q-link", href: "#quotas" }, L("📊 מכסות", "📊 Quotas"));
}
