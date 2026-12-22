import { useEffect, useState } from "react";
import { api, ApiError, isRemote } from "../api";
import { LineIcon } from "../ui/Glyph";
import { desktop } from "../library";
import { reconnect } from "../Reconnect";
import { getLocale, t } from "../i18n";
import { startPolling } from "../poll";
import { CardHead, StatusRow, WarnBox } from "../ui/Rows";
import { PartsUpdateBox } from "../PartsUpdateBox";
import { ScheduleSetting } from "../settings/ScheduleSetting";
import { USE_TITLE } from "../schedule-view";
import { UpdateWaitChoice, UpdateWaitList } from "../UpdateWaitList";
import type { UpdateWaits } from "@kesher/shared";
// The phone app's own updates are in PhoneUpdates.tsx: import them from there (never from this lazy page).
import { PhoneAppUpdates } from "./PhoneUpdates";

interface UpdateCheck { version: string; commit?: string; install: string; newCommits: Array<{ hash: string; subject: string }>; latestVersion?: string; localChanges: string[]; building?: string; lastAttempts?: Array<{ at: string; from: string; to: string; exitCode: number | null; ok: boolean; reason: string }> }
interface UpdateProgress { running: boolean; step?: string; log: string[]; error?: string; restartRequired?: boolean; fromSource?: boolean; finishedAt?: string; installFailed?: boolean }

/** Updates, from the side menu: this version, what is new, and installing it. */
export function UpdatesPage() {
  return (
    <div className="page">
      <h1>{t("updatesNav")}</h1>
      <Updates />
      <section className="card stack">
        <h2>{USE_TITLE.updates[getLocale() === "he" ? 0 : 1]}</h2>
        <ScheduleSetting use="updates" />
      </section>
      <PartsUpdateBox />
      <Components />
      <WhatsNew />
      <UpdateChannel />
      <UpdateFeed />
      <PhoneAppUpdates />
    </div>
  );
}

