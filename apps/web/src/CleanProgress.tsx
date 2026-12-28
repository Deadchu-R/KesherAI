import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { cleanAmounts, cleanPercent, cleanPlaceLine, cleanTitle, shownRuns, type CleanKind, type CleanRunView } from "./clean-progress-view";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const WRAP = { overflowWrap: "anywhere", minWidth: 0 } as const;
/** Ended runs the person closed (kept while the app is open). */
const closed = new Set<string>();

/**
 * The progress of the cleaning runs of the given kinds, the same on every page that cleans. It reads the computer's
 * state, so it comes back after leaving the page: twice a second while one runs, else every 10 s.
 *
 * @param props - `kinds`: which cleanings this page shows; `busy`: this page just asked for one.
 */
export function CleanProgress({ kinds, busy }: { kinds: readonly CleanKind[]; busy?: boolean }) {
  const [data, setData] = useState<{ now: number; runs: CleanRunView[] }>();
  const [, redraw] = useState(0);
  const key = kinds.join();
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let running = busy === true;
      if (!document.hidden) {
        try {
          const r = await api<{ now: number; runs: CleanRunView[] }>("/api/pc-health/clean-progress");
          if (stopped) return;
          setData(r);
          running ||= r.runs.some((x) => x.endedAt === undefined && key.split(",").includes(x.kind));
        } catch {
          // An older or unreachable computer: the page works as before, without the bar.
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), running ? 500 : 10_000);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [busy, key]);
  const he = getLocale() === "he";
  const id = (r: CleanRunView) => `${r.id}@${r.startedAt}`;
  return (
    <>
      {shownRuns(data?.runs ?? [], kinds, data?.now ?? 0).filter((r) => !closed.has(id(r))).map((r) => {
        const running = r.endedAt === undefined;
        const pct = running ? cleanPercent(r) : undefined;
        return (
          <div key={id(r)} className="stack small clean-progress" role="group" aria-label={cleanTitle(r, he)} style={{ minWidth: 0 }}>
            <div className="row wrap">
              <strong className="grow" dir="auto">{cleanTitle(r, he)}{running ? "" : L(": הסתיים", ": finished")}</strong>
              {pct !== undefined && <bdi dir="ltr">{pct}%</bdi>}
              {!running && <Button type="button" size="small" onClick={() => { closed.add(id(r)); redraw((n) => n + 1); }}>{L("סגור", "Close")}</Button>}
            </div>
            {pct !== undefined && <progress className="home-bar" max={100} value={pct} aria-label={cleanTitle(r, he)} />}
            <span role="status" dir="auto">{cleanAmounts(r, he)}</span>
            {running && r.now && <span className="muted" style={WRAP} dir="auto">{L("עכשיו ב:", "Now in:")} <bdi dir="ltr">{r.now}</bdi></span>}
            {r.error && <span className="error" style={WRAP} dir="auto">{r.error}</span>}
            {!running && r.places.length > 0 && (
              <ul className="muted">
                {r.places.map((p) => (
                  <li key={p.id} style={WRAP} dir="auto">
                    <bdi>{he ? p.he : p.en}</bdi> · {cleanPlaceLine(p, r.kind, he)}
                    {p.error && <> · <bdi dir="ltr">{p.error}</bdi></>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </>
  );
}
