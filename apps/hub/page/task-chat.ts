/**
 * "Task chat" on the hub's Tasks page (design doc: HubTaskChat, desktop and phone): a chat whose only job is organising
 * the task board. The owner writes; a small model on the PC's processor answers and PROPOSES changes; each proposal
 * is a card with Apply / Cancel, and nothing changes before Apply.
 *
 * Everything is sealed between this page and the PC (kinds `taskchat` / `taskchat_answer`): the hub relays ciphertext
 * and never sees a message. The transcript (the newest {@link KEEP} messages) is kept in this browser only. When no
 * PC is on, the panel says "PC is off" and sends nothing.
 *
 * In the phone app, the phone's own model (Gemini Nano, the `OnDeviceModel` plugin; packages/shared/src/phone-model.ts)
 * can answer instead: only while the PC is off (the default), always, or never. It reads the last board the PC sent
 * this page, answers questions about it, and maps changes to the same fixed action list. Its changes are drafts: the
 * phone never applies them. When the PC is on, each draft's message goes to the PC's own task chat, which proposes
 * again under its own rules, and the owner presses Apply there.
 */
import { randomB64url } from "../../../packages/shared/src/hub-crypto.js";
import { ASSIGN_CHOICES } from "../../../packages/shared/src/task-assign.js";
import { TASK_CHAT_STARTERS, applyStarter } from "../../../packages/shared/src/task-chat-starters.js";
import { boardStatus, TASK_CHAT_LIMITS, type ChatBoardTask, type TaskChatAction, type TaskChatAnswer, type TaskChatLogRow, type TaskChatPartial } from "../../../packages/shared/src/hub-task-chat.js";
import { boardStateOf, parsePhoneModelUse, phoneModelState, phoneTaskChat, PHONE_MODEL_USE_KEY, shouldUsePhoneModel, type PhoneModelState, type PhoneModelUse } from "../../../packages/shared/src/phone-model.js";
import { getLocale, h, L } from "./dom.js";
import { cleanSavedChat } from "./page-input.js";
import { get, put, type HubDevice } from "./device.js";

/** Messages kept in this browser. */
const KEEP = 30;
/** How long the page waits for the small model before it says it did not answer (a CPU model can take a while). */
const WAIT_MS = 150_000;

/** The state of a proposal card. */
export type ProposalState = "open" | "applying" | "applied" | "cancelled" | "expired";

/** The state of the model download ask. */
export type OfferState = "open" | "sending" | "started" | "dismissed";

/** One message of the transcript. */
export interface ChatMsg {
  id: string;
  who: "me" | "pc";
  text: string;
  at: number;
  /** `me`: no answer yet. */
  pending?: boolean;
  /** `me`: the PC did not answer in time; `pc`: a refusal. */
  failed?: boolean;
  proposal?: { id: string; actions: TaskChatAction[]; state: ProposalState; result?: string; destructive?: boolean };
  /** `pc`: the action log (changes of the last 24 hours, each with Undo while it can be undone). */
  log?: TaskChatLogRow[];
  /** `pc`: the chat model is missing on the PC; the card asks whether to download it. */
  getModel?: { name: string; sizeGb: number; state: OfferState };
  /** `me`: answered by the phone's own model. */
  onPhone?: boolean;
  /** `pc`, from the phone model: the changes it drafted, and whether its message went to the PC yet. */
  draft?: { text: string; actions: TaskChatAction[]; state: "waiting" | "sent" | "dropped" };
}

/** What the panel needs from the page. */
export interface TaskChatView {
  device: HubDevice;
  render: () => void;
}

/** The panel's state: the transcript, the draft, whether it is open (undefined = open when there are messages). */
/** The transcript and the panel's state. `partial`: the PC model's reply so far per ask (shown while it writes, never saved). */
const chat: { msgs: ChatMsg[]; draft: string; open?: boolean; loaded: boolean; wired: boolean; applying: Map<string, string>; getting: Map<string, string>; partial: Map<string, string> } = { msgs: [], draft: "", loaded: false, wired: false, applying: new Map(), getting: new Map(), partial: new Map() };

