/**
 * The blocks that belong to a tool (PersonalHome). The Home knows only {@link TOOL_BLOCKS}: a tool adds a block with one
 * entry, and a block with nothing to say draws nothing. Each reads its own API; nothing needs a model.
 */
import { useEffect, useState, type ComponentType } from "react";
import type { AutonomyView } from "@kesher/shared";
import { api } from "./api";
import { L } from "./pages/InboxBell";
import { autonomyCounts } from "./status-surfaces-view";
import type { StudyPlanItem } from "./home-today";
import { Card, SectionHeading } from "./ui/Look";

/** One tool's block: its id in the saved layout, its name, why it shows, and the part that must be on. */
export interface HomeToolBlock {
  id: string;
  title: [string, string];
  /** The answer to "why am I seeing this?". */
  why: [string, string];
  part?: string;
  Block: ComponentType<{ small?: boolean }>;
}

/** One read on show; undefined until it answers, and for a computer that does not have it. */
function useOnce<T>(path: string): T | undefined {
  const [v, setV] = useState<T>();
  useEffect(() => void api<T>(path).then(setV, () => undefined), [path]);
  return v;
}

/** The study plans that still have open steps: how far each one is, and its next step. */
function StudyBlock({ small }: { small?: boolean }) {
  const plans = (useOnce<{ plans?: StudyPlanItem[] }>("/api/study/plans")?.plans ?? []).filter((p) => p.steps.some((s) => !s.done));
  if (!plans.length) return null;
  return (
    <>
      <SectionHeading>{L("לימודים", "Study")}</SectionHeading>
      <Card>
        {plans.slice(0, small ? 1 : 4).map((p) => {
          const done = p.steps.filter((s) => s.done).length;
          return (
            <a key={p.id} className="hm-row hm-event" href="#/study">
              <span className="hm-grow" dir="auto">{p.title} · {p.steps.find((s) => !s.done)!.title}</span>
              <span className="pill" dir="ltr">{done}/{p.steps.length}</span>
            </a>
          );
        })}
      </Card>
    </>
  );
}

/** The agents' pull requests (Tasks › Code): how many are open, in CI, and waiting for the user. */
function DevelopmentBlock({ small }: { small?: boolean }) {
  const prs = useOnce<AutonomyView>("/api/autonomy")?.prs;
  if (!prs) return null;
  const n = autonomyCounts(prs);
  if (!n.open && !n.ci && !n.waiting) return null;
  return (
    <>
      <SectionHeading>{L("פיתוח", "Development")}</SectionHeading>
      <Card>
        <a className="hm-row hm-event" href="#/tasks">
          <span className="hm-grow">{L("בקשות מיזוג של הסוכנים", "The agents' pull requests")}</span>
          {!small && <span className="pill">{L(`${n.open} פתוחות`, `${n.open} open`)}</span>}
          {n.ci > 0 && <span className="pill">{L(`${n.ci} ב־CI`, `${n.ci} in CI`)}</span>}
          {n.waiting > 0 && <span className="pill">{L(`${n.waiting} מחכות לך`, `${n.waiting} need you`)}</span>}
        </a>
      </Card>
    </>
  );
}

/** Every tool block KesherAI has. */
export const TOOL_BLOCKS: readonly HomeToolBlock[] = [
  { id: "study", title: ["לימודים", "Study"], why: ["כי הוספת אותו: הצעד הבא בתוכניות הלימוד.", "Because you added it: the next step of your study plans."], part: "study", Block: StudyBlock },
  { id: "development", title: ["פיתוח", "Development"], why: ["כי הוספת אותו: בקשות המיזוג של הסוכנים.", "Because you added it: the agents' pull requests."], Block: DevelopmentBlock },
];
