import { addSample, batteryWear, chargingHabits, patchAgeDays, phoneItems as phoneRules, phoneNetwork, type ConnectionLike, type PhoneReading, type PhoneSample } from "../phone-health";
import { useEffect, useState } from "react";
import { api, appHome } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { RichText } from "../RichText";
import { ReportDialog } from "../ReportDialog";
import { FixDialog } from "../FixDialog";
import { StorageSection } from "../StorageSection";
import { CpuModelsCard } from "../CpuModelsCard";
import { ProcessorCard } from "../ProcessorCard";
import { FastModelCard } from "../settings/FastModelCard";

import { HealthGlance } from "../HealthGlance";
import { BigFoldersCard } from "../BigFoldersCard";
import { AppMemoryCard } from "../AppMemoryCard";
import { SlowRoutesCard } from "../SlowRoutesCard";
import { CheckpointsSection } from "../CheckpointsSection";
import { DataDriveSection } from "../DataDriveSection";
import { DiskManager } from "../DiskManager";
import { kesherdLineText, type KesherdView } from "../kesherd-line";
import { EngineDiagnosticsCard } from "../EngineDiagnosticsCard";
import type { HealthSnapshot } from "../health-glance";
import { Segmented } from "../ui/Segmented";
import { EmptyState, ErrorRetry, LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const PHONE_VERSION_URL = "https://github.com/Deadchu-R/KesherAI/releases/download/android-latest/android-version.json";
const GB = 1024 ** 3;
const gb = (b: number) => (b >= 10 * GB ? Math.round(b / GB) : Math.round((b / GB) * 10) / 10);
/** A reading's time of day, in the interface's language. */
const measuredAt = (at: string) => new Date(at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

interface Reading {
  at: string;
  drives: Array<{ name: string; freeBytes: number; totalBytes: number }>;
  kesher: Array<{ name: string; bytes: number; partial?: boolean }>;
  temp?: { bytes: number; partial?: boolean };
  janitor?: { lastAt?: string; lastBytes: number; totalBytes: number; stuck: number; agentsPaused: boolean };
  windowsOld: boolean;
  restartPending: boolean;
  startup: string[];
  ram: { usedBytes: number; totalBytes: number };
  cpu?: { percent: number; temp?: number };
  gpus: Array<{ name: string; temp: number; memUsedBytes: number; memTotalBytes: number }>;
  uptimeHours: number;
}
/** The task work folders' drive (core: inbox-runner.ts spaceStatus): free now, and what the cleanups freed. */
interface TaskSpace { freeBytes?: number; freedBytes: number; lastBytes?: number; lastAt?: string; waiting: boolean; cleanupPaused?: boolean }
interface Live { model?: string; gpuApps: Array<{ pid: number; name: string; bytes: number; own: boolean }> }
interface Bi { he: string; en: string }
/** How the last run ended (core: shutdown-info.ts) and the heavy-job gate (core: heavy-gate.ts). */
interface Shutdown { line?: Bi; windows: Array<{ id: number; at: string; meaning: Bi }> }
interface Heavy { running?: Bi & { since: number }; waiting: Bi[]; lowMemory?: Bi }
interface Item { level: "ok" | "warn" | "bad"; title: string; fix: string }



/** Where the phone keeps its readings (localStorage, this device). */
const SAMPLES = "kesher.phone.samples";
const phonePlugin = () => (window as unknown as { Capacitor?: { Plugins?: { KesherLlm?: { health?: () => Promise<PhoneReading> } } } }).Capacitor?.Plugins?.KesherLlm;

/** The phone rules in the interface's language. */
const phoneItems = (p: PhoneReading) => phoneRules(p, getLocale() === "he");

/** A used/total bar with its numbers. */
function Meter({ label, used, total, note }: { label: string; used: number; total: number; note: string }) {
  const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
  return (
    <div className="health-meter">
      <div className="row small"><strong className="grow" dir="auto">{label}</strong><span className="muted"><bdi>{note}</bdi></span></div>
      <div className={`health-bar${pct >= 95 ? " bad" : pct >= 90 ? " warn" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}><span style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/**
 * PC Health, with AI (docs/VISION.md): what to do first (fixed rules, and the chat model's plain-words list on
 * request), then the numbers: drives, memory, processor and cards, KesherAI's own folders, startup programs. Only
 * reads; every fix is a step the user takes. Works from the phone too (it shows the computer).
 */
export function HealthPage({ focus }: { focus?: "disk" } = {}) {
  const [data, setData] = useState<{ reading: Reading; items: Item[]; live?: Live; shutdown?: Shutdown; heavy?: Heavy; running?: HealthSnapshot["running"]; disk?: HealthSnapshot["disk"]; taskSpace?: TaskSpace } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Why the reading could not be loaded: shown in the page (with a retry), not as a passing toast. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [advice, setAdvice] = useState<string | null>(null);
  const [thinking, setThinking] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [phone, setPhone] = useState<PhoneReading | null>(null);
  const [samples, setSamples] = useState<PhoneSample[]>([]);
  const [appVersion, setAppVersion] = useState("");
  const [faults, setFaults] = useState<Array<{ at: string; kind: string; where: string; message: string }>>([]);
  /** kesherd (docs/KESHERD.md): one line, only when Settings › Computer turned the probe on. */
  const [kesherd, setKesherd] = useState<KesherdView | null>(null);
  /** How many times the page asked again while the computer measures folder sizes (stops after a minute or so). */
  const [again, setAgain] = useState(0);
  const read = (fresh = false) =>
    api<{ reading: Reading; items: Item[]; live?: Live; measuring?: boolean; refreshing?: boolean }>(`/api/pc-health?lang=${getLocale()}${fresh ? "&fresh=1" : ""}`)
      .then((d) => { setLoadError(null); setData(d); }, (e: Error) => setLoadError(e.message || "Error"));
  const load = (fresh = false) => {
    setBusy(true);
    setAgain(0);
    void read(fresh).finally(() => setBusy(false));
    void api<typeof faults>("/api/faults").then(setFaults, () => undefined);
    void api<NonNullable<typeof kesherd>>("/api/kesherd").then(setKesherd, () => undefined);
    // In the phone app: the phone's own health too (Android's APIs, through the app).
    // The phone app's own version (the Android app's updater knows it; nothing is shown in a browser).
    const updater = (window as unknown as { Capacitor?: { Plugins?: { KesherUpdater?: { check?: (o: { url: string }) => Promise<{ currentName?: string }> } } } }).Capacitor?.Plugins?.KesherUpdater;
    void updater?.check?.({ url: PHONE_VERSION_URL }).then((i) => setAppVersion(i.currentName ?? ""), () => undefined);
    void phonePlugin()?.health?.().then((p) => {
      setPhone(p);
      // Kept on the phone (this device only) for the charging habits over days.
      try {
        const kept = JSON.parse(localStorage.getItem(SAMPLES) ?? "[]") as PhoneSample[];
        const next = addSample(kept, { at: Date.now(), percent: p.batteryPercent, tempC: p.batteryTempC, charging: p.charging, wear: batteryWear(p) });
        localStorage.setItem(SAMPLES, JSON.stringify(next));
        setSamples(next);
      } catch {
        /* not kept this time */
      }
    }, () => undefined);
  };
  useEffect(() => {
    load();
  }, []);
  // The computer answered at once with the last reading: ask again while it measures; leaving the page stops this.
  const updating = !!(data as { refreshing?: boolean } | null)?.refreshing && again < 20;
  useEffect(() => {
    if (!updating) return;
    const t = setTimeout(() => void read().finally(() => setAgain((n) => n + 1)), 3_000);
    return () => clearTimeout(t);
  }, [updating, again]);
  const ask = () => {
    setThinking(true);
    void api<{ text: string }>("/api/pc-health/advice", { method: "POST", body: { lang: getLocale(), ...(phone ? { phone } : {}) } })
      .then((r) => setAdvice(r.text), (e: Error) => toast(e.message))
      .finally(() => setThinking(false));
  };
  const r = data?.reading;
  // The redesign (2026-11): one page in tabs (overview, storage and programs), a score on top, and in the phone app
  // a computer/phone switch: the same page for the phone's own health.
  const [device, setDevice] = useState<"pc" | "phone">("pc");
  const [tab, setTab] = useState<"overview" | "storage">("overview");
  const items = device === "phone" && phone ? phoneItems(phone) : (data?.items ?? []);
  const score = Math.max(0, 100 - items.filter((i) => i.level === "warn").length * 8 - items.filter((i) => i.level === "bad").length * 25);
  const todo = items.filter((i) => i.level !== "ok").length;
  return (
    <div className="page health-page">
      {reporting && <ReportDialog onClose={() => setReporting(false)} />}
      {fixing && <FixDialog onClose={() => setFixing(false)} onDone={() => load(true)} />}
      {phone && (
        <Segmented aria-label={L("איזה מכשיר", "Which device")} value={device} onChange={setDevice} options={[{ id: "pc", label: L("המחשב", "The computer") }, { id: "phone", label: L("הטלפון", "This phone") }]} />
      )}
      <div className="row">
        <h1 className="grow">{device === "phone" ? L("בריאות הטלפון", "Phone health") : L("בריאות המחשב", "PC Health")}</h1>
        <Button variant="primary" onClick={() => setFixing(true)}>{L("🛠 תקן לי", "🛠 Fix it for me")}</Button>
        <Button disabled={busy} onClick={() => load(true)}>{busy ? L("בודק…", "Checking…") : L("בדוק שוב", "Check again")}</Button>
      </div>
      {device === "pc" && (
        <a className="companion-lead-link" href="#/companion">{L("🛟 Companion: פותח, מתקן ומעדכן את KesherAI גם כשהוא סגור", "🛟 Companion: opens, repairs and updates KesherAI even when it is closed")}</a>
      )}
      <p className="muted">{L("מה חסר למחשב ומה לעשות. \"תקן לי\" עושה בעצמו את מה שבטוח, רק בדברים של KesherAI ורק אחרי שתאשר. כל השאר הם צעדים שאתה עושה.", "What the computer is short of and what to do. \"Fix it for me\" does the safe part itself, only with KesherAI's own things and only after you confirm; the rest are steps you take.")}</p>
      {(device === "phone" ? !!phone : !!data) && (
        <Card as="section" variant="card" className="health-score">
          <span className={`score-ring ${score >= 85 ? "good" : score >= 60 ? "warn" : "bad"}`} aria-hidden="true">{score}</span>
          <div className="stack">
            <strong>{todo === 0 ? L("הכל תקין", "All good") : todo === 1 ? L("דבר אחד שכדאי לעשות", "One thing worth doing") : L(`${todo} דברים שכדאי לעשות`, `${todo} things worth doing`)}</strong>
            <span className="muted small">{L(`ציון ${score} מתוך 100`, `Score ${score} of 100`)}</span>
          </div>
        </Card>
      )}
      {device === "pc" && (
        <nav className="tabs" role="tablist" aria-label={L("בריאות המחשב", "PC Health")}>
          <Button role="tab" aria-selected={tab === "overview"} className={tab === "overview" ? "on" : ""} onClick={() => setTab("overview")}>{L("סקירה", "Overview")}</Button>
          <Button role="tab" aria-selected={tab === "storage"} className={tab === "storage" ? "on" : ""} onClick={() => setTab("storage")}>{L("אחסון ותוכנות", "Storage and programs")}</Button>
        </nav>
      )}
      {device === "pc" && loadError && (
        <Card as="section" variant="card">
          <ErrorRetry what={L("לא הצלחתי לקרוא את בריאות המחשב", "Could not read the PC's health")} why={loadError} busy={busy} onRetry={() => load(true)} />
        </Card>
      )}
      {device === "pc" && !!(data as { unavailable?: string[] } | null)?.unavailable?.length && (
        <p className="muted small" role="status" dir="auto">{L("חלק מהנתונים לא זמינים כרגע (", "Some parts are not available right now (")}{(data as { unavailable?: string[] }).unavailable!.join(", ")}{L("); השאר מוצג.", "); the rest is shown.")}</p>
      )}
      {device === "pc" && r && updating && (
        <p className="row muted small health-measured" role="status" aria-live="polite" style={{ gap: "var(--sp-2)", flexWrap: "nowrap" }}>
          <span className="spinner" aria-hidden style={{ flex: "none" }} />
          <span style={{ minWidth: 0 }}>
            {(data as { measuring?: boolean }).measuring
              ? L("מודד את גודל התיקיות…", "Measuring folder sizes…")
              : L(`נמדד ב-${measuredAt(r.at)}. מודד שוב ברקע…`, `Measured at ${measuredAt(r.at)}. Measuring again in the background…`)}
          </span>
        </p>
      )}
      {device === "pc" && tab === "overview" && !data && !loadError && <Card as="section" variant="card"><LoadingRows what={L("את המחשב", "the computer")} /></Card>}
      {/* At a glance first (built for the phone): temperatures, memory, every drive, models loaded, what runs now. */}
      {device === "pc" && tab === "overview" && data && <HealthGlance data={data} onFix={() => setFixing(true)} />}
      {/* What's big on the system drive, and what grew fast (big-folders.ts on the PC). */}
      {device === "pc" && tab === "overview" && data && <DiskManager focus={focus === "disk"} />}
      {device === "pc" && tab === "overview" && data && <BigFoldersCard initial={data.disk} />}
      {device === "pc" && tab === "overview" && data && <AppMemoryCard />}
      {device === "pc" && tab === "overview" && data && <SlowRoutesCard />}
      {device === "pc" && tab === "overview" && data && <DataDriveSection />}
      {device === "pc" && tab === "overview" && data && <CheckpointsSection />}
      {device === "pc" && tab === "overview" && data && (
        <Card as="section" variant="card" className="stack">
          <h2>{L("מה לעשות", "What to do")}</h2>
          <ul className="health-items">
            {data.items.map((i, n) => (
              <li key={n} className={`health-item ${i.level}`}>
                <span className="health-dot" aria-label={i.level === "bad" ? L("דחוף", "Urgent") : i.level === "warn" ? L("כדאי", "Worth doing") : L("תקין", "Fine")} />
                <div className="stack"><strong dir="auto">{i.title}</strong><span className="muted small" dir="auto">{i.fix}</span></div>
              </li>
            ))}
          </ul>
          {advice === null ? (
            <Button style={{ alignSelf: "start" }} disabled={thinking} onClick={ask}>{thinking ? L("המודל כותב…", "The model is writing…") : L("✨ הסבר במילים פשוטות", "✨ Explain in plain words")}</Button>
          ) : (
            <div className="health-advice"><RichText text={advice} /></div>
          )}
        </Card>
      )}
      {device === "pc" && tab === "overview" && data && (data.shutdown?.line || data.shutdown?.windows.length || data.heavy?.running || data.heavy?.lowMemory) && (
        <Card as="section" variant="card" className="stack">
          <h2>{L("כיבוי ועבודות כבדות", "Shutdown and heavy jobs")}</h2>
          {data.shutdown?.line && <p className="small" dir="auto">{L(data.shutdown.line.he, data.shutdown.line.en)}</p>}
          {data.shutdown?.windows.map((e) => (
            <p key={`${e.id}${e.at}`} className="small muted" dir="auto"><bdi>{new Date(e.at).toLocaleString()}</bdi> · {L("Windows:", "Windows:")} {L(e.meaning.he, e.meaning.en)}</p>
          ))}
          {data.heavy?.lowMemory && <p className="small" role="status" dir="auto">{L(data.heavy.lowMemory.he, data.heavy.lowMemory.en)}{L(" — עבודות כבדות חדשות לא יתחילו", " — new heavy jobs will not start")}</p>}
          {data.heavy?.running && <p className="small" role="status" dir="auto">{L("רץ עכשיו:", "Running now:")} {L(data.heavy.running.he, data.heavy.running.en)}</p>}
          {data.heavy?.waiting.map((w, n) => <p key={n} className="small muted" dir="auto">{L("ממתין ל:", "Waiting for:")} {L(data.heavy!.running?.he ?? "", data.heavy!.running?.en ?? "")} → {L(w.he, w.en)}</p>)}
        </Card>
      )}
      {device === "pc" && tab === "overview" && data?.live && (data.live.model || data.live.gpuApps.length > 0) && (
        <Card as="section" variant="card" className="stack">
          <h2>{L("מודל וכרטיס המסך עכשיו", "Model and graphics card now")}</h2>
          {data.live.model && <p className="small">{L("מודל בזיכרון:", "Model in memory:")} <bdi dir="ltr">{data.live.model}</bdi></p>}
          <ul className="health-folders">
            {data.live.gpuApps.map((a) => (
              <li key={a.pid} className="row small"><span className="grow" dir="ltr">{a.name}{a.own ? " · KesherAI" : ""}</span><span dir="ltr">{a.bytes >= GB ? `${gb(a.bytes)} GB` : `${Math.round(a.bytes / 1024 ** 2)} MB`}</span></li>
            ))}
          </ul>
          {/* The same "Fix it for me" as on the computer: it lists what is safe and asks before doing anything. */}
          <Button style={{ alignSelf: "start" }} onClick={() => setFixing(true)}>{L("שחרר זיכרון…", "Free memory…")}</Button>
        </Card>
      )}
      {device === "pc" && tab === "overview" && data && <><ProcessorCard /><CpuModelsCard /><FastModelCard /></>}
      {device === "pc" && tab === "storage" && <StorageSection />}
      {device === "phone" && phone && (
        <Card as="section" variant="card" className="stack">
          <div className="row wrap">
            <h2 className="grow">{L(`הטלפון${phone.model ? ` (${phone.model})` : ""}`, `This phone${phone.model ? ` (${phone.model})` : ""}`)}</h2>
            {/* Apps and games, cleaning and memory live on the phone's own page (they work without the computer too). */}
            {appHome() && <a className="button" href={`${appHome()!.replace(/\/$/, "")}/local.html?tab=health`}>{L("אפליקציות וניקוי", "Apps and cleaning")}</a>}
          </div>
          <ul className="health-items">
            {phoneItems(phone).map((i, k) => (
              <li key={k} className={`health-item ${i.level}`}>
                <span className="health-dot" />
                <div className="stack"><strong dir="auto">{i.title}</strong><span className="muted small" dir="auto">{i.fix}</span></div>
              </li>
            ))}
          </ul>
          {phone.storageTotal ? <Meter label={L("אחסון", "Storage")} used={phone.storageTotal - (phone.storageFree ?? 0)} total={phone.storageTotal} note={L(`\u2066${gb(phone.storageFree ?? 0)} GB\u2069 פנויים`, `${gb(phone.storageFree ?? 0)} GB free`)} /> : null}
          {phone.ramTotal ? <Meter label={L("זיכרון", "Memory")} used={phone.ramTotal - (phone.ramFree ?? 0)} total={phone.ramTotal} note={`${gb(phone.ramTotal - (phone.ramFree ?? 0))} / ${gb(phone.ramTotal)} GB`} /> : null}
          {phone.batteryPercent !== undefined && phone.batteryPercent >= 0 && <p className="small">{L(`סוללה: \u2066${phone.batteryPercent}%\u2069${phone.charging ? " (בטעינה)" : ""} · \u2066${phone.batteryTempC}°C\u2069`, `Battery: ${phone.batteryPercent}%${phone.charging ? " (charging)" : ""} · ${phone.batteryTempC}°C`)}</p>}
          <PhoneNumbers p={phone} appVersion={appVersion} />
          <PhoneHabits list={samples} />
        </Card>
      )}
      {device === "pc" && tab === "overview" && r && (
        <>
          <Card as="section" variant="card" className="stack">
            <h2>{L("מקום בכוננים", "Drive space")}</h2>
            {r.drives.map((d) => <Meter key={d.name} label={d.name} used={d.totalBytes - d.freeBytes} total={d.totalBytes} note={L(`\u2066${gb(d.freeBytes)} GB\u2069 פנויים מתוך \u2066${gb(d.totalBytes)} GB\u2069`, `${gb(d.freeBytes)} GB free of ${gb(d.totalBytes)}`)} />)}
            {data?.taskSpace && (
              <p className="muted small" data-testid="task-space">
                {L("תיקיות המשימות: ", "Task work folders: ")}
                {data.taskSpace.freeBytes !== undefined ? L(`\u2066${gb(data.taskSpace.freeBytes)} GB\u2069 פנויים בכונן · `, `${gb(data.taskSpace.freeBytes)} GB free on their drive · `) : ""}
                {data.taskSpace.lastAt
                  ? L(`הניקוי פינה \u2066${gb(data.taskSpace.freedBytes)} GB\u2069 (אחרון: \u2066${gb(data.taskSpace.lastBytes ?? 0)} GB\u2069, \u2066${new Date(data.taskSpace.lastAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}\u2069)`, `cleanup freed ${gb(data.taskSpace.freedBytes)} GB (last: ${gb(data.taskSpace.lastBytes ?? 0)} GB, ${new Date(data.taskSpace.lastAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })})`)
                  : L("הניקוי לא פינה מקום מאז ההפעלה", "the cleanup has freed nothing since the start")}
                {data.taskSpace.waiting ? L(" · משימות ממתינות למקום", " · tasks are waiting for space") : ""}
                {data.taskSpace.cleanupPaused ? <strong> {L("· הניקוי בהשהיה אחרי תקלה בכונן, ויחזור לבד", "· cleanup paused after a drive error, resumes by itself")}</strong> : null}
              </p>
            )}
            {r.temp && <p className="muted small">{L(`קבצים זמניים: \u2066${gb(r.temp.bytes)} GB${r.temp.partial ? "+" : ""}\u2069`, `Temporary files: ${gb(r.temp.bytes)} GB${r.temp.partial ? "+" : ""}`)}{r.windowsOld ? L(" · Windows.old קיים", " · Windows.old is there") : ""}</p>}
            {r.janitor && (
              <p className="muted small">
                {r.janitor.lastAt
                  ? L(`הניקוי האוטומטי פינה \u2066${gb(r.janitor.totalBytes)} GB\u2069 (אחרון: \u2066${gb(r.janitor.lastBytes)} GB\u2069)`, `Auto-clean freed ${gb(r.janitor.totalBytes)} GB (last: ${gb(r.janitor.lastBytes)} GB)`)
                  : L("הניקוי האוטומטי טרם רץ", "Auto-clean has not run yet")}
                {r.janitor.stuck ? L(` · ${r.janitor.stuck} נעולים, ינוסו שוב`, ` · ${r.janitor.stuck} locked, will retry`) : ""}
                {r.janitor.agentsPaused ? L(" · הסוכנים מושהים: הדיסק כמעט מלא", " · agents paused: the drive is almost full") : ""}
              </p>
            )}
          </Card>
          <Card as="section" variant="card" className="stack">
            <h2>{L("זיכרון, מעבד וכרטיסים", "Memory, processor and cards")}</h2>
            <Meter label={L("זיכרון (RAM)", "Memory (RAM)")} used={r.ram.usedBytes} total={r.ram.totalBytes} note={`${gb(r.ram.usedBytes)} / ${gb(r.ram.totalBytes)} GB`} />
            {r.cpu && <p className="small">{L(`מעבד: \u2066${r.cpu.percent}%\u2069`, `Processor: ${r.cpu.percent}%`)}{r.cpu.temp !== undefined ? ` · ${r.cpu.temp}°C` : ""}</p>}
            {r.gpus.map((g, i) => <Meter key={i} label={`${g.name} · ${g.temp}°C`} used={g.memUsedBytes} total={g.memTotalBytes} note={L(`זיכרון \u2066${gb(g.memUsedBytes)} / ${gb(g.memTotalBytes)} GB\u2069`, `Memory ${gb(g.memUsedBytes)} / ${gb(g.memTotalBytes)} GB`)} />)}
            <p className="muted small">{L(`פועל ${r.uptimeHours} שעות מאז ההפעלה האחרונה`, `Up ${r.uptimeHours} hours since the last restart`)}{r.restartPending ? L(" · עדכון מחכה להפעלה מחדש", " · an update waits for a restart") : ""}</p>
          </Card>
          <EngineDiagnosticsCard />
          {r.kesher.length > 0 && (
            <Card as="section" variant="card" className="stack">
              <h2>{L("התיקיות של KesherAI", "KesherAI's folders")}</h2>
              <ul className="health-folders">{r.kesher.map((f) => <li key={f.name} className="row small"><span className="grow" dir="ltr">{f.name}</span><span dir="ltr">{gb(f.bytes)} GB{f.partial ? "+" : ""}</span></li>)}</ul>
            </Card>
          )}
          {faults.length > 0 && (
            <Card as="details" variant="card">
              <summary>{L(`תקלות אחרונות של KesherAI (${faults.length})`, `KesherAI's recent faults (${faults.length})`)}</summary>
              <ul className="health-folders">{faults.map((f, i) => <li key={i} className="small" dir="auto"><span className="muted">{new Date(f.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} · {f.where}</span><br />{f.message}</li>)}</ul>
              <Button style={{ alignSelf: "start" }} onClick={() => setReporting(true)}>{L("📮 דווח למפתחים", "📮 Report to the developers")}</Button>
              <p className="muted small">{L("בצ'אט שנכשל יש כפתור \"🔎 חקור\", והמודל יכול לבדוק את התקלות האלה בעצמו.", "A chat that failed has a \"🔎 Investigate\" button; the model can look into these faults itself.")}</p>
            </Card>
          )}
          {kesherd?.enabled && <Card as="p" variant="card" className="small" dir="ltr" role="status" data-testid="kesherd-line">{kesherdLineText(kesherd, L)}</Card>}
          {r.startup.length > 0 && (
            <Card as="details" variant="card">
              <summary>{L(`${r.startup.length} תוכנות שעולות עם המחשב`, `${r.startup.length} programs start with the computer`)}</summary>
              <ul className="health-folders">{r.startup.map((n) => <li key={n} className="small" dir="auto">{n}</li>)}</ul>
              <p className="muted small">{L("לכבות: מנהל המשימות ← אפליקציות הפעלה.", "To turn off: Task Manager → Startup apps.")}</p>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

/** The phone's battery and system numbers (what Samsung's and Pixel's battery pages show). */
function PhoneNumbers({ p, appVersion }: { p: PhoneReading; appVersion: string }) {
  const net = phoneNetwork((navigator as unknown as { connection?: ConnectionLike }).connection, navigator.onLine);
  const kinds = { wifi: "Wi-Fi", cellular: L("רשת סלולרית", "Mobile data"), ethernet: L("כבל", "Wired"), offline: L("אין רשת", "Offline"), unknown: L("לא ידוע", "Unknown") };
  const wear = batteryWear(p);
  const age = patchAgeDays(p.securityPatch);
  const thermal = [L("רגיל", "normal"), L("קל", "light"), L("בינוני", "moderate"), L("חמור", "severe"), L("קריטי", "critical"), L("חירום", "emergency"), L("כיבוי", "shutdown")];
  const rows: Array<[string, string]> = [
    ...(wear !== undefined ? [[L("קיבולת הסוללה", "Battery capacity"), `${wear}% (${p.batteryNowFullMah} / ${p.batteryDesignMah} mAh)`] as [string, string]] : []),
    ...(p.batteryCycles !== undefined ? [[L("מחזורי טעינה", "Charge cycles"), String(p.batteryCycles)] as [string, string]] : []),
    ...(p.batteryVoltageMv ? [[L("מתח", "Voltage"), `${(p.batteryVoltageMv / 1000).toFixed(2)} V`] as [string, string]] : []),
    ...(p.thermal !== undefined ? [[L("חום הטלפון", "Phone heat"), thermal[p.thermal] ?? String(p.thermal)] as [string, string]] : []),
    ...(p.powerSave !== undefined ? [[L("חיסכון בסוללה", "Battery saver"), p.powerSave ? L("פועל", "on") : L("כבוי", "off")] as [string, string]] : []),
    ...(p.uptimeHours !== undefined ? [[L("מאז הפעלה מחדש", "Since restart"), p.uptimeHours >= 48 ? L(`${Math.floor(p.uptimeHours / 24)} ימים`, `${Math.floor(p.uptimeHours / 24)} days`) : L(`${p.uptimeHours} שעות`, `${p.uptimeHours} hours`)] as [string, string]] : []),
    ...(p.securityPatch ? [[L("עדכון אבטחה", "Security update"), `${p.securityPatch}${age !== undefined ? L(` (לפני ${age} ימים)`, ` (${age} days ago)`) : ""}`] as [string, string]] : []),
    ...(p.android ? [["Android", p.android] as [string, string]] : []),
    [L("רשת", "Network"), `${kinds[net.kind]}${net.speed ? ` · ${net.speed}` : ""}${net.saveData ? L(" · חיסכון בנתונים", " · data saver") : ""}`],
    ...(appVersion ? [[L("גרסת האפליקציה", "App version"), appVersion] as [string, string]] : []),
  ];
  if (!rows.length) return null;
  return (
    <dl className="phone-numbers small">
      {rows.map(([k, v]) => (
        <div key={k} className="row"><dt className="muted grow">{k}</dt><dd dir="ltr">{v}</dd></div>
      ))}
    </dl>
  );
}

/** The charging habits from the readings kept on this phone (as AccuBattery's), once there are a few. */
function PhoneHabits({ list }: { list: PhoneSample[] }) {
  const h = chargingHabits(list);
  if (h.samples < 4) return <EmptyState icon="chart" text={L("הרגלי הטעינה יופיעו אחרי כמה פתיחות של הדף בימים שונים.", "Charging habits appear after a few visits to this page on different days.")} />;
  const pct = (n: number) => (h.chargingSamples ? Math.round((n / h.chargingSamples) * 100) : 0);
  return (
    <div className="stack small">
      <strong>{L("הרגלי טעינה", "Charging habits")}</strong>
      <span className="muted">
        {L(`מתוך ${h.samples} קריאות, ${h.chargingSamples} בזמן טעינה`, `Of ${h.samples} readings, ${h.chargingSamples} while charging`)}
        {h.chargingSamples ? L(` · ${pct(h.hotCharging)}% מהן בחום (38°C ומעלה) · ${pct(h.nearFull)}% מעל 95%`, ` · ${pct(h.hotCharging)}% of them warm (38°C+) · ${pct(h.nearFull)}% above 95%`) : ""}
        {h.maxTempC !== undefined ? L(` · הכי חם: ${h.maxTempC}°C`, ` · hottest: ${h.maxTempC}°C`) : ""}
        {h.wearFrom !== undefined && h.wearTo !== undefined ? L(` · קיבולת: ${h.wearFrom}% ← ${h.wearTo}%`, ` · capacity: ${h.wearFrom}% → ${h.wearTo}%`) : ""}
      </span>
      {h.chargingSamples > 0 && pct(h.hotCharging) + pct(h.nearFull) >= 60 && <span>{L("טעינה בחום או עד הסוף שוחקת את הסוללה הכי מהר: טעינה עד 85% בלי כיסוי עוזרת.", "Charging warm or to full wears the battery fastest: charging to 85% without a case helps.")}</span>}
    </div>
  );
}