function Updates() {
  const [version, setVersion] = useState<{ version: string; commit?: string; install: string } | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void api<{ version: string; commit?: string; install: string }>("/api/version").then(setVersion);
    void api<UpdateProgress>("/api/updates/progress").then((p) => (p.running || p.installFailed) && setProgress(p));
  }, []);
  useEffect(() => {
    // After "Done" an installed copy keeps looking: if the installer ends and the app does not restart, the PC says so (installFailed).
    if (!progress?.running && !(progress?.step === "Done" && !progress.error && !progress.installFailed)) return;
    // The server may restart during the update; keep polling through the gap.
    const timer = startPolling(() => api<UpdateProgress>("/api/updates/progress").then(setProgress).catch(() => undefined), 1000, { whenHidden: "pause", skipFirst: true });
    return timer;
  }, [progress?.running, progress?.step, progress?.error, progress?.installFailed]);

  // When the update is done, open the new version by itself.
  const finished = !!progress && !progress.running && progress.step === "Done" && !progress.error;
  useEffect(() => {
    if (!finished || !progress) return;
    if (progress.restartRequired && desktop()?.restart) {
      void desktop()!.restart!();
      return;
    }
    if (progress.restartRequired) return void reconnect({ restart: true }); // the computer's app restarts itself
    // From source the server restarts itself; reload once it answers with the new commit.
    const before = version?.commit;
    const timer = setInterval(() => {
      void api<{ commit?: string }>("/api/version")
        .then((v) => {
          if (v.commit && v.commit !== before) location.reload();
        })
        .catch(() => undefined);
    }, 1500);
    const fallback = setTimeout(() => location.reload(), 20_000);
    return () => {
      clearInterval(timer);
      clearTimeout(fallback);
    };
  }, [finished]);

  const doCheck = async () => {
    setError("");
    setChecking(true);
    try {
      setCheck(await api<UpdateCheck>("/api/updates"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  // "Update all my computers" (My devices, same Google account): the others start at once, this one as usual.
  const [others, setOthers] = useState<number>(0);
  const [allResult, setAllResult] = useState<Array<{ name: string; started: boolean; message: string }> | null>(null);
  const [allBusy, setAllBusy] = useState(false);
  useEffect(() => {
    void api<{ devices: Array<{ me: boolean }> }>("/api/devices").then((d) => setOthers(d.devices.filter((x) => !x.me).length), () => undefined);
  }, []);
  const updateAll = async () => {
    setAllBusy(true);
    setError("");
    try {
      const r = await api<{ computers: Array<{ name: string; started: boolean; message: string }> }>("/api/devices/update-all", { method: "POST" });
      setAllResult(r.computers);
      const c = check ?? (await api<UpdateCheck>("/api/updates").catch(() => null));
      if (c?.newCommits.length) await apply();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAllBusy(false);
    }
  };
  // Builds running now: they keep going through the update, and the chat joins them again afterwards.
  const [jobs, setJobs] = useState<Array<{ id: string; key: string; startedAt: string }>>([]);
  useEffect(() => {
    void api<{ running: Array<{ id: string; key: string; startedAt: string }> }>("/api/jobs").then((r) => setJobs(r.running), () => undefined);
  }, []);
  // "Update now" found work running: the live list with "Wait" / "Stop everything and update now" (UpdateWaitList.tsx).
  const [asking, setAsking] = useState<UpdateWaits | null | false>(false);
  const apply = async (force = false) => {
    setError("");
    setAsking(false);
    try {
      setProgress(await api<UpdateProgress>("/api/updates/apply", { method: "POST", body: { force } }));
      // From the phone (or a browser): the computer's app installs and restarts; wait for it and reconnect.
      if (!desktop()?.restart) void reconnect({ update: true });
    } catch (e) {
      // Chats are working: the update would stop them in the middle (they can continue afterwards).
      if (e instanceof ApiError && (e.code === "chats-working" || e.code === "agent-working") && !force) {
        setAsking((e.body?.waits as UpdateWaits | undefined) ?? null);
        return;
      }
      // The installer's lock (in this process or another one, install-lock.ts): say it in the page's language.
      const msg = (e as Error).message;
      setError(/being installed/.test(msg) ? (getLocale() === "he" ? "עדכון כבר מותקן עכשיו; KesherAI יופעל מחדש כשיסתיים. אם ההתקנה נכשלה, אפשר לנסות שוב בעוד כמה דקות." : "An update is being installed now; KesherAI restarts when it ends. If the install failed, you can try again in a few minutes.") : msg);
    }
  };

  // Is the computer free for the restart, and is the install waiting for that.
  const [ready, setReady] = useState<ReadyState | null>(null);
  /** Returns the read, so the poll below waits for it (an overlapping poll piled up on a slow server). */
  const loadReady = () => api<NonNullable<typeof ready>>("/api/updates/ready").then(setReady, () => undefined);
  useEffect(() => void loadReady(), []);
  useEffect(() => {
    if (!ready?.whenFree) return;
    const timer = startPolling(loadReady, 10_000, { whenHidden: "pause", skipFirst: true });
    return timer;
  }, [ready?.whenFree]);
  const setWhenFree = async (on: boolean) => {
    setError("");
    try {
      await api("/api/updates/when-free", { method: "POST", body: { on } });
      loadReady();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const he = getLocale() === "he";
  const showReady = !!ready && !progress?.running && (ready.whenFree || (check?.newCommits.length ?? 0) > 0);

  return (
    <section className="card stack has-head">
      <CardHead icon="refresh" title={t("version")} state={version ? <bdi className="mono">v{version.version}</bdi> : undefined} />
      {showReady && ready && (
        <div className="update-ready stack">
          <div className="ready-checks">
            <span className={ready.chats ? "busy" : "free"}>{ready.chats ? (he ? `${ready.chats} צ׳אטים עובדים` : `${ready.chats} chats working`) : he ? "אין צ׳אט שעובד" : "No chat working"}</span>
            <span className={ready.selfWork ? "busy" : "free"}>{ready.selfWork ? (he ? "עבודה עצמית רצה" : "Self-work running") : he ? "עבודה עצמית לא רצה" : "Self-work not running"}</span>
            <span className={ready.downloads ? "busy" : "free"}>{ready.downloads ? (he ? `${ready.downloads} הורדות` : `${ready.downloads} downloads`) : he ? "אין הורדה" : "No download"}</span>
            {!!ready.study && <span className="busy">{he ? "לימודים: המודל כותב סיכום או בוחן" : "Study: the model is writing a summary or quiz"}</span>}
            {ready.agentTask && <span className="busy" dir="auto">{he ? `משימת סוכן: ${ready.agentTask}` : `Agent task: ${ready.agentTask}`}</span>}
            {!!ready.engineBusy && <span className="busy">{he ? "עורך מנוע מקמפל" : "An engine editor is compiling"}</span>}
          </div>
          {!!ready.waits?.items.length && <UpdateWaitList waits={ready.waits} onStarted={loadReady} />}
          {ready.wait?.outsideHours ? (
            <WarnBox icon="moon">{he ? "מחוץ לשעות העדכון: העדכון לא יותקן לבד עכשיו. \"עדכן עכשיו\" מתקין מיד." : "Outside the update hours: nothing installs by itself now. \"Update now\" installs at once."}</WarnBox>
          ) : ready.wait?.gaveUpUntil && ready.wait.lastError ? (
            <WarnBox>
              {he ? `ההתקנה האוטומטית נכשלה, ניסיון נוסף ב-${clock(ready.wait.gaveUpUntil)}. הסיבה: ` : `The automatic install failed; it tries again at ${clock(ready.wait.gaveUpUntil)}. The reason: `}
              <bdi>{ready.wait.lastError}</bdi>
            </WarnBox>
          ) : ready.wait?.gaveUpUntil ? (
            <WarnBox>{he ? `לא נמצא רגע פנוי במשך 6 שעות: העדכון האוטומטי ינסה שוב מחר (${clock(ready.wait.gaveUpUntil)}). "עדכן עכשיו" מתקין מיד.` : `No free moment for 6 hours: the automatic update tries again tomorrow (${clock(ready.wait.gaveUpUntil)}). "Update now" installs at once.`}</WarnBox>
          ) : ready.wait?.waitingSince ? (
            // The "waiting for" row (board UpdateWaitsFor): what the update waits for, the word for the state, since when.
            <StatusRow icon="refresh" name={he ? "ממתין לרגע פנוי" : "Waiting for a free moment"} state={he ? "ממתין" : "Waiting"} tone="warn"
              detail={he ? `מאז ${clock(ready.wait.waitingSince)}` : `Since ${clock(ready.wait.waitingSince)}`} />
          ) : null}
          {ready.whenFree ? (
            <div className="row">
              <span className="grow small">{he ? "העדכון יותקן לבד כשכל אלה יתפנו." : "The update installs by itself once all of these are free."}</span>
              <button type="button" onClick={() => void setWhenFree(false)}>{he ? "בטל המתנה" : "Stop waiting"}</button>
            </div>
          ) : (
            <button type="button" className="primary update-when-free" onClick={() => void setWhenFree(true)}>{he ? "התקן כשהמחשב פנוי" : "Install when the computer is free"}</button>
          )}
        </div>
      )}
      <p className="row muted small">
        <span className="grow">{t("restartHint")}</span>
        <button type="button" onClick={() => void reconnect({ restart: true })}>{t("restartComputerApp")}</button>
      </p>
      <p className="mono">{version ? `KesherAI v${version.version}${version.commit ? ` (${version.commit})` : ""}` : "…"}</p>
      {jobs.length > 0 && (
        <p className="small update-builds" dir="auto">
          <LineIcon name="wrench" size={16} /> {getLocale() === "he"
            ? `${jobs.length === 1 ? "בנייה אחת רצה" : `${jobs.length} בניות רצות`} עכשיו (${jobs.map((j) => j.key.split(":")[0]).join(", ")}). הן ממשיכות לרוץ בזמן העדכון; אחריו כתוב "המשך" בצ'אט והוא יתחבר אליהן שוב.`
            : `${jobs.length === 1 ? "A build is" : `${jobs.length} builds are`} running now (${jobs.map((j) => j.key.split(":")[0]).join(", ")}). They keep going during the update; afterwards say "continue" in the chat and it picks them up again.`}
        </p>
      )}
      <div className="row">
        <button type="button" onClick={() => void doCheck()} disabled={checking || !!progress?.running}>{checking ? "…" : t("checkUpdates")}</button>
        {check && check.newCommits.length > 0 && !progress?.running && (
          <button type="button" className="primary" onClick={() => void apply()}>{t("installUpdate")}</button>
        )}
      </div>
      {asking !== false && (
        <UpdateWaitChoice
          first={asking}
          onWait={() => {
            setAsking(false);
            void setWhenFree(true);
          }}
          onForce={() => void apply(true)}
          onClose={() => setAsking(false)}
        />
      )}
      {others > 0 && (
        <div className="stack">
          <div className="row">
            <button type="button" className="primary" disabled={allBusy || !!progress?.running} onClick={() => void updateAll()}>{getLocale() === "he" ? `עדכן את כל המחשבים שלי (${others + 1})` : `Update all my computers (${others + 1})`}</button>
            <span className="muted small">{getLocale() === "he" ? "המחשבים ב\"המכשירים שלי\" (אותו חשבון Google) מתעדכנים ונפתחים מחדש לבד, וגם המחשב הזה." : "The computers in My devices (same Google account) update and restart by themselves, and this one too."}</span>
          </div>
          {allResult && (
            <ul className="small">
              {allResult.map((c) => <li key={c.name}><b>{c.name}</b>: {c.started ? (getLocale() === "he" ? "מתעדכן" : "updating") : c.message}</li>)}
            </ul>
          )}
        </div>
      )}
      {check && check.newCommits.length === 0 && <p className="pill good update-uptodate"><LineIcon name="check" size={16} /> {t("upToDate")}</p>}
      {check?.building && (
        <p className="muted small">{getLocale() === "he" ? `גרסה ${check.building} עדיין נבנית למחשב הזה ב-GitHub. היא תופיע כאן כשתהיה מוכנה (בדרך כלל תוך כמה דקות).` : `Version ${check.building} is still being built for this computer on GitHub. It appears here when it is ready (usually within minutes).`}</p>
      )}
      {ready?.guard?.lastRollback && Date.now() - ready.guard.lastRollback.at < 14 * 86_400_000 && (
        <WarnBox tone="bad" icon="swap">
          {he
            ? `העדכון ${ready.guard.lastRollback.from} בוטל (${clock(ready.guard.lastRollback.at)}): ${ready.guard.lastRollback.reason}. ${ready.guard.lastRollback.reinstalled ? `חזרה ל-${ready.guard.lastRollback.to}.` : "ההתקנה הקודמת לא נמצאה."} העדכון האוטומטי ידלג עליו.`
            : `Update ${ready.guard.lastRollback.from} was rolled back (${clock(ready.guard.lastRollback.at)}): ${ready.guard.lastRollback.reason}. ${ready.guard.lastRollback.reinstalled ? `Back on ${ready.guard.lastRollback.to}.` : "The previous installer was not found."} The automatic update skips it.`}
        </WarnBox>
      )}
      {/* The last rollback's technical details, folded (the board's "last rollback" card); wraps on a 390 px phone. */}
      {ready?.guard?.lastRollback && Date.now() - ready.guard.lastRollback.at < 14 * 86_400_000 && (
        <details className="update-rollback small">
          <summary className="muted">{he ? "פרטים טכניים על הביטול" : "Rollback technical details"}</summary>
          <dl className="update-rollback-list">
            <dt>{he ? "גרסה שבוטלה" : "Rolled back"}</dt><dd><bdi className="mono">{ready.guard.lastRollback.from}</bdi></dd>
            <dt>{he ? "חזרה לגרסה" : "Back to"}</dt><dd><bdi className="mono">{ready.guard.lastRollback.to}</bdi></dd>
            <dt>{he ? "מתי" : "When"}</dt><dd><bdi>{new Date(ready.guard.lastRollback.at).toLocaleString(he ? "he-IL" : "en-GB")}</bdi></dd>
            <dt>{he ? "סיבה" : "Reason"}</dt><dd dir="auto">{ready.guard.lastRollback.reason}</dd>
            <dt>{he ? "התקנה קודמת" : "Previous installer"}</dt><dd>{ready.guard.lastRollback.reinstalled ? (he ? "הותקנה מחדש" : "Reinstalled") : he ? "לא נמצאה" : "Not found"}</dd>
            {ready.guard.bad.length > 0 && <><dt>{he ? "גרסאות שמדלגים עליהן" : "Skipped versions"}</dt><dd><bdi className="mono">{ready.guard.bad.join(", ")}</bdi></dd></>}
          </dl>
        </details>
      )}
      {ready?.guard?.lastNotInstalled && Date.now() - ready.guard.lastNotInstalled.at < 14 * 86_400_000 && (
        <WarnBox tone="bad" icon="close">
          {he
            ? `העדכון ל-${ready.guard.lastNotInstalled.to} לא הותקן (${clock(ready.guard.lastNotInstalled.at)}): ההתקנה הסתיימה בלי להחליף את הגרסה, ו-KesherAI נשאר בגרסה ${ready.guard.lastNotInstalled.from}. אפשר לנסות שוב.`
            : `The update to ${ready.guard.lastNotInstalled.to} did not install (${clock(ready.guard.lastNotInstalled.at)}): the installer ended without replacing the version, so KesherAI stayed on ${ready.guard.lastNotInstalled.from}. You can try again.`}
        </WarnBox>
      )}
      {ready?.guard?.checking === "running" && <p className="small muted" role="status">{he ? "בודק שהגרסה החדשה עובדת…" : "Checking that the new version works…"}</p>}
      {check?.lastAttempts?.[0] && !check.lastAttempts[0].ok && (
        <WarnBox tone="bad">{getLocale() === "he" ? "ניסיון העדכון האחרון נכשל" : "Last update attempt failed"}: <bdi>{check.lastAttempts[0].reason}</bdi></WarnBox>
      )}
      {check && check.newCommits.length > 0 && (
        <>
          <p>{t("updateAvailable", { n: check.newCommits.length })}{check.latestVersion && check.latestVersion !== check.version ? ` · v${check.latestVersion}` : ""}</p>
          <ul className="commits">
            {check.newCommits.map((c) => <li key={c.hash}><span className="mono muted">{c.hash}</span> {c.subject}</li>)}
          </ul>
          {check.localChanges.length > 0 && <p className="error">{t("localChanges", { files: check.localChanges.slice(0, 5).join(", ") })}</p>}
        </>
      )}
      {progress && (
        <>
          <p>{progress.running ? `${t("updating")} ${progress.step ?? ""}` : progress.error ? "" : progress.restartRequired && !desktop()?.restart ? t("updateRestart") : t("updateDone")}</p>
          {finished && progress.restartRequired && desktop()?.restart && <button type="button" className="primary" onClick={() => void desktop()!.restart!()}>{t("restartNow")}</button>}
          {progress.running && progress.log.length > 0 && <p className="muted mono small" dir="ltr" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{progress.log.at(-1)}</p>}
          {progress.error && <p className="error" role="alert">{progress.installFailed && getLocale() !== "he" ? "The installation did not finish — try again." : progress.error}</p>}
          {progress.installFailed && <button type="button" className="primary" onClick={() => void apply()}>{getLocale() === "he" ? "נסה שוב" : "Retry"}</button>}
          <details><summary>{t("output")}</summary><pre className="code" dir="ltr">{progress.log.join("\n")}</pre></details>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}


/** GET /api/updates/ready: what holds the install back, the wait, and the update guard (update-guard.ts). */
interface ReadyState {
  chats: number;
  selfWork: boolean;
  downloads: number;
  updating: boolean;
  study?: number;
  agentTask?: string;
  engineBusy?: number;
  whenFree: boolean;
  wait?: { waitingSince?: number; gaveUpUntil?: number; blockedBy: string[]; lastError?: string; outsideHours?: boolean };
  /** What the update waits for, by name and why (core update-waits.ts). */
  waits?: UpdateWaits;
  guard?: { bad: string[]; lastRollback?: { from: string; to: string; at: number; reason: string; reinstalled: boolean }; lastNotInstalled?: { from: string; to: string; startedAt: number; at: number }; checking: "idle" | "running" | "passed" | "failed" } | null;
}

/** A time as the clock shows it (with the day when it is not today). */
function clock(ms: number): string {
  const d = new Date(ms);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", today ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

interface ComponentsState {
  app: string;
  plugins: Array<{ engine: "unity" | "unreal" | "godot"; name: string; have: string | null; latest: string; state: "current" | "older" | "waiting-editor" }>;
  last: { at: number; updated: string[]; waiting: string[]; failed: string[] } | null;
}

/**
 * Updates by component: the app's version and the KesherAI plugin in each of the user's engine projects. Older
 * plugins update by themselves at a free moment, never while that engine's editor is open.
 */
function Components() {
  const [c, setC] = useState<ComponentsState | null>(null);
  useEffect(() => void api<ComponentsState>("/api/updates/components").then(setC, () => undefined), []);
  if (!c || !c.plugins.length) return null;
  const he = getLocale() === "he";
  const engine = { unity: "Unity", unreal: "Unreal", godot: "Godot" } as const;
  const state = (p: ComponentsState["plugins"][number]) =>
    p.state === "current" ? (he ? "מעודכן" : "Up to date") : p.state === "older" ? (he ? `יתעדכן ל-${p.latest} ברגע פנוי` : `Updates to ${p.latest} at a free moment`) : he ? "ממתין שהעורך ייסגר" : "Waits for the editor to close";
  return (
    <section className="card stack">
      <h2>{he ? "רכיבים" : "Components"}</h2>
      <p className="small muted">{he ? "התוספים ש-KesherAI התקין בפרויקטים שלך מתעדכנים לבד כשהמחשב פנוי, אף פעם לא כשהעורך פתוח." : "The plugins KesherAI put in your projects update by themselves when the computer is free, never while their editor is open."}</p>
      <ul className="small stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        <li className="row"><b className="grow">KesherAI</b><span className="mono">v{c.app}</span></li>
        {c.plugins.map((p) => (
          <li key={`${p.engine}:${p.name}`} className="row" style={{ flexWrap: "wrap" }}>
            <span className="grow" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{engine[p.engine]} · {p.name}</span>
            <span className="mono">{p.engine === "unity" ? (p.state === "current" ? "✓" : "↑") : p.have ?? "—"}</span>
            <span className={`pill ${p.state === "current" ? "good" : ""}`}>{state(p)}</span>
          </li>
        ))}
      </ul>
      {c.last && (c.last.updated.length > 0 || c.last.failed.length > 0) && (
        <p className="small muted" dir="auto">
          {he ? `עדכון אחרון (${clock(c.last.at)}): ` : `Last run (${clock(c.last.at)}): `}
          {c.last.updated.length > 0 && (he ? `עודכנו ${c.last.updated.length}` : `${c.last.updated.length} updated`)}
          {c.last.failed.length > 0 && <span className="error"> · {he ? `נכשלו ${c.last.failed.length}` : `${c.last.failed.length} failed`}</span>}
        </p>
      )}
    </section>
  );
}

/** What's new: the last releases and their notes, the installed one marked (as in the redesign). */
function WhatsNew() {
  const he = getLocale() === "he";
  const [list, setList] = useState<Array<{ version: string; date?: string; notes: string[] }> | null>(null);
  const [mine, setMine] = useState("");
  useEffect(() => {
    void api<{ releases: Array<{ version: string; date?: string; notes: string[] }> }>("/api/updates/history").then((r) => setList(r.releases), () => setList([]));
    void api<{ version: string }>("/api/version").then((v) => setMine(v.version), () => undefined);
  }, []);
  if (!list?.length) return null;
  return (
    <section className="card stack">
      <h2>{he ? "מה חדש" : "What's new"}</h2>
      <div className="releases">
        {list.map((r) => (
          <div key={r.version} className="release">
            <h3>
              {r.version}
              <small>{r.date ? new Date(r.date).toLocaleDateString(he ? "he-IL" : undefined) : ""}{r.version === mine ? (he ? " · מותקנת" : " · installed") : ""}</small>
            </h3>
            {r.notes.length > 0 && <ul dir="auto">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Updates without GitHub: what this computer passes on to my other computers (the installer it last downloaded and
 * checked, or one it built), and the folder of a build made here.
 */
function UpdateChannel() {
  const he = getLocale() === "he";
  const [channel, setChannel] = useState<"stable" | "nightly" | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => void api<{ channel: "stable" | "nightly" }>("/api/updates/channel").then((x) => setChannel(x.channel), () => undefined), []);
  const pick = async (next: "stable" | "nightly") => {
    setMsg("");
    try {
      await api("/api/updates/channel", { method: "POST", body: { channel: next } });
      setChannel(next);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  if (!channel) return null;
  return (
    <section className="card stack">
      <h2>{he ? "ערוץ עדכונים" : "Update channel"}</h2>
      <p className="muted small">{he ? "יציב: רק גרסאות רגילות. נייטלי: גם גרסאות ניסוי (pre-release) מ־GitHub, לפני כולם." : "Stable: regular releases only. Nightly: also GitHub pre-releases, before everyone else."}</p>
      <select value={channel} onChange={(e) => void pick(e.target.value as "stable" | "nightly")}>
        <option value="stable">{he ? "יציב" : "Stable"}</option>
        <option value="nightly">{he ? "נייטלי" : "Nightly"}</option>
      </select>
      {msg && <p className="small">{msg}</p>}
    </section>
  );
}

function UpdateFeed() {
  const he = getLocale() === "he";
  const [st, setSt] = useState<{ serving: { version: string; built: boolean } | null; buildFolder: string | null } | null>(null);
  const [folder, setFolder] = useState("");
  const [msg, setMsg] = useState("");
  const load = () => void api<NonNullable<typeof st>>("/api/updates/feed-status").then((x) => { setSt(x); setFolder(x.buildFolder ?? ""); }, () => undefined);
  useEffect(load, []);
  const save = async (value: string) => {
    setMsg("");
    try {
      await api("/api/updates/build-folder", { method: "POST", body: { folder: value } });
      load();
      setMsg(he ? "נשמר" : "Saved");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  if (!st) return null;
  return (
    <section className="card stack">
      <h2>{he ? "עדכונים בלי GitHub" : "Updates without GitHub"}</h2>
      <p className="muted small">{he ? "כשמחשב אחר שלי (ב\"המכשירים שלי\") מחזיק גרסה חדשה יותר מ־GitHub, העדכון מגיע ממנו, ונבדק באותה טביעת sha512." : "When another of my computers (in My devices) has a newer version than GitHub, the update comes from it, checked with the same sha512."}</p>
      <p className="small">
        {st.serving
          ? he ? `המחשב הזה מעביר הלאה את ${st.serving.version} (${st.serving.built ? "בנייה מהמחשב הזה" : "ההתקנה האחרונה שהורדה"}).` : `This computer passes on ${st.serving.version} (${st.serving.built ? "a build made here" : "the last installer it downloaded"}).`
          : he ? "למחשב הזה אין עדיין גרסה להעביר הלאה. אחרי העדכון הבא מ־GitHub היא תישמר כאן." : "This computer has no version to pass on yet. After the next update from GitHub it is kept here."}
      </p>
      {!isRemote() && (
        <div className="stack">
          <label className="small" htmlFor="build-folder">{he ? "תיקיית בנייה במחשב הזה (הפלט של pnpm dist, עם latest.yml)" : "A build folder on this computer (pnpm dist's output, with latest.yml)"}</label>
          <div className="row">
            <input id="build-folder" className="grow" dir="ltr" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="…\KesherAI\apps\desktop\out" />
            <button type="button" onClick={() => void save(folder)}>{he ? "שמור" : "Save"}</button>
            {st.buildFolder && <button type="button" onClick={() => void save("")}>{he ? "הסר" : "Remove"}</button>}
          </div>
        </div>
      )}
      {msg && <p className="muted small">{msg}</p>}
    </section>
  );
}

