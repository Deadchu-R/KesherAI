import { useCallback, useEffect, useRef, useState } from "react";
import { CleanProgress } from "./CleanProgress";
import { api, isRemote } from "./api";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { GB, L, size } from "./disk-ui";
import { DiskDrives, type DriveItem } from "./DiskDrives";
import { DiskRulesImport } from "./DiskRulesImport";
import { DiskScanPermission, type ScanPermission } from "./DiskScanPermission";
import { DiskTreemap } from "./DiskTreemap";
import { CardHead } from "./ui/Rows";
import { DiskWinTools } from "./DiskWinTools";
import { growthFor } from "./treemap";
import "./disk-manager.page.css";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";
import { Select } from "./ui/Select";

type Risk = "safe" | "check" | "never";
interface Rec { id: string; ruleId: string; path: string; bytes: number; risk: Risk; action: string; admin: boolean; he: string; en: string; project?: { marker: string; git: "clean" | "dirty" | "none" | "unknown" } }
interface RecsView { recs: Rec[]; withheld?: Array<{ path: string; ruleId: string; reason: string; project?: string }>; totals: { safe: number; safeNeedsAdmin: number; check: number } }
interface IndexMeta { scanning: boolean; fastScan?: boolean; scanPermission?: ScanPermission; progress?: { folders: number; bytes: number }; index?: { at: string; ms: number; engine: string; entries: number; partial: boolean; bytes: number } }
interface Entry { name: string; path: string; bytes: number; kind: "dir" | "file" | "other"; files?: number; share: number; open: boolean; risk?: { risk: Risk | "none"; ruleId?: string; action?: string; protectedReason?: string } }
interface Browse { path: string; bytes: number; files: number; crumbs: Array<{ name: string; path: string }>; parent?: string; entries: Entry[] }
interface LogEntry { id: string; at: number; path: string; bytes: number; mode: string; state?: string }
/** What grew since the fast scan, from the drive's change journal (disk-mft.ts). */
interface LiveView { watching: boolean; growth: { since: string; at: string; items: Array<{ path: string; grew: number; bytes: number }> } | null }
interface GrowthView { days: number; growth: { from: { at: number }; to: { at: number }; items: Array<{ path: string; grew: number; bytes: number; isNew: boolean }> } | null }
interface AutoView { on: boolean; minPct: number; minGB: number; minMB: number; last: { at: number; freed: number; done: Array<{ path: string; bytes: number }>; failed: number } | null }
interface DupeGroup { bytes: number; hash: string; files: Array<{ path: string; modified: number }>; wasted: number }
interface DupesView { running: boolean; progress?: { step: "list" | "edges" | "hash"; done: number; total: number }; result: { at: string; folders: string[]; files: number; groups: DupeGroup[]; wasted: number; partial: boolean } | null }
interface Explain { profile?: { name: string; parent: string; exts: Array<{ ext: string; share: number }> }; answer?: { owner: string; category: "safe_cache" | "rebuildable_dev" | "user_data" | "unknown"; reason: string; confidence: number }; error?: string; loading?: boolean }
interface FixResult { done: Array<{ id: string; bytes: number; mode: string }>; failed: Array<{ id: string; error: string }>; freed: number }

/** The three risk words, as a short label with a symbol (so colour is never the only signal). */
function RiskTag({ risk }: { risk: Risk | "none" }) {
  if (risk === "none") return null;
  const t = risk === "safe" ? L("✓ בטוח", "✓ Safe") : risk === "check" ? L("⚠ לבדיקה", "⚠ Check") : L("🔒 לא נוגעים", "🔒 Never");
  return <span className={`disk-risk ${risk}`}>{t}</span>;
}

/** For a dev artifact: which project was found next to it and its git state (a short line, both languages). */
function ProjectLine({ r }: { r: Rec }) {
  if (!r.project) return null;
  const git = { clean: L("git נקי", "git clean"), none: L("אין git", "no git"), unknown: L("מצב git לא ידוע", "git state unknown"), dirty: L("שינויים לא שמורים", "uncommitted changes") }[r.project.git];
  return <span className="small muted" dir="auto">{L("פרויקט נמצא", "Project found")}: <bdi dir="ltr">{r.project.marker}</bdi> · {git}</span>;
}

