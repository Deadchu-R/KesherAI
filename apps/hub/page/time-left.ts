/** The "Time left" card per PC: every category's range, a sum of the ticked ones, and a deadline planned on the phone. */
import { planForDeadline } from "../../../packages/shared/src/eta-plan.js";
import { unpackPlan, type HubTimeLeft } from "../../../packages/shared/src/hub-time.js";
import { categoryLabel, TASK_CATEGORY_NAMES, type TaskCategory } from "../../../packages/shared/src/task-category.js";
import { sumRows, WORK_SIZES, type WorkRow } from "../../../packages/shared/src/work-estimate.js";
import type { HubDevice } from "./device.js";
import { getLocale, h, L } from "./dom.js";

/** What is ticked and typed, kept across redraws. */
const state = new Map<string, { picked: Set<string>; deadline: string; open: boolean }>();

const minutes = (m: number): string => (m < 60 ? L(`~${m} דק׳`, `~${m} min`) : L(`~${Math.floor(m / 60)} שע׳`, `~${Math.floor(m / 60)} h`) + (m % 60 ? L(` ${m % 60} דק׳`, ` ${m % 60} min`) : ""));
const clock = (at: number): string => new Date(at).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const catName = (c: string): string => (Object.prototype.hasOwnProperty.call(TASK_CATEGORY_NAMES, c) ? categoryLabel(c as TaskCategory, getLocale() === "he") : c === "other" ? L("אחר", "other") : c);

function range(r: WorkRow): string {
  return r.estMinutes ? L(`סביר ${minutes(r.estMinutes)} · 90% תוך ${minutes(r.highMinutes)}`, `likely ${minutes(r.estMinutes)} · 90% within ${minutes(r.highMinutes)}`) : L("אין מה לתזמן", "nothing to time");
}

function details(r: WorkRow): HTMLElement[] {
  const n = WORK_SIZES.reduce((a, s) => a + (r.items[s] ?? 0), 0);
  return [
    r.tasks ? h("div", { class: "mut xs wrapl" }, L(`נמדד: ${r.tasks} משימות בלוח · ${minutes(r.taskMinutes)}`, `Measured: ${r.tasks} board tasks · ${minutes(r.taskMinutes)}`)) : null,
    n ? h("div", { class: "mut xs wrapl" }, L(`לפי גודל: ${n} פריטים בלי משימה · ${minutes(r.itemMinutes)}`, `By size: ${n} items with no task · ${minutes(r.itemMinutes)}`)) : null,
    r.waiting ? h("div", { class: "xs wrapl" }, L(`מחכים לך: ${r.waiting} פריטים (לא בזמן)`, `Waiting for you: ${r.waiting} items (not in the time)`)) : null,
  ].filter((x): x is HTMLDivElement => !!x);
}

function card(id: string, name: string, snap: HubTimeLeft & { at: number }, render: () => void): HTMLElement {
  const s = state.get(id) ?? { picked: new Set<string>(), deadline: "", open: false };
  state.set(id, s);
  const roll = snap.rollup;
  const set = roll.categories.filter((c) => s.picked.has(c.category));
  const label = set.length ? set.map((c) => catName(c.category)).join(" + ") : L("כל הקטגוריות", "all categories");
  const plan = snap.plan && s.deadline.trim() ? planForDeadline(unpackPlan(snap.plan), s.deadline, set.map((c) => c.category), Date.now()) : undefined;
  const say = (t: { he: string; en: string }) => L(t.he, t.en);
  const sum = set.length ? sumRows(set, Date.now()) : roll.total;
  return h(
    "section",
    { class: "card time-left" },
    h("button", { type: "button", class: "btn wrapl", "aria-expanded": String(s.open), onclick: () => ((s.open = !s.open), render()) }, `${s.open ? "▾" : "▸"} ${L("זמן שנותר (הערכה)", "Time left (estimate)")} · ${name} · ${range(roll.total)}`),
    !s.open
      ? null
      : h(
          "div",
          { class: "lines" },
          h("div", { class: "mut xs" }, L(`נשלח מהמחשב ${clock(snap.at)}`, `Sent by the PC ${clock(snap.at)}`)),
          h("div", { class: "wrapl", role: "status" }, h("b", { dir: "auto" }, set.length ? L(`נבחרו ${set.length}: ${label}`, `${set.length} selected: ${label}`) : L("סך הכול", "Total")), h("div", null, range(sum)), ...details(sum)),
          snap.plan
            ? h("label", { class: "sm wrapl" }, L("מועד יעד", "Deadline"), " · ", h("bdi", null, label), h("input", { class: "inp", type: "text", dir: "auto", maxlength: "100", "aria-label": `${L("מועד יעד", "Deadline")} ${name}`, placeholder: L("עד מחר בבוקר", "by tomorrow 9:00"), value: s.deadline, oninput: (e) => ((s.deadline = (e.target as HTMLInputElement).value), render()) }))
            : h("div", { class: "mut xs wrapl" }, L("יש יותר מדי פריטים לשליחה לטלפון: מועד יעד אפשר לבדוק במחשב.", "Too many items to send to the phone: check a deadline on the computer.")),
          snap.plan && s.deadline.trim()
            ? h(
                "div",
                { class: "sm wrapl", role: "status" },
                ...(plan
                  ? [h("b", null, L("עד ", "By "), h("bdi", null, clock(plan.deadline))), ...plan.summary.map((t) => h("div", { dir: "auto" }, say(t))), h("div", { class: "mut xs" }, L("הנחות:", "Assumptions:")), ...plan.assumptions.map((t) => h("div", { class: "mut xs", dir: "auto" }, say(t)))]
                  : [h("div", null, L("לא זוהה מועד. למשל: עד מחר בבוקר, תוך 3 שעות, 24.12 בשעה 10:00.", "No deadline recognised. For example: by tomorrow 9:00, in 3 hours, 24.12 at 10:00."))]),
              )
            : null,
          ...roll.categories.map((c) =>
            h(
              "div",
              { class: "wrapl" },
              h("label", { class: "tl-pick" }, h("input", { type: "checkbox", checked: s.picked.has(c.category), onchange: () => (s.picked.has(c.category) ? s.picked.delete(c.category) : s.picked.add(c.category), render()) }), h("span", null, h("b", null, h("bdi", null, catName(c.category))), " · ", range(c))),
              ...details(c),
            ),
          ),
        ),
  );
}

/** One card per PC that sent its time left. */
export function timeLeftCards(device: HubDevice, render: () => void): HTMLElement[] {
  return [...device.timeLeft].map(([id, snap]) => card(id, device.presence.find((d) => d.id === id)?.name ?? L("מחשב", "PC"), snap, render));
}
