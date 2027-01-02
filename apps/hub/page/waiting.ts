/**
 * "Waiting for you" on the hub page and the phone's Cloud tab (the same page): everything on the owner's PCs that
 * waits for an answer, at the top of the dashboard and the Tasks tab, with a count on the tabs. Layout: the design
 * doc's HubWaiting / PhoneHubWaiting boards.
 *
 * - A chat's or a sub-agent's step (the PC's sealed `approvals` snapshot): what (the chat, the tool, a short preview),
 *   who asks and why, with Approve once / Allow for a while / Deny.
 * - A background task's step at a Needs-approval gate (same snapshot, 0b approval cards): Approve once / Edit / Deny;
 *   Edit sends the owner's one-line command, which the PC checks again with the same policy and tiers.
 * - "Run this task in Antigravity?": Run / Not now (one press is one run, as on the PC).
 * - A live agent card that waits (a helper's yes/no, an Antigravity step) and is not in a snapshot: its own buttons.
 *
 * Every answer is a sealed `approval_answer` to that PC, which applies it exactly as its own approval card does; the
 * hub only relays it. Nothing here is stored.
 */
import { isGoing, type AgentCard } from "../../../packages/shared/src/hub-agents.js";
import type { HubApproval, HubPresence } from "../../../packages/shared/src/hub-protocol.js";
import { cleanStepEdit, STEP_EDIT_MAX } from "../../../packages/shared/src/step-tiers.js";
import { h, L, when } from "./dom.js";
import type { HubDevice } from "./device.js";
import { runWithUndo } from "./run-button.js";

/** One thing waiting for the owner. */
export type WaitingEntry = { pc: HubPresence; item: HubApproval; sent?: string; card?: undefined } | { pc: HubPresence; card: AgentCard; sent?: string; item?: undefined };

/**
 * Everything waiting for the owner on the PCs that are on: the PCs' approval snapshots, then waiting agent cards that
 * no snapshot lists (by request id), newest first.
 *
 * @param device - The page's device.
 * @returns The entries.
 */
export function waitingEntries(device: Pick<HubDevice, "waiting" | "agents" | "agentActions" | "presence">): WaitingEntry[] {
  const out: WaitingEntry[] = device.waiting();
  const listed = new Set(out.map((e) => `${e.pc.id}/${e.item!.requestId}`));
  for (const c of device.agents.values()) {
    const w = c.state.state === "waiting" ? c.state.waiting : undefined;
    const pc = device.presence.find((d) => d.id === c.deviceId && d.online);
    if (!w || !pc || !isGoing(c) || listed.has(`${pc.id}/${w.requestId}`)) continue;
    const sent = device.agentActions.get(`${c.deviceId}/${c.runId}`);
    out.push({ pc, card: c, ...(sent ? { sent } : {}) });
  }
  return out;
}

/** "Allow for a while": how long, as on the PC's own card (minutes). */
const FOR: Array<[number, string, string]> = [
  [15, "15 דקות", "15 minutes"],
  [60, "שעה", "1 hour"],
  [240, "4 שעות", "4 hours"],
];
let forMinutes = 60;

/** What the section needs from the page. */
export interface WaitingView {
  device: HubDevice;
  render: () => void;
  /** Opens an agent card on the Agents tab. */
  openAgent: (key: string) => void;
}