/** Loads the saved transcript once (an ask older than the wait is marked unanswered). */
export function loadTaskChat(render: () => void): void {
  if (chat.loaded) return;
  chat.loaded = true;
  void get<unknown>("taskchat")
    .then((saved) => {
      if (!Array.isArray(saved)) return;
      chat.msgs = cleanSavedChat(saved).slice(-KEEP).map((m) => ({ ...m, ...(m.pending && Date.now() - m.at > WAIT_MS ? { pending: false, failed: true } : {}), ...(m.proposal?.state === "applying" ? { proposal: { ...m.proposal, state: "expired" as const } } : {}) }));
      render();
    })
    .catch(() => undefined);
}

/** Saves the transcript in this browser. */
function save(): void {
  chat.msgs = chat.msgs.slice(-KEEP);
  void put("taskchat", chat.msgs).catch(() => undefined);
}

/** The phone app's on-device model plugin (Gemini Nano), when this page runs inside the app. */
interface OnDeviceModel {
  status(): Promise<unknown>;
  generate(o: { prompt: string }): Promise<{ text: string }>;
}
function phonePlugin(): OnDeviceModel | undefined {
  return (globalThis as unknown as { Capacitor?: { Plugins?: { OnDeviceModel?: OnDeviceModel } } }).Capacitor?.Plugins?.OnDeviceModel;
}
/** The phone model's state (asked once a page load) and the setting. */
const phone: { state?: PhoneModelState; asked: boolean } = { asked: false };
function phoneUse(): PhoneModelUse {
  try { return parsePhoneModelUse(localStorage.getItem(PHONE_MODEL_USE_KEY)); } catch { return "offline"; }
}
/** Whether the phone model answers now (and asks the app once whether it has one). */
function onPhone(v: TaskChatView): boolean {
  const plugin = phonePlugin();
  if (!plugin) return false;
  if (!phone.asked) {
    phone.asked = true;
    void plugin.status().then((r) => { phone.state = phoneModelState(r); v.render(); }).catch(() => { phone.state = "unsupported"; });
  }
  return shouldUsePhoneModel(phoneUse(), !!target(v.device), phone.state ?? "unsupported");
}
/** The last board the PC sent this page, as the task chat lists it. */
function lastBoard(d: HubDevice): ChatBoardTask[] {
  return d.tasks.filter((t) => t.inbox).map((t) => ({ taskId: t.taskId, title: t.title, state: boardStateOf(t.status), executor: t.inbox!.executor }));
}

/** Answers on the phone's own model: a reply, and the changes it drafted (never applied here). */
async function sayOnPhone(v: TaskChatView): Promise<void> {
  const text = chat.draft.trim().slice(0, TASK_CHAT_LIMITS.textChars);
  const plugin = phonePlugin();
  if (!text || !plugin) return;
  const id = randomB64url(9);
  const ask: ChatMsg = { id, who: "me", text, at: Date.now(), pending: true, onPhone: true };
  chat.msgs.push(ask);
  chat.draft = "";
  save();
  v.render();
  const c = phoneTaskChat(lastBoard(v.device), text);
  try {
    const r = c.read((await plugin.generate({ prompt: c.prompt })).text ?? "");
    ask.pending = false;
    chat.msgs.push({
      id: randomB64url(6),
      who: "pc",
      text: r.reply || L("הנה מה שהבנתי:", "Here is what I understood:"),
      at: Date.now(),
      ...(r.actions.length ? { draft: { text, actions: r.actions, state: "waiting" as const } } : {}),
    });
  } catch {
    ask.pending = false;
    ask.failed = true;
  }
  save();
  v.render();
  syncDrafts(v);
}

/** When a PC is on: each waiting draft's message goes to the PC's own task chat (it proposes again; Apply is there). */
function syncDrafts(v: TaskChatView): void {
  const pc = target(v.device);
  if (!pc) return;
  for (const m of chat.msgs) {
    if (m.draft?.state !== "waiting") continue;
    m.draft.state = "sent";
    const id = randomB64url(9);
    chat.msgs.push({ id, who: "me", text: m.draft.text, at: Date.now(), pending: true });
    save();
    void v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "say", text: m.draft.text, at: Date.now() }).then((sent) => {
      if (!sent) fail(id, v.render);
      else setTimeout(() => fail(id, v.render), WAIT_MS);
    });
  }
  v.render();
}

/** The PC the chat talks to: the first one that is on. */
function target(d: HubDevice) {
  return d.onlinePcs()[0];
}

