import { COMPUTER_PROBLEM_TEXT, type ComputerSupport } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Why computer control cannot work here, one line per problem, with "Check again". Nothing while it can.
 *
 * @param support - `GET /api/computer/support` (null until it answered).
 * @param onCheck - Probes again.
 */
export function ComputerProblems({ support, onCheck }: { support: ComputerSupport | null; onCheck: () => void }) {
  if (!support || support.ok) return null;
  return (
    <div className="stack cc-unavailable" role="status">
      <b className="bad small">{L("שליטה במחשב לא זמינה כאן:", "Computer control is not available here:")}</b>
      <ul className="small">
        {support.problems.map((p) => (
          <li key={p}>{L(COMPUTER_PROBLEM_TEXT[p].he, COMPUTER_PROBLEM_TEXT[p].en)}</li>
        ))}
      </ul>
      <div>
        <Button type="button" onClick={onCheck}>{L("בדוק שוב", "Check again")}</Button>
      </div>
    </div>
  );
}