/** The buttons of one entry, or "Sent to the PC…" once answered. */
function buttons(v: WaitingView, e: WaitingEntry): HTMLElement {
  if (e.sent) return h("div", { class: "row wrap acts" }, h("span", { class: "tag t-run" }, L("נשלח למחשב…", "Sent to the PC…")));
  const off = !v.device.connected;
  const btn = (label: string, cls: string, run: () => Promise<boolean>, title?: string) =>
    h("button", { type: "button", class: `btn sm-btn ${cls}`, disabled: off, title, onclick: (ev: Event) => { ev.stopPropagation(); void run().then((ok) => !ok && v.render()); } }, label);
  if (e.card) {
    const c = e.card;
    const w = c.state.waiting!;
    const [yes, no] = w.reason === "run-press" ? [L("▶ הרץ", "▶ Run"), L("לא עכשיו", "Not now")] : w.reason === "ask" ? [L("כן", "Yes"), L("לא", "No")] : [L("✓ אשר פעם אחת", "✓ Approve once"), L("דחה", "Deny")];
    // Run counts 5 seconds first ("Starting in 5… Undo"); the answer is sent only after that.
    const first = w.reason === "run-press" ? runWithUndo(v.device, w.requestId, yes, () => void v.device.answerAgent(c, "allow"), { off }) : btn(yes, "pri", () => v.device.answerAgent(c, "allow"));
    const counting = w.reason === "run-press" && v.device.runCountdown(w.requestId) !== undefined;
    return h("div", { class: "row wrap acts" }, first, counting ? null : btn(no, "", () => v.device.answerAgent(c, "deny")), h("button", { type: "button", class: "btn sm-btn", onclick: () => v.openAgent(`${c.deviceId}/${c.runId}`) }, L("כרטיס ›", "Card ›")));
  }
  const a = e.item;
  const pc = e.pc.id;
  if (a.kind === "run") {
    // Run / Start counts 5 seconds first ("Starting in 5… Undo"); the answer is sent only after that.
    const go = runWithUndo(v.device, a.requestId, a.next ? L("▶ התחל", "▶ Start") : L("▶ הרץ", "▶ Run"), () => void v.device.answerApproval(pc, a, "allow"), { off });
    if (v.device.runCountdown(a.requestId) !== undefined) return h("div", { class: "row wrap acts" }, go);
    // "Next in line": Start / Skip (the PC asks about the one after) / Clear the queue (its tasks wait for Run again).
    if (a.next) return h("div", { class: "row wrap acts" }, go, btn(L("דלג", "Skip"), "", () => v.device.answerApproval(pc, a, "deny")), btn(L("נקה את התור", "Clear the queue"), "", () => v.device.answerApproval(pc, a, "clear")));
    return h("div", { class: "row wrap acts" }, go, btn(L("לא עכשיו", "Not now"), "", () => v.device.answerApproval(pc, a, "deny")));
  }
  const label = FOR.find(([m]) => m === forMinutes) ?? FOR[1]!;
  // Edit: the owner's own command in place of the agent's (one line); a blocked or bad edit is refused by the PC.
  const edit = () => {
    const raw = prompt(L(`ערוך את הפקודה (שורה אחת, עד ${STEP_EDIT_MAX} תווים). המחשב בודק אותה שוב לפני שהיא רצה.`, `Edit the command (one line, up to ${STEP_EDIT_MAX} characters). The PC checks it again before it runs.`), a.preview);
    if (raw === null) return Promise.resolve(true);
    const cmd = cleanStepEdit(raw);
    if (!cmd || cmd === a.preview) {
      if (!cmd) alert(L(`שורה אחת, עד ${STEP_EDIT_MAX} תווים.`, `One line, up to ${STEP_EDIT_MAX} characters.`));
      return Promise.resolve(true);
    }
    return v.device.answerApproval(pc, a, "allow", undefined, cmd);
  };
  return h(
    "div",
    { class: "row wrap acts" },
    btn(L("✓ אשר פעם אחת", "✓ Approve once"), "pri", () => v.device.answerApproval(pc, a, "allow")),
    a.forWhile
      ? h(
          "span",
          { class: "row wfor" },
          btn(L(`אשר ל${label[1]}`, `Allow for ${label[2].toLowerCase()}`), "", () => v.device.answerApproval(pc, a, "allow", forMinutes), L(`בלי לשאול שוב על ${a.tool} בצ׳אט הזה`, `No more asking for ${a.tool} in this chat`)),
          h(
            "select",
            { class: "inp wsel", "aria-label": L("לכמה זמן לאשר", "Allow for how long"), onchange: (ev: Event) => { forMinutes = Number((ev.target as HTMLSelectElement).value); v.render(); } },
            FOR.map(([m, he, en]) => h("option", { value: m, selected: m === forMinutes }, L(he, en))),
          ),
        )
      : null,
    a.editable ? btn(L("✎ ערוך", "✎ Edit"), "", edit, L("לשנות את הפקודה לפני שמאשרים", "Change the command before allowing it")) : null,
    btn(L("דחה", "Deny"), "bad", () => v.device.answerApproval(pc, a, "deny")),
  );
}