/** Puts an answer into the transcript (the page calls this for every sealed `taskchat_answer`). */
export function onChatAnswer(a: TaskChatAnswer, render: () => void): void {
  chat.partial.delete(a.chatId);
  const ask = chat.msgs.find((m) => m.id === a.chatId && m.who === "me");
  const applyOf = chat.applying.get(a.chatId);
  chat.applying.delete(a.chatId);
  const card = applyOf ? chat.msgs.find((m) => m.proposal?.id === applyOf) : undefined;
  const getOf = chat.getting.get(a.chatId);
  chat.getting.delete(a.chatId);
  const offer = getOf ? chat.msgs.find((m) => m.id === getOf)?.getModel : undefined;
  if (offer) {
    offer.state = a.kind === "reply" ? "started" : "open";
    chat.msgs.push({ id: randomB64url(6), who: "pc", text: a.text, at: Date.now(), ...(a.kind === "refused" ? { failed: true } : {}) });
  } else if (a.kind === "applied" && card?.proposal) {
    card.proposal.state = "applied";
    card.proposal.result = a.text;
  } else if (a.kind === "refused" && card?.proposal) {
    // The PC no longer has it (expired, or a restart): the card cannot be applied any more.
    card.proposal.state = "expired";
    card.proposal.result = a.text;
  } else if (a.kind === "log" && ask) {
    ask.pending = false;
    chat.msgs.push({ id: randomB64url(6), who: "pc", text: a.log?.length ? L("השינויים ב-24 השעות האחרונות:", "Changes of the last 24 hours:") : L("עוד לא בוצעו שינויים.", "No changes yet."), at: Date.now(), ...(a.log?.length ? { log: a.log } : {}) });
  } else if (a.kind === "undone" && ask) {
    ask.pending = false;
    chat.msgs.push({ id: randomB64url(6), who: "pc", text: L(`בוטל (${a.text}).`, `Undone (${a.text}).`), at: Date.now() });
  } else if (a.kind === "cancelled") {
    // The card already shows "cancelled" (set when pressed).
  } else if (ask) {
    ask.pending = false;
    chat.msgs.push({ id: randomB64url(6), who: "pc", text: a.text, at: Date.now(), ...(a.kind === "refused" ? { failed: true } : {}), ...(a.proposal ? { proposal: { ...a.proposal, state: "open" as const } } : {}), ...(a.getModel ? { getModel: { ...a.getModel, state: "open" as const } } : {}) });
  } else return;
  save();
  render();
}

/**
 * Sends a fixed sentence as a message (a chip). The PC reads these by rules, without the model, so the chips work while
 * the model is busy or off.
 */
async function sayChip(v: TaskChatView, label: string, text: string): Promise<void> {
  const pc = target(v.device);
  if (!pc) return;
  const id = randomB64url(9);
  chat.msgs.push({ id, who: "me", text: label, at: Date.now(), pending: true });
  save();
  v.render();
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "say", text, at: Date.now() });
  if (!sent) fail(id, v.render);
  else setTimeout(() => fail(id, v.render), WAIT_MS);
}

/** Undo on the action log: one row, or the newest change when `logId` is absent. */
async function undoChange(v: TaskChatView, logId?: string): Promise<void> {
  const pc = target(v.device);
  if (!pc) return;
  const id = randomB64url(9);
  chat.msgs.push({ id, who: "me", text: L("בטל שינוי", "Undo a change"), at: Date.now(), pending: true });
  save();
  v.render();
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "undo", ...(logId ? { logId } : {}), at: Date.now() });
  if (!sent) fail(id, v.render);
  else setTimeout(() => fail(id, v.render), WAIT_MS);
}

/** Asks for the action log. */
async function askLog(v: TaskChatView): Promise<void> {
  const pc = target(v.device);
  if (!pc) return;
  const id = randomB64url(9);
  chat.msgs.push({ id, who: "me", text: L("מה שיניתי?", "What changed?"), at: Date.now(), pending: true });
  save();
  v.render();
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "log", at: Date.now() });
  if (!sent) fail(id, v.render);
  else setTimeout(() => fail(id, v.render), WAIT_MS);
}

/** Sends the draft as a message. */
async function say(v: TaskChatView): Promise<void> {
  const text = chat.draft.trim().slice(0, TASK_CHAT_LIMITS.textChars);
  const pc = target(v.device);
  if (!text || !pc) return;
  const id = randomB64url(9);
  chat.msgs.push({ id, who: "me", text, at: Date.now(), pending: true });
  chat.draft = "";
  save();
  v.render();
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "say", text, at: Date.now() });
  if (!sent) fail(id, v.render);
  else setTimeout(() => fail(id, v.render), WAIT_MS);
}

