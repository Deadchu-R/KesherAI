/**
 * Settings → Computer and graphics card: "New engine (Rust)". The one main toggle between the old and the new engine
 * (`kesherd.enabled`, off by default), the parts of the move with what is available, a switch for each part that
 * has its own (changed on the computer only), and Restart. Data: GET/PUT /api/kesherd and /api/rust-groups. Works from the phone (remote): one column, every line wraps at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { kesherdLineText, type KesherdView, type RustGroupsView, type RustGroupView } from "./kesherd-line";
import { reconnect } from "./Reconnect";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const loadGroups = () => api<RustGroupsView>("/api/rust-groups");

const groupName = (g: RustGroupView) => (getLocale() === "he" ? he$(g.he) : g.en);

/** What the card says when the last settings save did not go where the switch says. */
function settingsFileText(problem: "app" | "blocked"): string {
  if (problem === "app") return L("בשמירה האחרונה של ההגדרות המנוע החדש לא ענה, ולכן המנוע הישן שמר אותן.", "The new engine did not answer at the last settings save, so the old one saved them.");
  return L("ההגדרות לא נשמרו: תהליך אחר של KesherAI מחזיק את קובץ ההגדרות ולא משחרר אותו. כדאי להפעיל את המחשב מחדש.", "The settings were not saved: another KesherAI process holds the settings file and does not let go. Restart the computer.");
}

/** What a part of the list says about itself. */
function groupText(g: RustGroupView): string {
  if (g.on) return g.ready ? L("במנוע החדש", "On the new engine") : L("במנוע החדש (הוגדר ב-config.json)", "On the new engine (set in config.json)");
  return g.ready ? L("במנוע הישן", "On the old engine") : L("עוד לא זמין", "Not available yet");
}

/** What a part's switch says under it: why it cannot be changed here, or what changing it does. */
function switchHint(id: string, local: boolean, enabled: boolean): string {
  if (!local) return L("משנים את זה רק במחשב עצמו.", "Change this on the computer itself.");
  if (!enabled) return L("קודם מדליקים את המנוע החדש.", "Turn on the new engine first.");
  if (id === "settings") return L("חל אחרי הפעלה מחדש. המנוע החדש כותב את קובץ ההגדרות; המפתחות נשארים אצל האפליקציה כמו קודם. אם הוא לא עונה, הישן שומר.", "Applies after a restart. The new engine writes the settings file; keys stay with the app as before. If it does not answer, the old one saves.");
  if (id === "tasks") return L("חל אחרי הפעלה מחדש. המשימות נשארות באותו קובץ. כשחוזרים למנוע הישן, ריצה שכבר התחילה מסתיימת קודם.", "Applies after a restart. Tasks stay in the same file. When you go back to the old engine, a run already started finishes first.");
  if (id === "agents") return L("חל אחרי הפעלה מחדש, ורק כשתיבת המשימות במנוע החדש. לולאות הרקע עוברות; צ'אט המוביל והריצות של סוכנים מחוץ ל-KesherAI נשארים אצל האפליקציה.", "Applies after a restart, and only while the task runner is on the new engine. The background loops move; the lead chat and the runs of agents outside KesherAI stay with the app.");
  if (id === "data") return L("חל אחרי הפעלה מחדש. הקבצים נשארים במקומם. מסמכים, לימודים, יומן, ידע, נסיעות ותמונות נשארים במנוע הישן.", "Applies after a restart. The files stay where they are. Documents, study, journal, knowledge, travel and pictures stay on the old engine.");
  return L("חל אחרי הפעלה מחדש. הצ'אטים נשארים באותם קבצים, ואם המנוע החדש לא עונה הם נשארים בישן.", "Applies after a restart. Chats stay in the same files, and if the new engine does not answer the old one keeps them.");
}