/** The local model's guess about a folder, and what was sent to it (so the person sees nothing private left). */
function ExplainLine({ e }: { e: Explain }) {
  if (e.loading) return <span className="muted small" role="status">{L("שואל את המודל…", "Asking the model…")}</span>;
  if (e.error || !e.answer) return <span className="muted small" role="status" dir="auto">{e.error ?? L("אין תשובה", "No answer")}</span>;
  const cat = { safe_cache: L("מטמון שנוצר מחדש", "a cache that comes back"), rebuildable_dev: L("תוצרי פיתוח שאפשר לבנות שוב", "build output that can be made again"), user_data: L("קבצים שלך: לא לנקות בלי לבדוק", "your own files: do not clean without a look"), unknown: L("לא ידוע", "unknown") }[e.answer.category];
  return (
    <span className="stack small disk-explain-line" role="status" dir="auto">
      <span><strong>{e.answer.owner}</strong> · {cat}{e.answer.confidence < 0.5 ? L(" (ניחוש)", " (a guess)") : ""}</span>
      {e.answer.reason && <span className="muted">{e.answer.reason}</span>}
      {e.profile && (
        <details className="muted">
          <summary>{L("מה נשלח למודל", "What the model was told")}</summary>
          <bdi dir="ltr" className="disk-path" style={{ display: "block" }}>{e.profile.parent}/{e.profile.name}</bdi>
          <span dir="ltr">{e.profile.exts.map((x) => `.${x.ext || "—"} ${Math.round(x.share * 100)}%`).join(" · ")}</span>
        </details>
      )}
    </span>
  );
}

/**
 * PC Health's disk manager: shows what to clean (with the reason and risk of each), lets you open any folder of the
 * drive from the PC's index (instant, also from the phone and inside the chat, since it only calls the PC's API), and
 * fixes in one tap. Safe items are deleted for good, anything else needs a confirmation and goes to a quarantine kept
 * 7 days with undo. WSL/Docker disks and system files are shown and explained, never removed. Everything is logged.
 *
 * @param focus - True when opened from the phone's "drive almost full" alert: the page scrolls to the drive map.
 */