/**
 * The "What runs now?" chip: the PC answers from the board without the model (op `status`), so it works even while the
 * small model is busy or not on this PC.
 */
async function askStatus(v: TaskChatView): Promise<void> {
  const pc = target(v.device);
  if (!pc) return;
  const id = randomB64url(9);
  chat.msgs.push({ id, who: "me", text: L("מה רץ עכשיו?", "What runs now?"), at: Date.now(), pending: true });
  save();
  v.render();
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "status", lang: getLocale(), at: Date.now() });
  if (!sent) fail(id, v.render);
  else {
    setTimeout(() => fail(id, v.render), WAIT_MS);
    // The small model's short summary follows the instant line (a quiet answer when the model is busy or off).
    void v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "summary", lang: getLocale(), at: Date.now() });
  }
}

/** A message that got no answer in time is marked, once. */
function fail(id: string, render: () => void): void {
  chat.partial.delete(id);
  const m = chat.msgs.find((x) => x.id === id);
  if (!m?.pending) return;
  m.pending = false;
  m.failed = true;
  save();
  render();
}

/** Apply or Cancel on a proposal card. */
async function decide(v: TaskChatView, msg: ChatMsg, op: "apply" | "cancel"): Promise<void> {
  const p = msg.proposal;
  const pc = target(v.device);
  if (!p || p.state !== "open") return;
  if (op === "cancel") p.state = "cancelled";
  else if (!pc) return;
  else p.state = "applying";
  const id = randomB64url(9);
  if (op === "apply") chat.applying.set(id, p.id);
  save();
  v.render();
  if (!pc) return;
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op, proposalId: p.id, ...(op === "apply" && p.destructive ? { confirmBulk: true } : {}), at: Date.now() });
  if (!sent && op === "apply") {
    p.state = "open";
    chat.applying.delete(id);
    save();
    v.render();
  }
}

/** The owner tapped "Download": the only way the PC downloads the model for this chat. */
async function getModel(v: TaskChatView, msg: ChatMsg): Promise<void> {
  const o = msg.getModel;
  const pc = target(v.device);
  if (!o || !pc || o.state !== "open") return;
  o.state = "sending";
  const id = randomB64url(9);
  chat.getting.set(id, msg.id);
  save();
  v.render();
  const reopen = () => {
    if (!chat.getting.delete(id)) return;
    o.state = "open";
    save();
    v.render();
  };
  const sent = await v.device.sendTaskChat(pc, { type: "taskchat", chatId: id, op: "getmodel", at: Date.now() });
  if (!sent) reopen();
  else setTimeout(reopen, WAIT_MS);
}

/** "The model is not on the PC, download it?": it only asks; nothing is downloaded before the tap. */
function modelCard(v: TaskChatView, m: ChatMsg): HTMLElement {
  const o = m.getModel!;
  const size = `\u2066${o.sizeGb} GB\u2069`;
  return h(
    "div",
    { class: "tc-prop", role: "group", "aria-label": L("הורדת מודל", "Model download") },
    h("b", { class: "sm" }, L("המודל לא נמצא במחשב. להוריד אותו?", "The model is not on this PC. Download it?")),
    h("div", { class: "xs mut", dir: "auto" }, `${o.name} · ${size}`),
    o.state === "open" || o.state === "sending"
      ? h(
          "div",
          { class: "row wrap" },
          h("button", { type: "button", class: "btn pri", disabled: o.state === "sending" || !target(v.device), onclick: () => void getModel(v, m) }, o.state === "sending" ? L("שולח…", "Sending…") : L(`הורד (${size})`, `Download (${size})`)),
          h("button", { type: "button", class: "btn", disabled: o.state === "sending", onclick: () => { o.state = "dismissed"; save(); v.render(); } }, L("לא עכשיו", "Not now")),
        )
      : h("span", { class: `tag ${o.state === "started" ? "t-ok" : "t-off"}` }, o.state === "started" ? L("ההורדה התחילה", "Download started") : L("לא הורד", "Not downloaded")),
  );
}

