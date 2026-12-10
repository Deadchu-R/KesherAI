/**
 * The Task Inbox's approval card and the three permission tiers of an agent's steps (WORK_LIST 0b): Always-allow,
 * Needs-approval (the default) and Blocked. One card is used by the task page, the phone (the same page over remote)
 * and the chat surface (`StepPermissionsSurface.tsx`). Every button is the Tasks page's own API call, never a model turn.
 * The policy's hard rules (payments, secrets, outside the worktree, git history, installs) are not tiers and cannot be
 * widened from here: a remembered tier only decides a step the policy itself was unsure about.
 */
import type { InboxApprovalAsk, StepRule, StepTier } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import "./step-tiers.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What a tier is called, with a mark so that it does not rest on colour alone. */
export function tierName(t: StepTier): string {
  return t === "always" ? L("✓ מאושר תמיד", "✓ Always allow") : t === "blocked" ? L("⛔ חסום", "⛔ Blocked") : L("✋ צריך אישור", "✋ Needs approval");
}

/**
 * One tier as a small chip.
 *
 * @param props - `tier`: which one.
 */
export function TierChip({ tier }: { tier: StepTier }) {
  return <span className={`tinbox-st step-tier ${tier}`} dir="auto">{tierName(tier)}</span>;
}

/** What a remembered kind reads as: `cmd:node a.mjs` -> "command node a.mjs", `edit:docs/` -> "edits in docs/". */
function keyWords(key: string): [string, string] {
  const [kind, ...rest] = key.split(":");
  const what = rest.join(":");
  return kind === "edit" ? [L("שינויים בתיקייה", "Edits in"), what] : [L("פקודה", "Command"), what];
}

/**
 * The approval card of an agent step the policy asked about: what it wants, why, what KesherAI says, and four
 * answers: allow once, deny, always allow this kind, block this kind (the last two only when the step has a kind).
 * Allow and Deny sit apart (12 px on the phone) and nothing is focused at first.
 *
 * @param props - `pending`: the ask; `ruleText`: the policy's reason in the owner's language; `left`: the time left
 *   as text; `busy`: an answer is being sent; `onAnswer`: sends one answer.
 */
export function StepApprovalCard({ pending, ruleText, left, busy, onAnswer }: { pending: InboxApprovalAsk; ruleText: string; left: string; busy: boolean; onAnswer: (d: "allow" | "deny" | "allow-always" | "deny-always") => void }) {
  const [kindHe, kindWhat] = pending.ruleKey ? keyWords(pending.ruleKey) : ["", ""];
  return (
    <section className="card stack tinbox-approve step-approval" aria-label={L("אישור צעד", "Step approval")}>
      <div className="row wrap"><b className="grow" dir="auto">🔔 {L("הסוכן רוצה להריץ צעד שלא ברשימה המותרת", "The agent wants a step that is not on the allowed list")}</b><TierChip tier="ask" /><span className="small muted" dir="auto">{left}</span></div>
      <pre className="tinbox-cmd step-cmd" dir="ltr">$ {pending.what}{"\n"}# {L("ענף", "branch")}: {pending.where}</pre>
      {pending.why && <p className="small" dir="auto"><b>{L("למה הוא מבקש:", "Why it asks:")}</b> “{pending.why}”</p>}
      <p className="small" dir="auto"><b>{L("מה KesherAI אומר:", "What KesherAI says:")}</b> {ruleText} → {L("נשאל אותך.", "so you are asked.")}</p>
      <div className="row wrap step-answers">
        <button type="button" className="primary" disabled={busy} onClick={() => onAnswer("allow")}>✓ {L("אשר פעם אחת", "Allow once")}</button>
        <button type="button" disabled={busy} onClick={() => onAnswer("deny")}>✕ {L("דחה", "Deny")}</button>
      </div>
      {pending.ruleKey && (
        <div className="stack step-always">
          <p className="small muted" dir="auto">{L("זוכר את סוג הצעד הזה:", "Remember this kind of step:")} <bdi>{kindHe}</bdi> <code dir="ltr" className="step-key">{kindWhat}</code></p>
          <div className="row wrap">
            <button type="button" disabled={busy} onClick={() => onAnswer("allow-always")}>{L("אשר תמיד את הסוג הזה", "Always allow this kind")}</button>
            <button type="button" className="danger" disabled={busy} onClick={() => onAnswer("deny-always")}>{L("חסום את הסוג הזה", "Block this kind")}</button>
          </div>
        </div>
      )}
      <p className="small muted" dir="auto">{L("בלי תשובה תוך 30 דקות: נדחה אוטומטית והמשימה ממשיכה בלי הצעד.", "No answer within 30 minutes: denied, and the task goes on without the step.")}</p>
    </section>
  );
}

/**
 * The remembered tiers, Always-allow first and Blocked second, each with Remove (the kind is asked again after it).
 * Needs-approval is the default for everything else, said in one line.
 *
 * @param props - `rules`: the remembered rules; `onRemove`: takes one back; `busy`: a change is being sent.
 */
export function StepRulesList({ rules, onRemove, busy }: { rules: readonly StepRule[]; onRemove: (key: string) => void; busy?: boolean }) {
  const groups: Array<[StepRule["tier"], StepRule[]]> = [["always", rules.filter((r) => r.tier === "always")], ["blocked", rules.filter((r) => r.tier === "blocked")]];
  return (
    <div className="stack step-rules">
      {groups.map(([tier, list]) => (
        <div key={tier} className="stack">
          <b className="small"><TierChip tier={tier} /> <span className="muted">({list.length})</span></b>
          {list.length ? (
            <ul className="plain-list">
              {list.map((r) => {
                const [kind, what] = keyWords(r.key);
                return (
                  <li key={r.key} className="row wrap step-rule-row">
                    <span className="grow step-rule-text"><span className="muted small" dir="auto">{kind} </span><code dir="ltr" className="step-key">{what}</code></span>
                    <button type="button" disabled={busy} onClick={() => onRemove(r.key)} aria-label={`${L("הסר", "Remove")}: ${what}`}>{L("הסר", "Remove")}</button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="muted small" dir="auto">{tier === "always" ? L("אין עדיין. \"אשר תמיד\" בכרטיס אישור מוסיף לכאן.", "None yet. \"Always allow\" on an approval card adds here.") : L("אין עדיין. \"חסום את הסוג הזה\" בכרטיס אישור מוסיף לכאן.", "None yet. \"Block this kind\" on an approval card adds here.")}</p>}
        </div>
      ))}
      <p className="muted small" dir="auto">{L("כל שאר הצעדים שהמדיניות לא בטוחה בהם נשארים \"צריך אישור\". כללי הבטיחות הקשיחים (תשלומים, סודות, מחוץ לתיקיית העבודה, היסטוריית git, התקנות) תמיד חוסמים, ואף כלל כאן לא משנה אותם.", "Every other step the policy is unsure about stays \"Needs approval\". The hard safety rules (payments, secrets, outside the worktree, git history, installs) always block, and no rule here changes them.")}</p>
    </div>
  );
}
