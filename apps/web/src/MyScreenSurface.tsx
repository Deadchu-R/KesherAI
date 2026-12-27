/**
 * The Home inside the chat (the `my_screen` tool): what waits for the user, shorter in the card and whole with today's
 * schedule in the panel. It answers through the same API calls as the Home; "Open my screen" goes there.
 */
import { HomeNeeds, useNeeds } from "./HomeNeeds";
import { RunningLine, useHomeLive, useRunning } from "./HomeRunning";
import { HomeToday, useToday } from "./HomeToday";
import { L, StatusPanel } from "./StatusSurfaceShell";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Card } from "./ui/Look";

const open = () => <a className="hm-open" href="#/">{L("פתח את המסך שלי", "Open my screen")}</a>;

/** The chat's card (board HomeCalmChat): the running line, the first three waits, and the way to the whole screen. */
export function MyScreenCard(_: SurfaceCardProps) {
  const { needs, withClaude, refresh } = useNeeds();
  const [live, reload] = useHomeLive();
  const running = useRunning(live, reload);
  return (
    <Card variant="card" className="stack status-card home-cols home-narrow" data-surface="my-screen">
      <section>
        <RunningLine items={running} />
        <HomeNeeds needs={needs} withClaude={withClaude} refresh={refresh} />
        {open()}
      </section>
    </Card>
  );
}

/** The panel: everything that waits, and today. */
export function MyScreenPanel({ full, onFull }: SurfacePanelProps) {
  const { needs, withClaude, refresh } = useNeeds();
  const schedule = useToday();
  return (
    <StatusPanel icon="🏠" title={L("המסך שלי", "My screen")} full={full} onFull={onFull} className="my-screen-panel">
      <div className="home-cols home-narrow">
        <section>
          <HomeNeeds needs={needs} withClaude={withClaude} refresh={refresh} />
          <HomeToday schedule={schedule} />
          {open()}
        </section>
      </div>
    </StatusPanel>
  );
}