/** One proposed change, in words. */
export function actionText(a: TaskChatAction): string {
  const who = (to: string) => {
    // The inbox's "claude" executor is Claude Code on the PC (the assign list calls it "claude-code").
    const c = ASSIGN_CHOICES.find((x) => x.to === (to === "claude" ? "claude-code" : to));
    return c ? L(c.he, c.en) : to;
  };
  switch (a.op) {
    case "add":
      return L(`＋ משימה חדשה: ${a.title}${a.executor !== "auto" ? ` (${who(a.executor)})` : ""}${a.category ? ` · קטגוריה ${a.category}` : ""}${a.size ? ` · ${a.size}` : ""}`, `＋ New task: ${a.title}${a.executor !== "auto" ? ` (${who(a.executor)})` : ""}${a.category ? ` · category ${a.category}` : ""}${a.size ? ` · ${a.size}` : ""}`);
    case "split":
      return L(`✂ פיצול "${a.title}" ל-${a.parts.length} משימות: ${a.parts.map((p) => p.title).join(" · ")}. המקורית נדלגת.`, `✂ Split "${a.title}" into ${a.parts.length}: ${a.parts.map((p) => p.title).join(" · ")}. The original is skipped.`);
    case "assign":
      return L(`↪ "${a.title}" ← ${who(a.to)}`, `↪ "${a.title}" → ${who(a.to)}`);
    case "category":
      return L(`🏷 קטגוריה ${a.category}: ${a.title}`, `🏷 Category ${a.category}: ${a.title}`);
    case "priority":
      return a.priority === "high" ? L(`⬆ לראש הרשימה: ${a.title}`, `⬆ To the top: ${a.title}`) : a.priority === "low" ? L(`⬇ לסוף הרשימה: ${a.title}`, `⬇ To the bottom: ${a.title}`) : L(`↔ סדר רגיל: ${a.title}`, `↔ Normal order: ${a.title}`);
    case "queue":
      return L(`⏭ הוספה לתור: ${a.title}`, `⏭ Add to the queue: ${a.title}`);
    case "unqueue":
      return L(`⏏ הוצאה מהתור: ${a.title}`, `⏏ Take out of the queue: ${a.title}`);
    case "skip":
      return L(`🗑 דילוג (סגירה): ${a.title}`, `🗑 Skip (close): ${a.title}`);
    case "run":
      return L(`▶ להריץ עכשיו: ${a.title}`, `▶ Run now: ${a.title}`);
    case "stop":
      return L(`■ עצירה (העבודה עד עכשיו נשמרת): ${a.title}`, `■ Stop (the work so far is kept): ${a.title}`);
    case "research":
      return L(`🔎 מחקר חדש בתור של Gemini: ${a.title}`, `🔎 New research prompt in the Gemini queue: ${a.title}`);
    case "companion":
      return L(`🧭 Companion: ${({ open: "לפתוח", update: "לעדכן", repair: "לתקן", restart: "להפעיל מחדש", stop: "לסגור" })[a.command]} את KesherAI`, `🧭 Companion: ${a.command} KesherAI`);
  }
}

/** The proposal card: the changes, and Apply / Cancel while it is open. */
function proposalCard(v: TaskChatView, m: ChatMsg): HTMLElement {
  const p = m.proposal!;
  const done: Record<Exclude<ProposalState, "open" | "applying">, [string, string, string]> = {
    applied: ["✓ הוחל", "✓ Applied", "t-ok"],
    cancelled: ["בוטל", "Cancelled", "t-off"],
    expired: ["פג תוקף", "Expired", "t-off"],
  };
  const d = p.state === "open" || p.state === "applying" ? undefined : done[p.state];
  return h(
    "div",
    { class: "tc-prop", role: "group", "aria-label": L("שינויים מוצעים", "Proposed changes") },
    h("div", { class: "row wrap" }, h("b", { class: "sm grow" }, L("שינויים מוצעים", "Proposed changes")), d ? h("span", { class: `tag ${d[2]}` }, L(d[0], d[1])) : null),
    h("ul", { class: "tc-acts sm" }, p.actions.map((a) => h("li", { dir: "auto" }, actionText(a)))),
    p.result ? h("div", { class: "xs mut", dir: "auto" }, p.result) : null,
    p.state === "open" || p.state === "applying"
      ? h(
          "div",
          { class: "row wrap" },
          h("button", { type: "button", class: `btn ${p.destructive ? "bad" : "pri"}`, disabled: p.state === "applying" || !target(v.device), onclick: () => void decide(v, m, "apply") }, p.state === "applying" ? L("מחיל…", "Applying…") : p.destructive ? L(`אשר סגירה של ${p.actions.length} משימות`, `Confirm closing ${p.actions.length} tasks`) : L("החל", "Apply")),
          h("button", { type: "button", class: "btn", disabled: p.state === "applying", onclick: () => void decide(v, m, "cancel") }, L("בטל", "Cancel")),
          h("span", { class: "xs mut" }, L("שום דבר לא משתנה לפני ההחלה", "Nothing changes before Apply")),
        )
      : null,
  );
}

