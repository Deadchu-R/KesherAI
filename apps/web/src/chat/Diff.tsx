// The coloured unified diff, apart from ChatCards so a surface that draws one does not load every chat card.
import { Button } from "../ui/Button";
/**
 * Colours a unified diff.
 *
 * @param props - `diff` is the text; `onLine` (optional) fires with the line's index and text when a line is clicked.
 */
export function Diff({ diff, onLine, marks, onHunk, hunkLabel }: { diff: string; onLine?: (i: number, line: string) => void; marks?: Record<number, string[]>; onHunk?: (hunk: number) => void; hunkLabel?: string }) {
  let hunks = -1;
  return (
    <pre className={`code diff${onLine ? " clickable" : ""}`} dir="ltr">
      {diff.split("\n").map((l, i) => (
        <span key={i}>
          {/* Per-change undo (as Zed's and Cursor's ↶ on a hunk), on each "@@" line. */}
          {onHunk && l.startsWith("@@") && ((n) => <Button className="ghost small diff-hunk-undo" title={hunkLabel} aria-label={hunkLabel} onClick={() => onHunk(n)}>↶</Button>)(++hunks)}
          <span
            className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : ""}
            onClick={onLine ? () => onLine(i, l) : undefined}
          >
            {l}
            {"\n"}
          </span>
          {/* Review comments on this line ("Review code"). */}
          {marks?.[i]?.map((m, j) => (
            <span key={j} className="diff-mark" dir="auto">
              {m}
              {"\n"}
            </span>
          ))}
        </span>
      ))}
    </pre>
  );
}
