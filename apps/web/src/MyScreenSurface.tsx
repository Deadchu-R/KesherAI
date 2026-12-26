/**
 * The Home inside the chat (the `my_screen` tool): what waits for the user, shorter in the card and whole with today's
 * schedule in the panel. It answers through the same API calls as the Home; "Open my screen" goes there.
 */
import { HomeNeeds, NeedCard, useNeeds } from "./HomeNeeds";
import { HomeToday, useToday } from "./HomeToday";
import { L, StatusPanel } from "./StatusSurfaceShell";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

const open = () => <a className="hm-open" href="#/">{L("פתח את המסך שלי", "Open my screen")}</a>;

/** The chat's card: how much waits, the first three, and the way to the whole screen. */
export function MyScreenCard(_: SurfaceCardProps) {
  const { needs, refresh } = useNeeds();
  return (
    <div className="card stack status-card home-cols home-narrow" data-surface="my-screen">
      <section>
        <strong>{L("מה מחכה", "What waits")}{needs.length ? ` · ${needs.length}` : ""}</strong>
        {!needs.length && <p className="hm-muted">{L("אין כרגע מה לאשר או לענות.", "Nothing to approve or answer right now.")}</p>}
        {needs.slice(0, 3).map((n) => <NeedCard key={n.key} need={n} refresh={refresh} />)}
        {open()}
      </section>
    </div>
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