/**
 * Shows the PC model's reply so far under the ask it belongs to (the page calls this for every sealed
 * `taskchat_partial`). Ignored once the ask is answered or given up on, and when it is not longer than what is shown
 * (a late or repeated piece).
 *
 * @param p - The partial reply.
 * @param render - Draws the panel again.
 */
export function onChatPartial(p: TaskChatPartial, render: () => void): void {
  const ask = chat.msgs.find((m) => m.id === p.chatId && m.who === "me");
  if (!ask?.pending || p.text.length <= (chat.partial.get(p.chatId)?.length ?? 0)) return;
  chat.partial.set(p.chatId, p.text);
  render();
}

/** The reply being written (hidden from screen readers: the full answer that replaces it is read out once). */
function writingBubble(text: string): HTMLElement {
  return h(
    "div",
    { class: "tc-msg tc-pc tc-writing", "aria-hidden": "true" },
    h("div", { class: "tc-text sm", dir: "auto" }, text),
    h("div", { class: "xs mut" }, L("כותב…", "Writing…")),
  );
}

/** One message bubble. */
function bubble(v: TaskChatView, m: ChatMsg): HTMLElement {
  return h(
    "div",
    { class: `tc-msg ${m.who === "me" ? "tc-me" : "tc-pc"}${m.failed ? " tc-bad" : ""}` },
    h("div", { class: "tc-text sm", dir: "auto" }, m.text),
    m.pending ? h("div", { class: "xs mut", role: "status" }, m.onPhone ? L("חושב בטלפון…", "Thinking on the phone…") : L("חושב במעבד של המחשב…", "Thinking on the PC's processor…")) : null,
    m.who === "me" && m.failed ? h("div", { class: "xs tc-err" }, L("אין תשובה מהמחשב. נסו שוב.", "No answer from the PC. Try again.")) : null,
    m.proposal ? proposalCard(v, m) : null,
    m.getModel ? modelCard(v, m) : null,
    m.log ? logList(v, m.log) : null,
    m.draft ? draftCard(v, m) : null,
  );
}

