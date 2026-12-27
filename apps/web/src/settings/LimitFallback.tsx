/**
 * The "switch when a limit is hit" row (WORK_LIST 06), shared by Settings › Task inbox and the `limit-fallback` chat
 * surface: the switch (the same `failover.enabled` setting as "When a quota runs out"), the order tasks move in
 * (reorderable, 44 px targets) and the providers that wait for their reset. Each action is the surface's own settings
 * call, never a chat message, so the phone can use it too.
 */
import { cleanFailoverOrder, EXECUTOR_NAMES, FAILOVER_DEFAULTS, type FailoverTarget, type InboxState } from "@kesher/shared";
import { getLocale } from "../i18n";
import { L } from "../StatusSurfaceShell";
import { StatusRow, SwitchRow } from "../ui/Rows";
import { limitDetail, NONE_WAITING, OWN_ONLY, SWITCH_OFF } from "../limit-fallback-view";
import { IconButton } from "../ui/IconButton";

/** "HH:MM" in the user's own time (24 h). */
const clock = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/** The provider's name (the local model has a longer one in the order). */
const nameOf = (x: FailoverTarget) => EXECUTOR_NAMES[x];

/**
 * The providers waiting for a reset: one row each with the kind of limit and the time it is tried again.
 *
 * @param props - `limits`: `InboxState.limits` (absent: none).
 */
export function LimitWaiting({ limits }: { limits?: InboxState["limits"] }) {
  if (!limits?.length) return <p className="small muted" dir="auto">{L(NONE_WAITING.he, NONE_WAITING.en)}</p>;
  return (
    <div className="stack">
      {limits.map((r) => {
        const d = limitDetail(r, clock);
        return <StatusRow key={r.provider} icon="refresh" name={r.name} state={L("מחכה לאיפוס", "Waiting for reset")} tone="warn" detail={L(d.he, d.en)} />;
      })}
    </div>
  );
}

/**
 * The switch, the code order and the waiting providers.
 *
 * @param props - `s`: the inbox state; `put`: saves a settings change (`/api/task-inbox/settings`).
 */
export function LimitFallbackBody({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const f = { ...FAILOVER_DEFAULTS, ...s.settings.failover };
  const list = cleanFailoverOrder("code", f.code);
  const move = (i: number, by: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    put({ failover: { code: next } });
  };
  const title = L("לאן עוברת משימה, לפי הסדר", "Where a task goes, in order");
  return (
    <div className="stack limit-fallback">
      <SwitchRow checked={f.enabled} defaultChecked onChange={(v) => put({ failover: { enabled: v } })}
        label={L("לעבור לספק הבא כשמגיעים למגבלה", "Switch to the next provider when a limit is hit")} hint={f.enabled ? L(OWN_ONLY.he, OWN_ONLY.en) : L(SWITCH_OFF.he, SWITCH_OFF.en)} />
      <span className="small muted" dir="auto">{title}</span>
      <ol className="small stack tinbox-fo-order" aria-label={title}>
        {list.map((x, i) => (
          <li key={x} className="row tinbox-fo-item">
            <span className="mono">{i + 1}.</span>
            <span className="grow" dir="auto" style={{ overflowWrap: "anywhere" }}>{nameOf(x)}</span>
            <IconButton className="chip-text" style={{ minWidth: 44, minHeight: 44 }} disabled={!f.enabled || i === 0} onClick={() => move(i, -1)} aria-label={L(`העבר למעלה: ${nameOf(x)}`, `Move up: ${nameOf(x)}`)}>▲</IconButton>
            <IconButton className="chip-text" style={{ minWidth: 44, minHeight: 44 }} disabled={!f.enabled || i === list.length - 1} onClick={() => move(i, 1)} aria-label={L(`העבר למטה: ${nameOf(x)}`, `Move down: ${nameOf(x)}`)}>▼</IconButton>
          </li>
        ))}
      </ol>
      <LimitWaiting limits={s.limits} />
    </div>
  );
}