/** One entry: what, who and why, then the buttons. */
function entry(v: WaitingView, e: WaitingEntry): HTMLElement {
  const a = e.item;
  const c = e.card;
  const what = a ? (a.kind === "run" ? (a.next ? a.title : (a.title ?? "").replace(/^Run in Antigravity\? /, "")) : a.title || a.tool) : c!.state.title;
  const icon = a ? (a.kind === "run" ? "✦" : a.who ? "🤖" : "💬") : c!.state.waiting?.reason === "run-press" ? "✦" : "🤖";
  const who = a ? (a.kind === "run" ? (a.next ? L("הבא בתור: להתחיל?", "Next in line: start?") : L("להריץ ב-Antigravity?", "Run in Antigravity?")) : a.who ? L(`סוכן משנה: ${a.who}`, `Sub-agent: ${a.who}`) : L("הסוכן של הצ׳אט", "The chat's agent")) : L("סוכן", "Agent");
  const why = a ? a.reason : (c!.state.waiting?.summary ?? "");
  const reqId = a ? a.requestId : c?.state.waiting?.requestId;
  const shown = reqId ? fromNotification(reqId) : false;
  const el = h(
    "div",
    { class: `acard wait wentry${shown ? " hl" : ""}`, role: "group", "aria-label": what },
    h("div", { class: "row" }, h("span", { "aria-hidden": "true" }, icon), h("b", { class: "grow ell1", dir: "auto" }, what), a && a.kind === "tool" ? h("span", { class: "chip mono" }, a.tool) : null),
    h("div", { class: "row wrap mut xs" }, h("span", null, who), h("span", null, `🖥 ${e.pc.name}`), a?.at ? h("span", null, when(a.at)) : null),
    why ? h("div", { class: "sm warn wrapl", dir: "auto" }, why) : null,
    a?.preview ? h("pre", { class: "xs mono wprev", dir: "ltr" }, a.preview) : null,
    reqId && v.device.refused.has(reqId) ? h("div", { class: "sm warn wrapl", role: "alert", dir: "auto" }, v.device.refused.get(reqId)!) : null,
    buttons(v, e),
  );
  if (shown && scrolledFor !== location.hash) {
    scrolledFor = location.hash;
    setTimeout(() => el.scrollIntoView({ block: "center" }), 0);
  }
  return el;
}

/** The address a notification's tap opened ("#waiting=<requestId>") that was already scrolled to. */
let scrolledFor = "";

/**
 * Whether the page was opened by a tap on this ask's notification (`/#waiting=<requestId>`, ask-note.ts).
 *
 * @param requestId - The ask.
 * @returns True for the ask the notification showed.
 */
function fromNotification(requestId: string): boolean {
  return location.hash === `#waiting=${encodeURIComponent(requestId)}`;
}

/**
 * The "Waiting for you" section, or nothing when nothing waits.
 *
 * @param v - The page's parts.
 * @returns The section.
 */
export function waitingSection(v: WaitingView): HTMLElement | null {
  const list = waitingEntries(v.device);
  if (!list.length) return null;
  return h(
    "section",
    { class: "card clip waiting", "aria-label": L("מחכה לך", "Waiting for you"), "aria-live": "polite" },
    h("div", { class: "row head" }, h("b", null, L("⏳ מחכה לך", "⏳ Waiting for you")), h("span", { class: "tag t-ask" }, String(list.length)), h("span", { class: "grow" }), h("span", { class: "mut xs" }, L("התשובה נשלחת נעולה למחשב", "The answer goes sealed to the PC"))),
    list.map((e) => entry(v, e)),
  );
}