export function DiskManager({ focus }: { focus?: boolean } = {}) {
  const [meta, setMeta] = useState<IndexMeta>({ scanning: false });
  const [recs, setRecs] = useState<RecsView | undefined>();
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [view, setView] = useState<Browse | undefined>();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ ids: string[]; paths: string[]; bytes: number } | undefined>();
  const [msg, setMsg] = useState("");
  const [growth, setGrowth] = useState<GrowthView["growth"]>(null);
  const [live, setLive] = useState<LiveView["growth"]>(null);
  const [auto, setAuto] = useState<AutoView | undefined>();
  const [dupes, setDupes] = useState<DupesView | undefined>();
  /** Copies removed in this visit (the saved result is not searched again for that). */
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [explain, setExplain] = useState<Record<string, Explain>>({});
  /** The entry lit in both the treemap and the list (hover or tap on either). */
  const [hot, setHot] = useState<string | undefined>();
  /** The drive being managed: `""` is the system drive, otherwise a root the PC listed (`D:\\`). */
  /** The drive map's box: the phone's "drive almost full" alert (`#/health/disk`) scrolls it into view once. */
  const mapRef = useRef<HTMLDivElement>(null);
  const scrolledToMap = useRef(false);
  useEffect(() => {
    if (!focus || !view || scrolledToMap.current) return;
    scrolledToMap.current = true;
    mapRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focus, view]);
  const [drive, setDrive] = useState("");
  const [drives, setDrives] = useState<DriveItem[]>([]);
  const dq = drive ? `drive=${encodeURIComponent(drive)}` : "";
  /** Asks the PC's local model what a big unknown folder is (only an anonymised description of it is sent). */
  const ask4 = (path: string) => {
    setExplain((x) => ({ ...x, [path]: { loading: true } }));
    void api<Explain>("/api/pc-health/disk/explain", { method: "POST", body: { path, lang: getLocale() === "he" ? "he" : "en" } }).then(
      (r) => setExplain((x) => ({ ...x, [path]: r })),
      (e: Error) => setExplain((x) => ({ ...x, [path]: { error: e.message } })),
    );
  };

  const loadRecs = useCallback(async () => {
    const r = await api<RecsView>(`/api/pc-health/disk/recs${dq ? `?${dq}` : ""}`).catch(() => undefined);
    setRecs(r);
    setPick(new Set((r?.recs ?? []).filter((x) => x.risk === "safe" && x.action !== "advice").map((x) => x.id)));
  }, [dq]);
  const open = useCallback(async (path?: string) => {
    const qs = [path ? `path=${encodeURIComponent(path)}` : "", dq].filter(Boolean).join("&");
    const b = await api<Browse>(`/api/pc-health/disk/browse${qs ? `?${qs}` : ""}`).catch(() => undefined);
    // A folder no longer in the index (it shrank) keeps the current view instead of emptying it.
    if (b || !path) setView(b);
    else toast(L("התיקייה לא נמצאת באינדקס (קטנה מדי). סרוק שוב.", "That folder is not in the index (too small). Scan again."));
  }, [dq]);
  // Growth comes from the system drive's saved scans only.
  const loadGrowth = useCallback(() => (drive ? Promise.resolve(setGrowth(null)) : api<GrowthView>("/api/pc-health/disk/growth?days=7").then((r) => setGrowth(r.growth), () => undefined)), [drive]);
  const loadLog = useCallback(() => api<{ log: LogEntry[] }>("/api/pc-health/disk/log").then((r) => setLog(r.log), () => undefined), []);
  const refresh = useCallback(async () => {
    const m = await api<IndexMeta>(`/api/pc-health/disk/index${dq ? `?${dq}` : ""}`).catch(() => undefined);
    if (m) setMeta(m);
    if (m?.index && !m.scanning) await Promise.all([loadRecs(), open(), loadLog(), loadGrowth()]);
    // After a fast scan the PC keeps watching the drive for a while: what grew since.
    if (m?.index?.engine === "mft") void api<LiveView>(`/api/pc-health/disk/live${dq ? `?${dq}` : ""}`).then((r) => setLive(r.growth), () => undefined);
    else setLive(null);
    return m;
  }, [dq, loadRecs, open, loadLog, loadGrowth]);
  useEffect(() => void refresh(), [refresh]);
  const loadDrives = useCallback(() => api<{ drives: DriveItem[] }>("/api/pc-health/disk/drives").then((r) => setDrives(r.drives), () => undefined), []);
  useEffect(() => void loadDrives(), [loadDrives]);
  /** Switches the manager to another drive: its own index, recommendations and folders. */
  const pickDrive = (root: string) => {
    if (root === drive) return;
    setDrive(root);
    setMeta({ scanning: false });
    setRecs(undefined);
    setView(undefined);
    setPick(new Set());
    setMsg("");
    setGrowth(null);
  };
  useEffect(() => void api<AutoView>("/api/pc-health/disk/auto").then(setAuto, () => undefined), []);
  const loadDupes = useCallback(() => api<DupesView>("/api/pc-health/disk/dupes").then(setDupes, () => undefined), []);
  useEffect(() => void loadDupes(), [loadDupes]);
  // While the PC searches for duplicates, ask again every 3 s.
  useEffect(() => {
    if (!dupes?.running) return;
    const t = setTimeout(() => void loadDupes(), 3000);
    return () => clearTimeout(t);
  }, [dupes, loadDupes]);
  /** Searches the folder being browsed for duplicate files (only finds; removing a copy is a separate, confirmed tap). */
  const findDupes = (folder: string) => {
    setMsg("");
    void api<DupesView>("/api/pc-health/disk/dupes", { method: "POST", body: { folders: [folder] } }).then(setDupes, (e: Error) => setMsg(e.message));
  };
  /** Saves the automatic cleaning settings (acts at once through the API, no chat needed). */
  const saveAuto = (patch: Partial<Pick<AutoView, "on" | "minPct" | "minGB" | "minMB">>) =>
    void api<AutoView>("/api/pc-health/disk/auto", { method: "PUT", body: patch }).then(setAuto, (e: Error) => setMsg(e.message));
  // While the PC indexes, ask again every 4 s.
  useEffect(() => {
    if (!meta.scanning) return;
    const t = setTimeout(() => void refresh(), 4000);
    return () => clearTimeout(t);
  }, [meta, refresh]);

  const permitted = meta.scanPermission === "on" || meta.scanPermission === "outdated";
  // Without the lasting permission, the fast scan shows one Windows prompt, so only at the PC.
  const fast = !!meta.fastScan && !permitted && !isRemote();
  const startIndex = () => {
    setMsg("");
    const qs = [dq, fast ? "fast=1" : ""].filter(Boolean).join("&");
    void api<IndexMeta>(`/api/pc-health/disk/index${qs ? `?${qs}` : ""}`, { method: "POST" }).then((m) => { setMeta(m); void loadDrives(); }, (e: Error) => setMsg(e.message));
  };
  const toggle = (id: string) =>
    setPick((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  /** Asks first when anything chosen is not `safe`; safe ones go straight away. */
  const ask = (ids: string[], paths: string[]) => {
    const list = (recs?.recs ?? []).filter((r) => ids.includes(r.id));
    const needs = paths.length > 0 || list.some((r) => r.risk !== "safe");
    const bytes = list.reduce((t, r) => t + r.bytes, 0);
    if (needs) setConfirm({ ids, paths, bytes });
    else void run(ids, paths, false);
  };
  const run = async (ids: string[], paths: string[], ok: boolean) => {
    setConfirm(undefined);
    setBusy(true);
    setMsg("");
    try {
      const r = await api<FixResult>("/api/pc-health/disk/fix", { method: "POST", body: { ids, paths, confirm: ok, drive } });
      const okPaths = paths.filter((p) => r.done.some((d) => d.id === `custom:${p}`));
      if (okPaths.length) setGone((g) => new Set([...g, ...okPaths]));
      const moved = r.done.filter((d) => d.mode === "quarantined").reduce((t, d) => t + d.bytes, 0);
      setMsg(
        [
          r.freed > 0 ? L(`שוחררו ${size(r.freed)}`, `Freed ${size(r.freed)}`) : "",
          moved > 0 ? L(`${size(moved)} הועברו להסגר ל-7 ימים (אפשר להחזיר)`, `${size(moved)} moved to quarantine for 7 days (can be undone)`) : "",
          r.failed.length ? L(`${r.failed.length} לא בוצעו: ${r.failed[0]!.error}`, `${r.failed.length} not done: ${r.failed[0]!.error}`) : "",
        ].filter(Boolean).join(" · ") || L("לא בוצע דבר", "Nothing was done"),
      );
      await Promise.all([loadRecs(), open(view?.path), loadLog()]);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** Replaces a duplicate group's extra copies with hard links to the oldest one (same drive only; checked again on the PC). */
  const linkGroup = (hash: string) => {
    setBusy(true);
    void api<{ linked: number; freed: number; skipped: Array<{ path: string; reason: string }> }>("/api/pc-health/disk/dupes/link", { method: "POST", body: { hash } })
      .then((r) => {
        setMsg(L(`${r.linked} עותקים הוחלפו בקישור, ${size(r.freed)} התפנו${r.skipped.length ? `; ${r.skipped.length} לא שונו: ${r.skipped[0]!.reason}` : ""}`, `${r.linked} copies linked, ${size(r.freed)} freed${r.skipped.length ? `; ${r.skipped.length} left alone: ${r.skipped[0]!.reason}` : ""}`));
        return Promise.all([api<DupesView>("/api/pc-health/disk/dupes").then(setDupes, () => undefined), loadLog()]);
      })
      .catch((e: Error) => setMsg(e.message))
      .finally(() => setBusy(false));
  };
  const undo = (id: string) => void api("/api/pc-health/disk/undo", { method: "POST", body: { id } }).then(() => { toast(L("הוחזר", "Restored")); void Promise.all([loadRecs(), open(view?.path), loadLog()]); }, (e: Error) => setMsg(e.message));
  const freeTrash = () => void api<{ freed: number }>("/api/pc-health/disk/trash/free", { method: "POST" }).then((r) => { setMsg(L(`שוחררו ${size(r.freed)} מההסגר`, `Freed ${size(r.freed)} from quarantine`)); void loadLog(); }, (e: Error) => setMsg(e.message));

  const idx = meta.index;
  const actionable = (recs?.recs ?? []).filter((r) => r.risk !== "never" && r.action !== "advice");
  const advice = (recs?.recs ?? []).filter((r) => r.risk === "never" || r.action === "advice");
  const safeIds = actionable.filter((r) => r.risk === "safe").map((r) => r.id);
  /** Everything that could be given back: the safe part and the "check" part (the latter via quarantine). */
  const reclaim = recs ? recs.totals.safe + recs.totals.check : 0;
  const growthItems = growth?.items ?? [];
  const chosen = [...pick];
  const chosenBytes = actionable.filter((r) => pick.has(r.id)).reduce((t, r) => t + r.bytes, 0);
  const inTrash = log.filter((l) => l.mode === "quarantined" && !l.state);

  return (
    <Card as="section" variant="card" className="stack disk-manager" aria-label={L("מנהל הדיסק", "Disk manager")}>
      <div className="row disk-head">
        <CardHead icon="folder" title={L("מנהל הדיסק", "Disk manager")} />
        <Button type="button" disabled={meta.scanning} onClick={startIndex}>{meta.scanning ? L("סורק…", "Scanning…") : idx ? L("סרוק שוב", "Scan again") : L("סרוק את הכונן", "Scan the drive")}</Button>
      </div>
      <DiskDrives drives={drives} active={drive} onPick={pickDrive} />
      <p className="muted small" dir="auto">{L("כל הכונן במקום אחד: מה תופס מקום, למה, ומה בטוח לנקות. אחרי סריקה אחת אפשר לפתוח כל תיקייה מיד, גם מהטלפון.", "The whole drive in one place: what takes space, why, and what is safe to clean. After one scan any folder opens at once, also from the phone.")}</p>
      {meta.scanning && <p className="muted small" role="status" dir="auto">{L("הסריקה רצה ברקע", "Scanning in the background")}{meta.progress ? ` · ${meta.progress.folders.toLocaleString()} ${L("תיקיות", "folders")} · ${size(meta.progress.bytes)}` : ""}</p>}
      {idx && !meta.scanning && <p className="muted small" dir="auto">{L(`נסרק ${new Date(idx.at).toLocaleString("he-IL")} · ${Math.round(idx.ms / 1000)} שניות · ${idx.entries.toLocaleString()} פריטים`, `Scanned ${new Date(idx.at).toLocaleString()} · ${Math.round(idx.ms / 1000)} s · ${idx.entries.toLocaleString()} items`)}{idx.engine === "mft" ? L(" · סריקה מהירה", " · fast scan") : ""}{idx.partial ? L(" · נעצר במגבלה, הגדלים לפחות כך", " · stopped at a limit, sizes are at least that") : ""}</p>}
      {fast && !meta.scanning && <p className="muted small" dir="auto">{L("סריקה מהירה: Windows יבקש אישור פעם אחת. הסורק רק קורא את טבלת הקבצים של הכונן ולא משנה כלום.", "Fast scan: Windows asks for permission once. The scanner only reads the drive's file table and changes nothing.")}</p>}
      {meta.scanPermission && <DiskScanPermission state={meta.scanPermission} atPc={!isRemote()} onChange={(scanPermission) => setMeta((m) => ({ ...m, scanPermission }))} />}
      {live && live.items.length > 0 && (
        <div className="stack" aria-label={L("גדל עכשיו", "Growing right now")}>
          <strong className="small" dir="auto">{L(`גדל מאז ${new Date(live.since).toLocaleTimeString("he-IL")}`, `Grew since ${new Date(live.since).toLocaleTimeString()}`)}</strong>
          <ul className="disk-entries">
            {live.items.slice(0, 5).map((g) => (
              <li key={g.path}>
                <span className="row small disk-entry-head">
                  <bdi className="grow disk-path" dir="ltr" title={g.path}>{g.path}</bdi>
                  <bdi className="disk-risk check" dir="ltr">+{size(g.grew)}</bdi>
                  <bdi className="muted" dir="ltr">{size(g.bytes)}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <CleanProgress kinds={["disk", "auto"]} busy={busy} />
      {msg && <p className="small" role="status" dir="auto">{msg}</p>}
      {!idx && !meta.scanning && <p className="muted small">{L("עוד לא נסרק. הסריקה לוקחת כמה דקות ולא פוגעת בכלום (רק קוראת שמות וגדלים).", "Not scanned yet. The scan takes a few minutes and changes nothing (it only reads names and sizes).")}</p>}

      {recs && reclaim > 0 && (
        <div className="disk-reclaim stack" role="status" aria-label={L("כמה אפשר להחזיר", "What can be reclaimed")} dir="auto">
          <strong className="disk-reclaim-num">{L(`אפשר להחזיר ${size(reclaim)}`, `Reclaim ${size(reclaim)}`)}</strong>
          <span className="muted small">{L(`${size(recs.totals.safe)} בטוחים לניקוי עכשיו · ${size(recs.totals.check)} לבדיקה (עוברים להסגר ל-7 ימים)`, `${size(recs.totals.safe)} safe to clean now · ${size(recs.totals.check)} to check (moved to quarantine for 7 days)`)}</span>
          {safeIds.length > 0 && <Button variant="primary" type="button" disabled={busy} onClick={() => ask(safeIds, [])}>{busy ? L("מנקה…", "Cleaning…") : L(`נקה את הבטוחים (${size(recs.totals.safe)})`, `Clean the safe ones (${size(recs.totals.safe)})`)}</Button>}
        </div>
      )}

      {recs && (actionable.length > 0 || advice.length > 0) && (
        <div className="stack">
          <strong>{L("מה כדאי לנקות", "What to clean")}</strong>
          {recs.totals.safe > 0 && <p className="health-item" role="status" dir="auto">{L(`אפשר לפנות עד ${size(recs.totals.safe)} בבטחה`, `Up to ${size(recs.totals.safe)} can be freed safely`)}{recs.totals.safeNeedsAdmin > 0 && <span className="muted small"> · {L(`${size(recs.totals.safeNeedsAdmin)} דורשים אישור אחד של Windows על המחשב`, `${size(recs.totals.safeNeedsAdmin)} need one Windows prompt on the computer`)}</span>}</p>}
          <ul className="disk-recs">
            {actionable.map((r) => (
              <li key={r.id} className="disk-rec">
                <label className="disk-rec-pick">
                  <input type="checkbox" checked={pick.has(r.id)} onChange={() => toggle(r.id)} aria-label={`${r.path} ${size(r.bytes)}`} />
                  <span className="stack">
                    <span className="row small"><RiskTag risk={r.risk} /><bdi className="grow disk-path" dir="ltr">{r.path}</bdi><bdi className="muted" dir="ltr">{size(r.bytes)}</bdi></span>
                    <span className="muted small" dir="auto">{L(r.he, r.en)}{r.admin ? L(" · דורש הרשאת מנהל", " · needs administrator rights") : ""}</span>
                    <ProjectLine r={r} />
                  </span>
                </label>
              </li>
            ))}
            {advice.map((r) => (
              <li key={r.id} className="disk-rec">
                <span className="stack">
                  <span className="row small"><RiskTag risk={r.risk} /><bdi className="grow disk-path" dir="ltr">{r.path}</bdi><bdi className="muted" dir="ltr">{size(r.bytes)}</bdi></span>
                  <span className="muted small" dir="auto">{L(r.he, r.en)}</span>
                </span>
              </li>
            ))}
          </ul>
          {(recs.withheld?.length ?? 0) > 0 && (
            <details className="muted small">
              <summary>{L(`${recs.withheld!.length} תיקיות פיתוח ממתינות: יש בפרויקט שינויים שלא נשמרו ב-git`, `${recs.withheld!.length} dev folders are waiting: the project has uncommitted git changes`)}</summary>
              <ul className="disk-skipped">{recs.withheld!.slice(0, 20).map((w) => <li key={w.path}><bdi dir="ltr" className="disk-path" style={{ display: "block" }}>{w.path}</bdi></li>)}</ul>
            </details>
          )}
          {actionable.length > 0 && <Button variant="primary" type="button" disabled={busy || !chosen.length} onClick={() => ask(chosen, [])}>{busy ? L("מנקה…", "Cleaning…") : L(`נקה את הנבחרים (${size(chosenBytes)})`, `Clean the chosen (${size(chosenBytes)})`)}</Button>}
        </div>
      )}

      <DiskRulesImport onChange={() => void loadRecs()} />

      <DiskWinTools recs={recs?.recs ?? []} onDone={(m) => { setMsg(m); void Promise.all([loadRecs(), open(view?.path), loadLog()]); }} />

      {growth && growth.items.length > 0 && (
        <div className="stack">
          <strong>{L("מה גדל הכי מהר", "Growing fastest")}</strong>
          <p className="muted small" dir="auto">{L(`מאז ${new Date(growth.from.at).toLocaleDateString("he-IL")}, לפי הסריקות השמורות`, `Since ${new Date(growth.from.at).toLocaleDateString()}, from the saved scans`)}</p>
          <ul className="disk-entries">
            {growth.items.map((g) => (
              <li key={g.path} className="disk-entry">
                <Button type="button" className="disk-open" onClick={() => void open(g.path)} aria-label={`${L("פתח", "Open")} ${g.path}`}>
                  <span className="row small disk-entry-head">
                    <span aria-hidden="true">📈</span>
                    <bdi className="grow disk-path" dir="ltr">{g.path}</bdi>
                    <bdi className="disk-risk check" dir="ltr">+{size(g.grew)}</bdi>
                  </span>
                  <span className="muted small" dir="auto">{L(`עכשיו ${size(g.bytes)}`, `Now ${size(g.bytes)}`)}{g.isNew ? L(" · חדש", " · new") : ""}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {confirm && (
        <div className="health-item warn stack" role="alertdialog" aria-label={L("אישור", "Confirm")} dir="auto">
          <strong>{L("לאשר?", "Confirm?")}</strong>
          <span className="small">{L("מה שאינו מסומן \"בטוח\" לא נמחק לצמיתות: הוא עובר להסגר ל-7 ימים ואפשר להחזיר אותו. מה שמסומן \"בטוח\" נמחק (הוא נוצר מחדש לבד).", "Anything not marked \"Safe\" is not deleted for good: it moves to quarantine for 7 days and can be restored. What is marked \"Safe\" is deleted (it comes back by itself).")}</span>
          {confirm.paths.map((p) => <bdi key={p} dir="ltr" className="small">{p}</bdi>)}
          <div className="row">
            <Button variant="primary" type="button" onClick={() => void run(confirm.ids, confirm.paths, true)}>{L("כן, בצע", "Yes, do it")}</Button>
            <Button type="button" onClick={() => setConfirm(undefined)}>{L("ביטול", "Cancel")}</Button>
          </div>
        </div>
      )}

      {view && (
        <div className="stack" ref={mapRef}>
          <strong>{L("עיון בכונן", "Browse the drive")}</strong>
          <nav className="disk-crumbs" aria-label={L("נתיב", "Path")}>
            {view.crumbs.map((c, i) => (
              <Button key={c.path} type="button" className="disk-crumb" aria-current={i === view.crumbs.length - 1 ? "page" : undefined} onClick={() => void open(c.path)}><bdi dir="ltr">{c.name}</bdi></Button>
            ))}
          </nav>
          <p className="muted small" dir="auto">{L(`${size(view.bytes)} ב-${view.files.toLocaleString()} קבצים`, `${size(view.bytes)} in ${view.files.toLocaleString()} files`)}</p>
          <DiskTreemap entries={view.entries} growth={growthItems} hover={hot} onHover={setHot} onOpen={(p) => void open(p)} />
          {view.parent && <Button type="button" size="small" className="disk-remove" disabled={dupes?.running} onClick={() => findDupes(view.path)}>{L("חפש קבצים כפולים כאן", "Find duplicate files here")}</Button>}
          <ul className="disk-entries">
            {view.entries.map((x) => {
              const pct = Math.min(100, Math.round(x.share * 100));
              const removable = x.kind !== "other" && x.risk?.risk !== "never" && x.risk?.action !== "advice";
              const head = (
                <span className="row small disk-entry-head">
                  <span aria-hidden="true">{x.kind === "dir" ? "📁" : x.kind === "file" ? "📄" : "…"}</span>
                  <bdi className="grow disk-path" dir="ltr">{x.kind === "other" ? L(`${(x.files ?? 0).toLocaleString()} פריטים קטנים`, `${(x.files ?? 0).toLocaleString()} small items`) : x.name}</bdi>
                  {x.risk && <RiskTag risk={x.risk.risk} />}
                  {x.kind === "dir" && growthFor(x.path, growthItems) > 0 && <bdi className="disk-risk check" dir="ltr" title={L("גדל השבוע", "Grew this week")}>+{size(growthFor(x.path, growthItems))}</bdi>}
                  <bdi className="muted" dir="ltr">{size(x.bytes)}</bdi>
                </span>
              );
              return (
                <li key={`${x.kind}:${x.name}`} className={`disk-entry${hot && hot === (x.path || x.name) ? " hot" : ""}`} onPointerEnter={() => setHot(x.path || x.name)} onPointerLeave={() => setHot(undefined)}>
                  {x.kind === "dir" && x.open ? <Button type="button" className="disk-open" onClick={() => void open(x.path)} aria-label={`${L("פתח", "Open")} ${x.name}`}>{head}</Button> : head}
                  <div className="health-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${x.name}: ${pct}%`}><span style={{ width: `${pct}%` }} /></div>
                  {x.risk?.protectedReason && <span className="muted small" dir="auto">{L("מוגן: לא נמחק מכאן", "Protected: not removable here")}</span>}
                  {x.kind === "dir" && x.risk?.risk === "none" && x.bytes >= GB && !explain[x.path] && <Button type="button" size="small" className="disk-remove disk-explain" onClick={() => ask4(x.path)}>{L("מה זה? (שאל את המודל המקומי)", "What is this? (ask the local model)")}</Button>}
                  {explain[x.path] && <ExplainLine e={explain[x.path]!} />}
                  {removable && x.kind !== "other" && <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => ask([], [x.path])}>{L("הסר (עם החזרה)", "Remove (with undo)")}</Button>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {dupes && (dupes.running || dupes.result) && (() => {
        const groups = (dupes.result?.groups ?? []).map((g) => ({ ...g, files: g.files.filter((f) => !gone.has(f.path)) })).filter((g) => g.files.length > 1);
        const step = dupes.progress ? { list: L("סופר קבצים", "Listing files"), edges: L("משווה התחלה וסוף", "Comparing starts and ends"), hash: L("משווה תוכן מלא", "Comparing full content") }[dupes.progress.step] : "";
        return (
          <div className="stack">
            <strong>{L("קבצים כפולים", "Duplicate files")}</strong>
            {dupes.running && <p className="muted small" role="status" dir="auto">{L("מחפש ברקע", "Searching in the background")}{step ? ` · ${step}` : ""}{dupes.progress?.total ? ` ${dupes.progress.done}/${dupes.progress.total}` : ""}</p>}
            {dupes.result && !dupes.running && (
              <p className="muted small" dir="auto">
                {/* Block, so a long path is cut with "…" instead of leaving the card (390 px). */}
                {dupes.result.folders.map((f) => <bdi key={f} dir="ltr" className="disk-path" style={{ display: "block" }}>{f}</bdi>)}
                {L(`${groups.length} קבוצות, ${size(groups.reduce((t, g) => t + g.bytes * (g.files.length - 1), 0))} כפולים`, `${groups.length} groups, ${size(groups.reduce((t, g) => t + g.bytes * (g.files.length - 1), 0))} in copies`)}{dupes.result.partial ? L(" · נעצר במגבלה", " · stopped at a limit") : ""}
              </p>
            )}
            <ul className="disk-entries">
              {groups.slice(0, 20).map((g) => (
                <li key={g.hash} className="disk-entry">
                  <span className="row small"><span className="grow" dir="auto">{L(`${g.files.length} עותקים של ${size(g.bytes)}`, `${g.files.length} copies of ${size(g.bytes)}`)}</span></span>
                  {g.files.map((f, i) => <bdi key={f.path} dir="ltr" className={`small disk-path${i === 0 ? "" : " muted"}`}>{i === 0 ? "★ " : ""}{f.path}</bdi>)}
                  <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => linkGroup(g.hash)} title={L("כל השמות נשארים ופותחים את אותו תוכן; המקום מתפנה. לא ניתן לביטול, אבל שום תוכן לא הולך לאיבוד. ההרשאות והזמן משותפים.", "Every name stays and opens the same content; the space comes back. Not undoable, but no content is lost. Permissions and times are shared.")}>{L("החלף בקישור לוותיק (שומר את כל השמות)", "Replace with links to the oldest (keeps every name)")}</Button>
                  <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => ask([], g.files.slice(1).map((f) => f.path))}>{L("השאר את הוותיק (★), הסר את השאר (עם החזרה)", "Keep the oldest (★), remove the rest (with undo)")}</Button>
                </li>
              ))}
            </ul>
          </div>
        );
      })()}

      {auto && (
        <div className="stack disk-auto">
          <Switch checked={auto.on} onChange={(on) => saveAuto({ on })} label={<strong className="small">{L("ניקוי אוטומטי כשהמקום בכונן מתמעט", "Clean by itself when a drive is running low")}</strong>} hint={L("רק מה שמסומן \"בטוח\" ונוצר מחדש לבד (מטמון, קבצים זמניים). בלי סל המיחזור, בלי הרשאת מנהל, פעם ב-6 שעות לכל היותר. הודעה לטלפון עם מה שפונה. מחכה כל עוד משחק פועל.", "Only what is marked \"Safe\" and comes back by itself (caches, temp files). Never the Recycle Bin, never admin rights, at most every 6 hours. A phone note says what was freed. It waits while a game runs.")} />
          {auto.on && (
            <div className="row small disk-auto-limits">
              <label className="row">{L("כשפנוי פחות מ-", "When free is under ")}
                <Select className="ksel-field" value={auto.minPct} onChange={(ev) => saveAuto({ minPct: Number(ev.target.value) })} aria-label={L("אחוז פנוי", "Free percent")}>{[5, 10, 15, 20, 25].map((n) => <option key={n} value={n}>{n}%</option>)}</Select>
              </label>
              <label className="row">{L("או פחות מ-", "or under ")}
                <Select className="ksel-field" value={auto.minGB} onChange={(ev) => saveAuto({ minGB: Number(ev.target.value) })} aria-label={L("ג׳יגה פנויים", "Free GB")}>{[10, 20, 30, 50, 100].map((n) => <option key={n} value={n}>{n} GB</option>)}</Select>
              </label>
              <label className="row">{L("ורק אם אפשר לפנות לפחות ", "and only to free at least ")}
                <Select className="ksel-field" value={auto.minMB} onChange={(ev) => saveAuto({ minMB: Number(ev.target.value) })} aria-label={L("מינימום לפינוי", "Smallest amount to free")}>{[100, 500, 1000, 2000, 5000].map((n) => <option key={n} value={n}>{n} MB</option>)}</Select>
              </label>
            </div>
          )}
          {auto.last && <p className="muted small" dir="auto">{L(`בפעם האחרונה (${new Date(auto.last.at).toLocaleString("he-IL")}) פונו ${size(auto.last.freed)}`, `Last time (${new Date(auto.last.at).toLocaleString()}) ${size(auto.last.freed)} was freed`)}{auto.last.failed ? L(` · ${auto.last.failed} לא נוקו`, ` · ${auto.last.failed} not cleaned`) : ""}</p>}
        </div>
      )}

      {log.length > 0 && (
        <details>
          <summary>{L(`מה נעשה (${log.length})`, `What was done (${log.length})`)}</summary>
          {inTrash.length > 0 && <div className="row small"><span className="grow muted">{L(`${inTrash.length} פריטים בהסגר`, `${inTrash.length} items in quarantine`)}</span><Button type="button" onClick={freeTrash}>{L("שחרר מקום עכשיו", "Free the space now")}</Button></div>}
          <ul className="disk-entries">
            {log.slice(0, 20).map((l) => (
              <li key={l.id} className="disk-entry">
                <span className="row small"><bdi className="grow disk-path" dir="ltr">{l.path}</bdi><bdi className="muted" dir="ltr">{size(l.bytes)}</bdi></span>
                <span className="row small muted"><span className="grow">{new Date(l.at).toLocaleString(getLocale() === "he" ? "he-IL" : undefined)} · {l.state === "undone" ? L("הוחזר", "restored") : l.state === "purged" ? L("נמחק מההסגר", "removed from quarantine") : l.mode === "quarantined" ? L("בהסגר", "in quarantine") : l.mode === "hardlinked" ? L("הוחלף בקישור", "replaced with a link") : L("נוקה", "cleaned")}</span>{l.mode === "quarantined" && !l.state && <Button type="button" className="small" onClick={() => undo(l.id)}>{L("החזר", "Restore")}</Button>}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
