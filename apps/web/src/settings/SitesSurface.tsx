/**
 * Settings › Browser and computer › Sites inside the chat (the `sites_status` tool): the allowed sites with Remove and
 * Add (`AllowedSitesRows`, shared with the Settings page) and the blocked ones, live from `/api/browser/sites`. Every
 * change is the card's own call to that route (no model turn), so it works on the phone and in remote; adding is on
 * the computer only, as the server rules.
 */
import { getLocale } from "../i18n";
import { L, StatusCard, StatusPanel, StateNote, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { api } from "../api";
import { AllowedSitesRows, BlockedSitesRow } from "./SitesRows";
import { SITES_PATH, sitesStateWord, type SitesInfo } from "./sites-view";

const read = () => api<SitesInfo>(SITES_PATH);

/** Both lists; a change shows the list the server sends back, then reads again. */
function Lists({ data, reload }: { data: SitesInfo; reload: () => void }) {
  return (
    <div className="stack" style={{ minWidth: 0 }}>
      <AllowedSitesRows info={data} apply={reload} />
      <BlockedSitesRow blocked={data.blocked} />
      <p className="muted small" dir="auto">{L(
        "אתרים רגישים (בנקים, תשלומים, דואר, ממשלה) תמיד שואלים. סיסמאות והורדות — אף פעם. רשימת החסומים משתנה בהגדרות › בטיחות בדפדפן ובמחשב.",
        "Sensitive sites (banks, payments, mail, government) always ask. Passwords and downloads: never. The blocked list is changed in Settings › Browser and computer safety.",
      )}</p>
    </div>
  );
}

/**
 * The chat's card: both lists, changed without leaving the chat.
 *
 * @param props - `item`: the item the tool made.
 */
export function SitesCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🌐" title={L("אתרים מותרים וחסומים", "Allowed and blocked sites")} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: sitesStateWord(data, getLocale() === "he"), tone: "good" as const } : {})}>
      {data && <Lists data={data} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel: the same lists.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function SitesPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🌐" title={L("אתרים מותרים וחסומים", "Allowed and blocked sites")} full={full} onFull={onFull} className="sites-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <Lists data={data} reload={reload} />}
    </StatusPanel>
  );
}
