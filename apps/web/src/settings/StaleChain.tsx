/**
 * The backup chain of "move tasks that wait for Run too long" (Roee, 6.12): the ordered list of where such a task goes
 * (default GhostCLI → another available agent → Claude), with ▲▼ to reorder. Shared by Settings › Task inbox and the
 * `stale-move` chat surface; both save through `/api/task-inbox/settings` (`staleChain`), so the phone can change it too.
 */
import { staleStepName, type StaleStep } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A step's name in the user's language. */
export function stepLabel(step: StaleStep): string {
  if (step === "auto") return L("סוכן זמין אחר (הכי הרבה מכסה)", "Another available agent (most quota)");
  if (step === "claude") return L("Claude (ערוץ המנהל)", "Claude (lead channel)");
  return staleStepName(step);
}

/**
 * The chain as a numbered list with ▲▼ buttons (44 px tap targets for the phone).
 *
 * @param props - `chain`: the chain now (`staleChainOf`); `onChange`: saves a new order; `disabled`: while the move is off.
 */
export function StaleChainList({ chain, onChange, disabled }: { chain: readonly StaleStep[]; onChange: (next: StaleStep[]) => void; disabled?: boolean }) {
  const move = (i: number, by: -1 | 1) => {
    const next = [...chain];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onChange(next);
  };
  const title = L("לאן משימה כזו עוברת, לפי הסדר", "Where such a task goes, in order");
  return (
    <div className="stack">
      <span className="small muted">{title}</span>
      <ol className="small stack tinbox-fo-order stale-chain" aria-label={title}>
        {chain.map((x, i) => (
          <li key={x} className="row tinbox-fo-item">
            <span className="mono">{i + 1}.</span>
            <span className="grow" dir="auto" style={{ overflowWrap: "anywhere" }}>{stepLabel(x)}</span>
            <IconButton className="chip-text" style={{ minWidth: 44, minHeight: 44 }} disabled={disabled || i === 0} onClick={() => move(i, -1)} aria-label={L(`העבר למעלה: ${stepLabel(x)}`, `Move up: ${stepLabel(x)}`)}>▲</IconButton>
            <IconButton className="chip-text" style={{ minWidth: 44, minHeight: 44 }} disabled={disabled || i === chain.length - 1} onClick={() => move(i, 1)} aria-label={L(`העבר למטה: ${stepLabel(x)}`, `Move down: ${stepLabel(x)}`)}>▼</IconButton>
          </li>
        ))}
      </ol>
    </div>
  );
}