/** The "New engine (Rust)" card. */
export function RustSwitchCard() {
  const [v, setV] = useState<KesherdView | null>(null);
  const [err, setErr] = useState("");
  const [parts, setParts] = useState<RustGroupsView>();
  /** A toggle was changed here: the card offers a restart. */
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    let alive = true;
    void api<KesherdView>("/api/kesherd").then((x) => alive && setV(x), () => undefined);
    void loadGroups().then((x) => alive && setParts(x), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (!v) return null;
  const fail = (x: unknown) => setErr(x instanceof Error ? x.message : String(x));
  const toggle = (enabled: boolean) => {
    setErr("");
    api<KesherdView>("/api/kesherd", { method: "PUT", body: { enabled } }).then((x) => {
      setV(x);
      setChanged(true);
      void loadGroups().then(setParts, fail);
    }, fail);
  };
  const toggleGroup = (id: string, on: boolean) => {
    setErr("");
    api<RustGroupsView>(`/api/rust-groups/${id}`, { method: "PUT", body: { owner: on ? "kesherd" : "app" } }).then((x) => {
      setParts(x);
      setChanged(true);
    }, (x: unknown) => {
      fail(x);
      // A save that failed also has its line on the card.
      void loadGroups().then(setParts, () => undefined);
    });
  };
  const title = L("מנוע חדש (Rust)", "New engine (Rust)");
  return (
    <Card as="section" variant="card" className="stack" data-testid="rust-switch" aria-label={title}>
      <h3>{title}</h3>
      <div data-testid="kesherd-enabled"><Switch checked={v.enabled} onChange={toggle} label={<><span dir="auto">{L("להשתמש במנוע החדש כשהוא מותקן", "Use the new engine when it is installed")}</span>
        {v.enabled && <span className="pill small" dir="ltr">{kesherdLineText(v, L)}</span>}</>} /></div>
      <p className="small muted" dir="auto">{L("כבוי: הכול רץ במנוע הישן. דלוק: עבודות עזר (חיפוש, Git, שמירת קבצים ועוד) עוברות למנוע החדש, ומה שהוא לא עושה נשאר בישן. שני המצבים משתמשים באותם קבצים.", "Off: everything runs on the old engine. On: helper work (search, Git, saving files and more) moves to the new engine, and what it does not do stays with the old one. Both use the same files.")}</p>
      {changed && (
        <div className="row" data-testid="rust-restart">
          <span className="small" dir="auto">{L("חלק מהדברים עוברים רק אחרי הפעלה מחדש של KesherAI במחשב.", "Some things move only after KesherAI restarts on the computer.")}</span>
          <Button type="button" className="pill small" onClick={() => void reconnect({ restart: true })}>{L("הפעלה מחדש", "Restart")}</Button>
        </div>
      )}
      {v.background && (
        <div className="row" data-testid="kesherd-background">
          <span className="small" dir="auto">{L("משימות רקע ממשיכות גם אחרי סגירת KesherAI.", "Background tasks go on after KesherAI closes.")}</span>
          <Button type="button" className="pill small" onClick={() => api("/api/kesherd/stop-background", { method: "POST" }).then(() => setV({ ...v, background: false }), fail)}>{L("עצירת משימות הרקע", "Stop background tasks")}</Button>
        </div>
      )}
      {parts && parts.groups.length > 0 && (
        <>
          <h4 dir="auto">{L("החלקים", "Parts")}</h4>
          <ul className="stack" data-testid="rust-groups">
            {parts.groups.map((g) => g.switchable ? (
              <li key={g.id} className="small" data-testid={`rust-group-${g.id}`}>
                <Switch checked={g.on} disabled={!parts.local || !v.enabled} onChange={(on) => toggleGroup(g.id, on)} label={groupName(g)} hint={switchHint(g.id, parts.local, v.enabled)} />
              </li>
            ) : (
              <li key={g.id} className={g.ready || g.on ? "small" : "small muted"} dir="auto">{groupName(g)}: {groupText(g)}</li>
            ))}
          </ul>
        </>
      )}
      {parts?.settingsFile && <p className="small warn" dir="auto" data-testid="rust-settings-file">{settingsFileText(parts.settingsFile)}</p>}
      {err && <p className="small warn" dir="auto" role="alert">{err}</p>}
    </Card>
  );
}