/** The action log: each change of the last 24 hours with its time, and Undo while it can be undone. */
function logList(v: TaskChatView, rows: TaskChatLogRow[]): HTMLElement {
  return h(
    "ul",
    { class: "tc-acts sm", "aria-label": L("יומן שינויים", "Action log") },
    rows.map((r) =>
      h(
        "li",
        { dir: "auto" },
        h("span", { class: "xs mut" }, new Date(r.at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" })),
        ` ${r.text} `,
        r.undone ? h("span", { class: "tag t-off" }, L("בוטל", "Undone")) : r.undoable ? h("button", { type: "button", class: "btn xs", disabled: !target(v.device), onclick: () => void undoChange(v, r.id) }, L("בטל", "Undo")) : null,
      ),
    ),
  );
}

/** The changes the phone model drafted: shown, never applied here; they go to the PC when it is on. */
function draftCard(v: TaskChatView, m: ChatMsg): HTMLElement {
  const d = m.draft!;
  const tag: Record<typeof d.state, [string, string]> = { waiting: ["ממתין למחשב", "Waiting for the PC"], sent: ["נשלח למחשב", "Sent to the PC"], dropped: ["בוטל", "Dropped"] };
  return h(
    "div",
    { class: "tc-prop", role: "group", "aria-label": L("טיוטת שינויים", "Draft changes") },
    h("div", { class: "row wrap" }, h("b", { class: "sm grow" }, `📱 ${L("טיוטה מהטלפון", "Draft from the phone")}`), h("span", { class: `tag ${d.state === "sent" ? "t-ok" : "t-off"}` }, L(...tag[d.state]))),
    h("ul", { class: "tc-acts sm" }, d.actions.map((a) => h("li", { dir: "auto" }, actionText(a)))),
    d.state === "waiting"
      ? h(
          "div",
          { class: "row wrap" },
          h("span", { class: "xs mut grow" }, L("כשהמחשב יידלק הוא יציע את זה שוב, ותחליטו שם", "When the PC is on it proposes this again, and you decide there")),
          h("button", { type: "button", class: "btn xs", onclick: () => { d.state = "dropped"; save(); v.render(); } }, L("בטל", "Drop")),
        )
      : null,
  );
}

/** "What runs now?" while the PC is off: the same fixed summary, from the last board the PC sent (no model). */
function statusOnPhone(v: TaskChatView): void {
  const at = Date.now();
  chat.msgs.push({ id: randomB64url(9), who: "me", text: L("מה רץ עכשיו?", "What runs now?"), at, onPhone: true });
  chat.msgs.push({ id: randomB64url(6), who: "pc", text: boardStatus(lastBoard(v.device), getLocale() === "he"), at });
  save();
  v.render();
}

/** The phone model's setting: only while the PC is off (default), always, or never. Kept in this browser. */
function phoneUseSelect(v: TaskChatView): HTMLElement {
  const sel = h(
    "select",
    { class: "inp xs", "aria-label": L("מתי מודל הטלפון עונה", "When the phone model answers"), onchange: (e) => { try { localStorage.setItem(PHONE_MODEL_USE_KEY, (e.target as HTMLSelectElement).value); } catch { /* private mode */ } v.render(); } },
    h("option", { value: "offline" }, L("מודל הטלפון: רק כשהמחשב כבוי", "Phone model: only when the PC is off")),
    h("option", { value: "always" }, L("מודל הטלפון: תמיד", "Phone model: always")),
    h("option", { value: "off" }, L("מודל הטלפון: אף פעם", "Phone model: never")),
  );
  sel.value = phoneUse();
  return sel;
}

/**
 * The panel on the Tasks page: a header that folds it, the messages, and the input.
 *
 * @param v - The page's device and its redraw.
 * @returns The section.
 */
export function taskChatPanel(v: TaskChatView): HTMLElement {
  if (!chat.wired) {
    chat.wired = true;
    v.device.chatListener = (_pc, a) => onChatAnswer(a, v.render);
    v.device.chatPartialListener = (_pc, p) => onChatPartial(p, v.render);
  }
  loadTaskChat(v.render);
  const pc = target(v.device);
  const usePhone = onPhone(v);
  if (pc && chat.msgs.some((m) => m.draft?.state === "waiting")) queueMicrotask(() => syncDrafts(v));
  const open = chat.open ?? chat.msgs.length > 0;
  const toggle = h("button", { type: "button", class: "btn grow tc-head", "aria-expanded": String(open), onclick: () => { chat.open = !open; v.render(); } }, h("span", null, `🧭 ${L("שיחת ניהול (משימות, מחקר, עיצוב, קוד)", "Lead chat (tasks, research, design, code)")}`), h("span", { class: "mut xs" }, open ? "▾" : "▸"));
  if (!open) return h("section", { class: "card tchat" }, h("div", { class: "row wrap" }, toggle, !pc ? h("span", { class: "tag t-off" }, L("המחשב כבוי", "PC is off")) : null));
  const send = () => void (usePhone ? sayOnPhone(v) : say(v));
  const can = !!pc || usePhone;
  const input = h("textarea", {
    class: "inp area tc-input",
    rows: 2,
    maxlength: TASK_CHAT_LIMITS.textChars,
    dir: "auto",
    placeholder: can ? L("למשל: תוסיף משימה לתקן X, העבר את משימות השעון לראש, סגור כפילויות", "e.g. add a task to fix X, move the watch tasks to the top, close duplicates") : L("המחשב כבוי", "PC is off"),
    "aria-label": L("הודעה לצ'אט המשימות", "Message to the task chat"),
    disabled: !can,
    oninput: (e) => { chat.draft = (e.target as HTMLTextAreaElement).value; },
    onkeydown: (e) => { const k = e as KeyboardEvent; if (k.key === "Enter" && (k.ctrlKey || k.metaKey)) { k.preventDefault(); send(); } },
  });
  input.value = chat.draft;
  return h(
    "section",
    { class: "card tchat" },
    h("div", { class: "row wrap" }, toggle, pc ? h("span", { class: "tag t-ok" }, pc.name) : h("span", { class: "tag t-off" }, L("המחשב כבוי", "PC is off")), usePhone ? h("span", { class: "tag" }, `📱 ${L("מודל הטלפון", "Phone model")}`) : null),
    h("div", { class: "xs mut tc-note" }, usePhone
      ? L("המודל של הטלפון (Gemini Nano) עונה מהלוח האחרון שהמחשב שלח, בלי אינטרנט. שינויים נשמרים כטיוטות ועוברים למחשב כשהוא נדלק; ההחלה שם.", "The phone's own model (Gemini Nano) answers from the last board the PC sent, offline. Changes are kept as drafts and go to the PC when it is on; you Apply them there.")
      : L("מודל קטן על המעבד של המחשב מארגן את הלוח. ההודעות מוצפנות בינך לבין המחשב; המרכז לא רואה אותן.", "A small model on the PC's processor organises the board. Messages are sealed between you and the PC; the hub never sees them.")),
    !pc && !usePhone ? h("div", { class: "tc-off sm", role: "status" }, L("המחשב כבוי. הצ'אט יחזור כשיידלק.", "The PC is off. The chat is back when it is on.")) : null,
    h("div", { class: "tc-list", role: "log", "aria-live": "polite" }, chat.msgs.length ? chat.msgs.flatMap((m) => (m.pending && chat.partial.has(m.id) ? [bubble(v, m), writingBubble(chat.partial.get(m.id)!)] : [bubble(v, m)])) : h("div", { class: "mut sm" }, L("עוד אין הודעות. אפשר לבקש: להוסיף משימה, לפצל, להעביר למבצע אחר, להוסיף לתור, להריץ או לעצור, או לסגור כפילות.", "No messages yet. Ask it to add a task, split one, give one to another executor, queue, run or stop one, or close a duplicate."))),
    h("div", { class: "row wrap" }, h("button", { type: "button", class: "btn xs", disabled: !can, title: L("עונה מהלוח, בלי המודל", "Answered from the board, without the model"), onclick: () => (pc ? void askStatus(v) : statusOnPhone(v)) }, L("מה רץ עכשיו?", "What runs now?")),
      h("button", { type: "button", class: "btn xs", disabled: !pc, onclick: () => void sayChip(v, L("מה מחכה לי?", "What waits for me?"), "what waits for me") }, L("מה מחכה לי?", "What waits for me?")),
      h("button", { type: "button", class: "btn xs", disabled: !pc, onclick: () => void sayChip(v, L("מכסות", "Quotas"), "what are the quotas") }, L("מכסות", "Quotas")),
      h("button", { type: "button", class: "btn xs", disabled: !pc, onclick: () => void sayChip(v, L("מה תקוע?", "What is stuck?"), "stuck more than a day") }, L("מה תקוע?", "What is stuck?")),
      h("button", { type: "button", class: "btn xs", disabled: !pc, onclick: () => void askLog(v) }, L("מה שיניתי?", "What changed?")),
      h("button", { type: "button", class: "btn xs", disabled: !pc, onclick: () => void undoChange(v) }, L("בטל אחרון", "Undo last")), phonePlugin() && phone.state && phone.state !== "unsupported" ? phoneUseSelect(v) : null),
    // Starter chips (design "Task chat on the CPU model"): they only start the sentence in the box; the owner adds the task's name.
    h("div", { class: "row wrap", role: "group", "aria-label": L("התחלות הודעה", "Message starters") }, ...TASK_CHAT_STARTERS.map((st) =>
      h("button", { type: "button", class: "btn xs", disabled: !can, onclick: () => {
        const next = applyStarter(input.value, L(st.text.he, st.text.en));
        input.value = next.text;
        chat.draft = next.text;
        input.focus();
        input.setSelectionRange(next.caret, next.caret);
      } }, L(st.label.he, st.label.en)))),
    h("div", { class: "row tc-send" }, input, h("button", { type: "button", class: "btn pri", disabled: !can, onclick: send }, L("שלח", "Send"))),
    chat.msgs.length ? h("button", { type: "button", class: "btn xs tc-clear", onclick: () => { chat.msgs = []; save(); v.render(); } }, L("נקה שיחה", "Clear chat")) : null,
  );
}
