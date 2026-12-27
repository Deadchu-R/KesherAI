import { categoryStyle } from "../category-hue";
import { GpuCheck } from "../GpuCheck";
import { loadReasonText, type LoadReason } from "../load-reason";
import { ComfyOnlyKind, ModelKindCard } from "../ModelKinds";
import { ComfySection } from "../ComfySection";
import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { BUILT_IN_CATEGORIES, VISION_CATEGORY, pickSetup, type ResourceLevel } from "@kesher/shared";
import { VisionModelsSection } from "../settings/VisionModelsSection";
import { api } from "../api";
import { getLocale, t, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
import { EstimateDetails, RatingBadge, type Estimate } from "../Estimate";
import { toast } from "../library";
import { HubBrowser } from "../HubBrowser";
import { DownloadBar, useDownloads } from "../Downloads";
import { Select } from "../ui/Select";
import { ChatsAtOnce } from "../ChatsAtOnce";
import { TaskPicksCard } from "../TaskPicksCard";
import { DebateCard } from "../DebateCard";
import { EffortCard } from "../EffortCard";
import { CalibrateButton, FitButton } from "../FitPreview";
import { LoadSettingsButton } from "../ModelLoadSettings";
import { MoeTuneLine } from "../MoeTune";
import { HarnessButton } from "../ModelHarness";
import { ModelFolders } from "../ModelFolders";
import { RouterModelCard } from "../settings/AutoModelSection";
import { standbyText, useStandby } from "../standby";
import { Segmented } from "../ui/Segmented";
import { ModelSuggestions, type Suggested } from "./ModelSuggestions";
import "./models-wide.css";
import { Button } from "../ui/Button";

/** The catalog with its Download buttons; also the chat's card, so it is its own chunk. */
const MoeCatalogCard = lazy(() => import("../MoeCatalog").then((m) => ({ default: m.MoeCatalogCard })));

interface Recommended extends Suggested {
  /** Which app's folder the copy on this computer is in (LM Studio, Ollama…), when not KesherAI's. */
  foundIn?: string;
}
interface EngineStatus {
  installed: boolean; version?: string; running: boolean; modelPath?: string; log: string[];
  /** Why the loaded model was loaded (load-reason.ts). */
  loadedFor?: LoadReason;
  job?: { phase: string; message: string };
  parallel?: number;
  runningParallel?: number;
  promptTps?: number;
  slotTokens?: number;
  mtpDraft?: number;
  lookup?: boolean;
  ramCache?: boolean;
}

/** A newer llama.cpp: shown with an Update button (it downloads only when pressed). */
function EngineUpdate({ onStarted }: { onStarted: (s: EngineStatus) => void }) {
  const [u, setU] = useState<{ installed: string | null; latest: string; newer: boolean } | null>(null);
  useEffect(() => {
    void api<{ installed: string | null; latest: string; newer: boolean }>("/api/engines/llamacpp/update").then(setU, () => undefined);
  }, []);
  if (!u?.newer) return null;
  return (
    <p className="muted small">
      {t("engineUpdate", { from: u.installed ?? "", to: u.latest })}{" "}
      <button type="button" className="as-link" onClick={() => void api<EngineStatus>("/api/engines/llamacpp/update", { method: "POST" }).then((s) => { onStarted(s); setU(null); })}>{t("engineUpdateNow")}</button>
    </p>
  );
}

/** "Start here": the built-in engine and one-click models. */
function StartHere({ onChange, code, wide }: { onChange: () => void; code?: boolean; wide: boolean }) {
  const [models, setModels] = useState<Recommended[]>([]);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const standby = useStandby();
  const [error, setError] = useState("");
  const load = () => {
    void api<Recommended[]>("/api/models/recommended").then(setModels).catch(() => undefined);
    void api<EngineStatus>("/api/engines/llamacpp").then(setEngine).catch(() => undefined);
  };
  const done = useDownloads().filter((j) => j.status === "done").length;
  useEffect(load, [done]);
  const busy = !!engine?.job && engine.job.phase !== "error";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      void api<EngineStatus>("/api/engines/llamacpp").then((s) => {
        setEngine(s);
        if (!s.job || s.job.phase === "error") {
          load();
          onChange();
        }
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const run = async (id: string) => {
    setError("");
    try {
      setEngine(await api<EngineStatus>(`/api/models/recommended/${id}/run`, { method: "POST" }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const modelName = engine?.modelPath?.split(/[\\/]/).pop();
  const progress = (
    <>
      {engine?.job && (
        <p className={engine.job.phase === "error" ? "error" : "muted"}>
          {engine.job.message}
          {engine.job.phase === "downloading-model" && /^Downloading/.test(engine.job.message) && (
            <> <button type="button" className="as-link" onClick={() => void api<EngineStatus>("/api/models/setup/skip", { method: "POST" }).then(setEngine, (e: Error) => setError(e.message))}>{t("skipForNow")}</button></>
          )}
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );

  const everything = (
    <>
    <SetUpForMe models={models} busy={busy} onStarted={(s) => { setEngine(s); setError(""); }} onError={setError} />
    <section className="card stack">
      <h2>{t("startHere")}</h2>
      <div className="row engine-row">
        <strong>{t("engine")}</strong>
        <span className="muted">{engine?.installed ? t("engineInstalled", { version: engine.version ?? "" }) : t("engineNotInstalled")}</span>
        {engine?.running && modelName && <span className="pill good">{t("running", { model: modelName })}</span>}
        {standby && <span className="pill play-standby-note" role="status">🎮 {standbyText(standby)}</span>}
        {engine?.running && (
          <Button type="button" onClick={() => void api<EngineStatus>("/api/engines/llamacpp/stop", { method: "POST" }).then(setEngine)}>{t("stopEngine")}</Button>
        )}
        {!engine?.installed && !busy && (
          <Button type="button" onClick={() => void api<EngineStatus>("/api/engines/llamacpp/install", { method: "POST" }).then(setEngine)}>{t("installEngine")}</Button>
        )}
        {engine?.installed && <ChatsAtOnce />}
        {engine?.installed && (
          <label className="row parallel-pick" title={L("מודלים עם ראש MTP (כמו Qwen3.8) מנחשים כמה מילים קדימה, והמודל בודק אותן: כותב מהר יותר, אבל לוקח קצת זיכרון מהשיחה. פחות ניחושים = פחות זיכרון.", "Models with an MTP head (like Qwen3.8) guess a few words ahead and the model checks them: it writes faster, but takes some memory from the chat. Fewer guesses = less memory.")}>
            <span className="muted small">{L("ניחוש קדימה (MTP)", "Guess ahead (MTP)")}</span>
            <Select
              value={engine.mtpDraft === undefined ? "auto" : String(engine.mtpDraft)}
              onChange={(e) => void api<EngineStatus>("/api/engines/llamacpp/settings", { method: "PUT", body: { mtpDraft: e.target.value === "auto" ? null : Number(e.target.value) } }).then(setEngine, (err: Error) => setError(err.message))}
            >
              <option value="auto">{L("אוטומטי (2)", "Automatic (2)")}</option>
              {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              <option value="0">{L("כבוי", "Off")}</option>
            </Select>
          </label>
        )}
        {engine?.installed && (
          <label className="row parallel-pick" title={L("השרת מנחש את המילים הבאות מתוך טקסט שכבר הופיע בשיחה והמודל בודק אותן: מהיר יותר בקוד ובטקסט שחוזר על עצמו, בלי זיכרון נוסף. פועל רק במנועים חדשים, ולא כשהמודל כבר מנחש (MTP) או רואה תמונות.", "The server guesses the next words from text that already appeared in the chat and the model checks them: faster on code and repetitive text, no extra memory. Only on newer engines, and not when the model already guesses (MTP) or sees pictures.")}>
            <input
              type="checkbox"
              checked={engine.lookup !== false}
              onChange={(e) => void api<EngineStatus>("/api/engines/llamacpp/settings", { method: "PUT", body: { lookup: e.target.checked } }).then(setEngine, (err: Error) => setError(err.message))}
            />
            <span className="muted small">{L("האץ עם פענוח-חיפוש", "Speed up with lookup decoding")}</span>
          </label>
        )}
        {engine?.installed && (
          <label className="row parallel-pick" title={L("ההנחיות של שיחות שעזבו את המנוע (שיחה אחרת, עבודה עצמית, עוזר) נשמרות בזיכרון ה-RAM של המחשב, וכשחוזרים אליהן הן נקראות משם במקום להיקרא מחדש. במחשב עם 64GB ומעלה: עד 20GB. כבוי: בלי מטמון כזה בכלל.", "Prompts of chats that left the engine (another chat, self-work, a helper) are kept in the computer's RAM, so coming back to one reads it from there instead of processing it again. On a computer with 64 GB or more: up to 20 GB. Off: no such cache at all.")}>
            <input
              type="checkbox"
              checked={engine.ramCache !== false}
              onChange={(e) => void api<EngineStatus>("/api/engines/llamacpp/settings", { method: "PUT", body: { ramCache: e.target.checked } }).then(setEngine, (err: Error) => setError(err.message))}
            />
            <span className="muted small">{L("שמור הנחיות של שיחות ב-RAM", "Keep chats' prompts in RAM")}</span>
          </label>
        )}
      </div>
      {engine?.installed && <EngineUpdate onStarted={setEngine} />}
      {engine?.running && engine.promptTps !== undefined && engine.promptTps < 100 && <p className="error small">{t("engineSlowPrompt", { tps: engine.promptTps })}</p>}
      {engine?.running && engine.runningParallel !== undefined && engine.parallel !== undefined && engine.runningParallel < engine.parallel && <p className="muted small">{t("parallelFellBack")}</p>}
      {!wide && progress}
      <div className="rec-grid">
        {models.filter((m) => !code || m.goodForCode).map((m) => (
          <div key={m.id} className="card rec">
            <div className="row">
              <strong className="grow">{m.name}</strong>
              <span className="muted mono" dir="ltr">{m.sizeGb} GB</span>
            </div>
            <p className="muted">{m.note[getLocale()] ?? m.note.en}</p>
            <div className="row">{m.goodForCode && <span className="pill">{t("goodForCode")}</span>}</div>
            <EstimateDetails e={m.estimate} />
            <Button type="button" className={m.estimate.rating === "too-big" ? "" : "primary"} disabled={busy} onClick={() => void run(m.id)}>
              {m.downloaded ? t("run") : t("downloadAndRun")}
            </Button>
            {!m.downloaded && <DownloadBar repo={m.repo} />}
          </div>
        ))}
      </div>
      <p className="muted">{t("estimateNote")}</p>
    </section>
    </>
  );
  if (!wide) return everything;
  // The board shows only the two suggestions; the rest (set up for me, the engine, every model) stays one tap away.
  return (
    <>
      <ModelSuggestions models={models} code={!!code} busy={busy} onRun={(id) => void run(id)} />
      {progress}
      <details className="models-more">
        <summary>{L("הגדר בשבילי, המנוע וכל המודלים", "Set up for me, the engine and all models")}</summary>
        <div className="stack">{everything}</div>
      </details>
    </>
  );
}

/** "Measure speed": how fast this model writes on this computer, kept and shown next to it. */
function BenchButton({ path, onDone }: { path: string; onDone: () => void }) {
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  return (
    <Button
      type="button"
      disabled={state === "busy"}
      title={t("benchHint")}
      onClick={() => {
        setState("busy");
        void api<{ tps: number; right?: number; of?: number }>("/api/models/benchmark", { method: "POST", body: { modelPath: path } }).then(
          (r) => { setState(`${t("benchResult", { tps: r.tps })}${r.of ? L(` · ${r.right} מתוך ${r.of} נכון`, ` · ${r.right} of ${r.of} right`) : ""}`); onDone(); },
          (e: Error) => { setState("idle"); toast(e.message); },
        );
      }}
    >
      {state === "busy" ? t("benchRunning") : state === "idle" ? t("bench") : state}
    </Button>
  );
}

const LEVELS: ResourceLevel[] = ["conservative", "balanced", "extreme"];

/**
 * "Set it up for me": pick how much of the computer to use, and KesherAI
 * chooses the models, downloads them and loads the chat one.
 */
function SetUpForMe(props: { models: Recommended[]; busy: boolean; onStarted: (s: EngineStatus) => void; onError: (m: string) => void }) {
  const [level, setLevel] = useState<ResourceLevel>("balanced");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [extras, setExtras] = useState<{ speech: boolean; meaning: boolean; image: boolean; video: boolean }>({ speech: false, meaning: false, image: false, video: false });
  const rated = props.models.map((m) => ({ ...m, rating: m.estimate.rating }));
  const picks = pickSetup(rated, level);
  useEffect(() => {
    setChecked(new Set([picks.chat, picks.code].filter((x): x is string => !!x)));
  }, [level, props.models.length]);
  if (!props.models.length) return null;
  const roles = new Map<string, string>([
    ...(picks.chat ? [[picks.chat, t("roleChat")] as [string, string]] : []),
    ...(picks.code ? [[picks.code, t("roleCode")] as [string, string]] : []),
  ]);
  const shown = props.models.filter((m) => roles.has(m.id) || checked.has(m.id));
  const total = props.models.filter((m) => checked.has(m.id) && !m.downloaded).reduce((n, m) => n + m.sizeGb, 0);
  const order = [picks.chat, picks.code, ...checked].filter((x, i, a): x is string => !!x && checked.has(x) && a.indexOf(x) === i);
  const start = async () => {
    try {
      // Speech to text and search by meaning download in the background too (see the downloads circle).
      if (extras.speech) await api("/api/speech/stt/setup", { method: "POST" });
      if (extras.meaning) await api("/api/knowledge/semantic/setup", { method: "POST" });
      // Pictures and video: the model that fits this computer, with its extra files.
      for (const kind of ["image", "video"] as const) {
        if (!extras[kind]) continue;
        const r = await api<{ ready: boolean; message?: string }>(`/api/models/setup/media/${kind}`, { method: "POST" });
        toast(r.ready ? t(kind === "image" ? "setupImageReady" : "setupVideoReady") : t(kind === "image" ? "setupImageStarted" : "setupVideoStarted"));
      }
      if (order.length) props.onStarted(await api<EngineStatus>("/api/models/setup", { method: "POST", body: { ids: order } }));
    } catch (e) {
      props.onError((e as Error).message);
    }
  };
  return (
    <section className="card stack setup">
      <div className="row">
        <div className="grow">
          <h2>{t("setupTitle")}</h2>
          <p className="muted">{t("setupHint")}</p>
        </div>
        <Button variant="primary" type="button" disabled={props.busy || (!order.length && !extras.speech && !extras.meaning && !extras.image && !extras.video)} onClick={() => void start()}>{t("setupStart")}</Button>
      </div>
      <div className="row">
        <strong className="grow">{t("resourceUse")}</strong>
        <div className="segmented" role="radiogroup" aria-label={t("resourceUse")}>
          {LEVELS.map((l) => (
            <Button key={l} type="button" role="radio" aria-checked={level === l} className={level === l ? "on" : ""} onClick={() => setLevel(l)}>
              {t(`level-${l}`)}
            </Button>
          ))}
        </div>
      </div>
      <p className="muted">{t(`levelHint-${level}`)}</p>
      <div className="list">
        {shown.map((m) => (
          <label key={m.id} className="row check">
            <input type="checkbox" checked={checked.has(m.id)} onChange={(e) => {
              const next = new Set(checked);
              if (e.target.checked) next.add(m.id); else next.delete(m.id);
              setChecked(next);
            }} />
            <span className="grow"><strong>{m.name}</strong> <span className="muted">· {roles.get(m.id) ?? ""}</span></span>
            <RatingBadge e={m.estimate} />
            <span className="muted mono" dir="ltr">{m.downloaded ? (m.foundIn && m.foundIn !== "KesherAI" ? t("foundIn", { app: m.foundIn }) : t("downloaded")) : `${m.sizeGb} GB`}</span>
          </label>
        ))}
        {!shown.length && <p className="muted">{t("setupNothingFits")}</p>}
        <label className="row check">
          <input type="checkbox" checked={extras.speech} onChange={(e) => setExtras({ ...extras, speech: e.target.checked })} />
          <span className="grow"><strong>{t("setupSpeech")}</strong> <span className="muted">· {t("setupSpeechHint")}</span></span>
        </label>
        <label className="row check">
          <input type="checkbox" checked={extras.meaning} onChange={(e) => setExtras({ ...extras, meaning: e.target.checked })} />
          <span className="grow"><strong>{t("setupMeaning")}</strong> <span className="muted">· {t("setupMeaningHint")}</span></span>
          <span className="muted mono" dir="ltr">0.64 GB</span>
        </label>
        <label className="row check">
          <input type="checkbox" checked={extras.image} onChange={(e) => setExtras({ ...extras, image: e.target.checked })} />
          <span className="grow"><strong>{t("setupImage")}</strong> <span className="muted">· {t("setupImageHint")}</span></span>
          <span className="muted mono" dir="ltr">7–20 GB</span>
        </label>
        <label className="row check">
          <input type="checkbox" checked={extras.video} onChange={(e) => setExtras({ ...extras, video: e.target.checked })} />
          <span className="grow"><strong>{t("setupVideo")}</strong> <span className="muted">· {t("setupVideoHint")}</span></span>
          <span className="muted mono" dir="ltr">~10 GB</span>
        </label>
      </div>
      <p className="muted" dir="auto">{t("setupTotal", { gb: total.toFixed(1) })}</p>
      <p className="muted">{t("setupLater")}</p>
    </section>
  );
}

interface LocalFile { path: string; name: string; size: number; source?: string; gguf?: boolean; estimate?: Estimate; measured?: { tps: number; n: number }; /** A model in several files: how many of them are here. */ parts?: { have: number; of: number } }
interface Hardware { ramTotal: number; ramFree?: number; gpus: Array<{ name: string; vramTotal: number; vramFree?: number }>; unifiedMemory: boolean }

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/** The width from which this page is laid out for a computer (models-wide.css). */
const WIDE = "(min-width: 761px)";

/** Search Hugging Face, download any file, and load downloaded GGUF files. */
export function ModelsPage() {
  // On a wide screen the installed files come before the suggestions (the board's order). They are placed there in
  // the page itself, not by CSS `order`, so Tab goes through them in the order they are seen.
  const [wide, setWide] = useState(() => typeof matchMedia === "function" && matchMedia(WIDE).matches);
  useEffect(() => {
    const media = typeof matchMedia === "function" ? matchMedia(WIDE) : undefined;
    const on = () => setWide(!!media?.matches);
    media?.addEventListener("change", on);
    return () => media?.removeEventListener("change", on);
  }, []);
  const [local, setLocal] = useState<LocalFile[]>([]);
  const downloads = useDownloads();
  const [hw, setHw] = useState<Hardware | null>(null);
  const [error, setError] = useState("");

  const refreshLocal = () => void api<LocalFile[]>("/api/models/local").then(setLocal).catch(() => undefined);
  const [disk, setDisk] = useState<{ freeGb?: number; totalGb?: number } | null>(null);
  /** Vision for a model: its repository's mmproj, downloaded beside it after a yes (the engine loads it with the model). */
  const addVision = async (f: { path: string; name: string }) => {
    try {
      const v = await api<{ has: boolean; offer?: { name: string; size: number } }>(`/api/models/vision?path=${encodeURIComponent(f.path)}`);
      if (v.has) return toast(L("למודל הזה כבר יש ראייה: הוא רואה תמונות כשהוא טעון.", "This model already has vision: it sees pictures when loaded."));
      if (!v.offer) return toast(L("למאגר של המודל הזה אין קובץ ראייה (mmproj): הוא לא יכול לראות תמונות.", "This model's repository has no vision file (mmproj): it cannot see pictures."));
      if (!confirm(L(`להוריד ${v.offer.name} (${gb(v.offer.size)}) כדי שהמודל יראה תמונות? אחרי ההורדה טענו את המודל מחדש.`, `Download ${v.offer.name} (${gb(v.offer.size)}) so the model sees pictures? Load the model again after the download.`))) return;
      await api("/api/models/vision", { method: "POST", body: { path: f.path } });
      toast(L("ההורדה התחילה (בעיגול ההורדות).", "The download started (in the downloads circle)."));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const refreshDisk = () => void api<{ freeGb?: number; totalGb?: number }>("/api/disk").then(setDisk, () => setDisk(null));
  const removeModel = async (f: LocalFile) => {
    if (!confirm(L(`למחוק את ${f.name} (${gb(f.size)})? הקובץ יימחק מהדיסק לצמיתות.`, `Delete ${f.name} (${gb(f.size)})? The file is removed from the disk for good.`))) return;
    try {
      await api("/api/models/delete", { method: "POST", body: { path: f.path } });
      toast(L(`נמחק. התפנו ${gb(f.size)}.`, `Deleted. ${gb(f.size)} freed.`));
      refreshLocal();
      refreshDisk();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  useEffect(() => {
    refreshLocal();
    api<Hardware>("/api/hardware").then(setHw).catch(() => undefined);
  }, []);
  // Refresh the local list when a download finishes.
  const doneCount = downloads.filter((j) => j.status === "done").length;
  useEffect(refreshLocal, [doneCount]);

  // Loading a big model takes a minute or two: the button says so, and a note says when it is ready or what went wrong.
  const [loadingPath, setLoadingPath] = useState("");
  async function loadInLlama(path: string, name?: string) {
    try {
      setError("");
      setLoadingPath(path);
      const r = await api<{ modelId?: string }>("/api/engines/llamacpp/load", { method: "POST", body: { modelPath: path, ...(name ? { name } : {}) } });
      toast(t("modelLoaded", { model: r.modelId ?? name ?? path.split(/[\\/]/).pop() ?? "" }));
      dispatchEvent(new Event(BESIDE_EVENT));
    } catch (e) {
      setError((e as Error).message);
      toast((e as Error).message);
    } finally {
      setLoadingPath("");
    }
  }
  /** The files the engines have in memory now ("Loaded now" tells), so their cards say so and can unload them. */
  const [loaded, setLoaded] = useState("");
  const unload = useRef(new Map<string, () => void>());
  const onLoaded = (rows: Array<{ path: string; stop: () => void }>) => {
    unload.current = new Map(rows.map((r) => [r.path, r.stop]));
    setLoaded(rows.map((r) => r.path).join("\n"));
  };
  const isLoaded = (f: LocalFile) => loaded.split("\n").includes(f.path);
  const loadButton = (f: LocalFile) => (wide && isLoaded(f) ? (
    <Button type="button" className="model-unload" onClick={() => unload.current.get(f.path)?.()}>{L("פרוק", "Unload")}</Button>
  ) : (
    <Button type="button" className="model-load" disabled={!!loadingPath} onClick={() => void loadInLlama(f.path, f.source === "Ollama" ? f.name : undefined)}>{loadingPath === f.path ? t("loading") : t("load")}</Button>
  ));

  /** Vision (chat models) and delete, for the files KesherAI itself keeps. */
  const fileTools = (f: LocalFile) => (!f.source || f.source === "KesherAI") && (
    <>
      {f.gguf && /[\\/]chat[\\/]/.test(f.path) && (
        <button type="button" className="icon-btn model-tool" title={L("ראייה: שהמודל יראה תמונות (מוריד את קובץ ה-mmproj של המודל)", "Vision: let the model see pictures (downloads its mmproj file)")} aria-label={L(`ראייה ל-${f.name}`, `Vision for ${f.name}`)} onClick={() => void addVision(f)}><span className="models-narrow">👁</span><span className="models-wide">{L("ראייה", "Vision")}</span></button>
      )}
      <button type="button" className="icon-btn model-tool delete" title={L("מחיקת הקובץ מהדיסק", "Delete the file from the disk")} aria-label={L(`מחיקת ${f.name}`, `Delete ${f.name}`)} onClick={() => void removeModel(f)}><span className="models-narrow">🗑</span><span className="models-wide">{L("מחק", "Delete")}</span></button>
    </>
  );
  const statePill = (f: LocalFile) => <span className={`pill models-wide model-state${isLoaded(f) ? " good" : ""}`}>{isLoaded(f) ? L("✓ טעון", "✓ Loaded") : L("מותקן", "Installed")}</span>;

  const [tab, setTabState] = useState<string>(() => {
    try {
      return localStorage.getItem("kesher-models-tab") ?? "chat";
    } catch {
      return "chat";
    }
  });
  const setTab = (id: string) => {
    setTabState(id);
    try {
      localStorage.setItem("kesher-models-tab", id);
    } catch {
      // remembered tab is only a convenience
    }
  };
  useEffect(refreshDisk, [doneCount]);
  // The redesign's groups (2026-11): code gets its own tab (chat models that are good at code), speech joins
  // dictation and reading aloud, and the rarely used kinds sit under "More". `tab` stays the category the page
  // works with; a group with two kinds shows a second, smaller choice.
  const groups: Array<{ id: string; label: string; kinds: string[] }> = [
    { id: "chat", label: L("צ׳אט", "Chat"), kinds: ["chat"] },
    { id: "code", label: L("קוד", "Code"), kinds: ["code"] },
    { id: "image", label: categoryLabel("image"), kinds: ["image"] },
    { id: "video", label: categoryLabel("video"), kinds: ["video"] },
    { id: "music", label: categoryLabel("music"), kinds: ["music"] },
    { id: "speech", label: L("דיבור", "Speech"), kinds: ["speech-to-text", "text-to-speech"] },
    { id: "more", label: L("עוד", "More"), kinds: ["embedding", "3d", VISION_CATEGORY.id] },
    { id: "storage", label: t("storage"), kinds: ["storage"] },
  ];
  const group = groups.find((g) => g.kinds.includes(tab)) ?? groups[0]!;
  const tabs: Array<{ id: string; label: string; engine?: string }> = groups.flatMap((g) => g.kinds.map((k) => ({ id: k, label: k === "code" ? g.label : categoryLabel(k) })));
  const current = tabs.find((x) => x.id === tab) ?? tabs[0]!;
  const IMAGE_NAME = /qwen[-_ ]?image|flux|sdxl|sd[-_]?xl|stable[-_]?diffusion|z[-_]?image/i;
  const CODE_NAME = /coder|devstral|codestral|code[-_ ]?llama|starcoder|deepseek[-_ ]?code/i;
  const ofTab = (f: LocalFile): boolean => {
    const p = f.path.replace(/\\/g, "/");
    if (tab === "image") return p.includes("/image/") || (p.includes("/other/") && IMAGE_NAME.test(p));
    if (tab === "chat") return !!f.gguf && !p.includes("/image/") && !IMAGE_NAME.test(p);
    if (tab === "code") return !!f.gguf && CODE_NAME.test(p);
    return p.includes(`/${tab}/`);
  };
  // The engine's category for a tab ("code" models are chat models).
  const kindOf = (id: string) => (id === "code" ? "chat" : id);

  // "Auto"'s small router model, recommended beside the big one (one click, never by itself).
  const router = <RouterModelCard />;
  const installed = tab === "storage" ? (
    <section className="card stack models-installed">
      <h2>{t("localFiles")}<span className="models-wide"> · {local.length}</span></h2>
      {disk?.freeGb !== undefined && <p className={`small ${disk.freeGb < 10 ? "error" : "muted"}`}>{L(`פנוי בכונן של המודלים: ${disk.freeGb.toFixed(0)} GB מתוך ${disk.totalGb?.toFixed(0) ?? "?"} GB`, `Free on the models drive: ${disk.freeGb.toFixed(0)} GB of ${disk.totalGb?.toFixed(0) ?? "?"} GB`)}</p>}
      <ModelFolders onChange={refreshLocal} />
      <div className="list model-list">
        {local.map((f) => (
          <div key={f.path} className={`row${isLoaded(f) ? " is-loaded" : ""}`}>
            <span className="mono grow" dir="ltr">{f.name}</span>
            {f.gguf && statePill(f)}
            {f.source && f.source !== "KesherAI" && <span className="pill">{f.source}</span>}
            <span className="muted mono" dir="ltr">{gb(f.size)}</span>
            {f.estimate && f.gguf && <RatingBadge e={f.estimate} measured={f.measured} />}
            {f.gguf && loadButton(f)}
            {fileTools(f)}
          </div>
        ))}
        {!local.length && <p className="muted">{t("noLocalModels")}</p>}
      </div>
    </section>
  ) : tab !== VISION_CATEGORY.id && local.filter(ofTab).length > 0 ? (
    <section className="card stack models-installed">
      <h2>{t("onThisComputer")}<span className="models-wide"> · {local.filter(ofTab).length}</span></h2>
      <div className="list model-list">
        {local.filter(ofTab).map((f) => (
          <div key={f.path} className={`row${isLoaded(f) ? " is-loaded" : ""}`}>
            <span className="mono grow" dir="ltr">{f.name}</span>
            {f.gguf && statePill(f)}
            {f.source && f.source !== "KesherAI" && <span className="pill">{f.source}</span>}
            <span className="muted mono" dir="ltr">{gb(f.size)}</span>
            {f.estimate && f.gguf && <RatingBadge e={f.estimate} measured={f.measured} />}
            {kindOf(tab) === "chat" && f.gguf && <BenchButton path={f.path} onDone={refreshLocal} />}
            {kindOf(tab) === "chat" && f.gguf && !(f.parts && f.parts.have < f.parts.of) && <HarnessButton path={f.path} name={f.name.split(/[\\/]/).pop() ?? f.name} />}
            {f.parts && f.parts.have < f.parts.of && <span className="pill warn" title={getLocale() === "he" ? "ההורדה לא הסתיימה. מצאו את המודל למטה ולחצו שוב על הורדה: היא ממשיכה מאיפה שנעצרה." : "The download did not finish. Find the model below and press Download again: it continues where it stopped."}>{getLocale() === "he" ? `חסרים חלקים (${f.parts.have}/${f.parts.of})` : `Parts missing (${f.parts.have}/${f.parts.of})`}</span>}
            {kindOf(tab) === "chat" && f.gguf && !(f.parts && f.parts.have < f.parts.of) && <FitButton path={f.path} name={f.name.split(/[\\/]/).pop() ?? f.name} />}
            {kindOf(tab) === "chat" && f.gguf && !(f.parts && f.parts.have < f.parts.of) && <CalibrateButton path={f.path} name={f.name.split(/[\\/]/).pop() ?? f.name} />}
            {kindOf(tab) === "chat" && f.gguf && !(f.parts && f.parts.have < f.parts.of) && loadButton(f)}
            {kindOf(tab) === "chat" && f.gguf && !(f.parts && f.parts.have < f.parts.of) && !(wide && isLoaded(f)) && <BesideButton path={f.path} />}
            {kindOf(tab) === "chat" && f.gguf && <LoadSettingsButton path={f.path} name={f.name.split(/[\\/]/).pop() ?? f.name} />}
            {kindOf(tab) === "chat" && f.gguf && <MoeTuneLine name={f.name.split(/[\\/]/).pop() ?? f.name} />}
            <span className="models-wide models-tools">{fileTools(f)}</span>
          </div>
        ))}
      </div>
    </section>
  ) : null;

  return (
    <div className="page models-page">
      <header className="page-head">
        <h1>{t("models")}</h1>
        {disk?.freeGb !== undefined && <span className={`pill models-wide models-free ${disk.freeGb < 10 ? "bad" : "good"}`}>{t("diskFree", { gb: disk.freeGb.toFixed(0) })}</span>}
        {hw && (
          <p className="muted hw-line" dir="auto">
            {hw.gpus.map((g) => `${g.name} · ${gb(g.vramTotal)} VRAM`).join(", ") || t("noGpu")} · {gb(hw.ramTotal)} RAM
            {disk?.freeGb !== undefined && <span className="models-narrow">{` · ${t("diskFree", { gb: disk.freeGb.toFixed(0) })}`}</span>}
          </p>
        )}
        {hw && <GpuCheck />}
      </header>

      <LoadedNow local={local} onLoaded={onLoaded} />
      {!wide && router}
      <nav className="tabs" role="tablist" aria-label={t("models")}>
        {groups.map((g) => (
          <button key={g.id} type="button" role="tab" aria-selected={group.id === g.id} className={`cat-coded${group.id === g.id ? " on" : ""}`} style={categoryStyle(g.id, document.documentElement.dataset.light === "1")} onClick={() => setTab(g.kinds[0]!)}>
            {g.label}
            {g.id === "storage" && local.length > 0 && <span className="tab-count">{local.length}</span>}
          </button>
        ))}
      </nav>
      {group.kinds.length > 1 && (
        <Segmented aria-label={group.label} value={tab} onChange={setTab} options={group.kinds.map((k) => ({ id: k, label: categoryLabel(k) }))} />
      )}

      {error && <p className="error">{error}</p>}

      {wide && installed}
      {wide && router}
      {(tab === "chat" || tab === "code") && <StartHere onChange={refreshLocal} code={tab === "code"} wide={wide} />}
      {tab === "chat" && <><TaskPicksCard /><Suspense fallback={null}><MoeCatalogCard /></Suspense><DebateCard /><EffortCard /></>}
      {tab === "image" && <ImageStartHere />}
      {tab === "image" && <ComfySection />}
      {(tab === "video" || tab === "speech-to-text" || tab === "text-to-speech" || tab === "embedding") && <ModelKindCard kind={tab} />}
      {(tab === "music" || tab === "3d") && <ComfyOnlyKind kind={tab} />}
      {tab === VISION_CATEGORY.id && <VisionModelsSection compact />}
      {(tab === "video" || tab === "music" || tab === "3d") && <ComfySection />}
      {current.engine === "soon" && <p className="card muted">{t("engineSoon", { category: current.label })}</p>}

      {!wide && installed}
      {tab !== "storage" && tab !== VISION_CATEGORY.id && (
        <HubBrowser key={tab} fixedCategory={kindOf(tab)} {...(tab === "code" ? { initialQuery: "coder" } : {})} onDownloaded={refreshLocal} />
      )}
    </div>
  );
}

/**
 * "Loaded now" on top of every tab (redesign 2026-11): the chat model the engine has in the graphics card, its
 * measured speed, and Unload. Nothing when no model is loaded.
 *
 * On a wide screen it is one card with the graphics card's and the computer's memory in use.
 *
 * @param p.local - The files on this computer (for the measured speed).
 * @param p.onLoaded - Told which files are loaded, each with the action that unloads it.
 */
function LoadedNow({ local, onLoaded }: { local: LocalFile[]; onLoaded: (rows: Array<{ path: string; stop: () => void }>) => void }) {
  const [hw, setHw] = useState<Hardware | null>(null);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [beside, setBeside] = useState<{ running: boolean; modelPath?: string; modelId?: string } | null>(null);
  useEffect(() => {
    const tick = () => {
      void api<EngineStatus>("/api/engines/llamacpp").then(setEngine, () => undefined);
      void api<{ running: boolean; modelPath?: string; modelId?: string }>("/api/engines/beside").then(setBeside, () => undefined);
      if (matchMedia("(min-width: 761px)").matches) void api<Hardware>("/api/hardware").then(setHw, () => undefined);
    };
    tick();
    addEventListener(BESIDE_EVENT, tick);
    const id = setInterval(tick, 10_000);
    return () => {
      clearInterval(id);
      removeEventListener(BESIDE_EVENT, tick);
    };
  }, []);
  const rows: Array<{ path: string; label: string; stop: () => void; why?: string }> = [];
  if (engine?.running && engine.modelPath) rows.push({ path: engine.modelPath, label: L("ראשי", "Main"), why: loadReasonText(engine.loadedFor), stop: () => void api<EngineStatus>("/api/engines/llamacpp/stop", { method: "POST" }).then(setEngine, (e: Error) => toast(e.message)) });
  if (beside?.running && beside.modelPath) rows.push({ path: beside.modelPath, label: L("לצד הראשי", "Beside the main one"), stop: () => void api<{ running: boolean }>("/api/engines/beside/stop", { method: "POST" }).then(setBeside, (e: Error) => toast(e.message)) });
  const paths = rows.map((r) => r.path).join("\n");
  useEffect(() => {
    onLoaded(rows);
  }, [paths]);
  if (!rows.length) return null;
  const used = (total: number, free: number | undefined) => (free === undefined ? undefined : { used: total - free, total });
  const vram = hw?.gpus.length && !hw.unifiedMemory ? used(hw.gpus.reduce((n, g) => n + g.vramTotal, 0), hw.gpus.every((g) => g.vramFree !== undefined) ? hw.gpus.reduce((n, g) => n + g.vramFree!, 0) : undefined) : undefined;
  const ram = hw ? used(hw.ramTotal, hw.ramFree) : undefined;
  const main = vram ?? ram;
  const inUse = (m: { used: number; total: number }) => `${(m.used / 1024 ** 3).toFixed(1)} / ${gb(m.total)}`;
  return (
    <section className="loaded-now-list" aria-label={L("טעון עכשיו", "Loaded now")}>
      <div className="row models-wide">
        <h2 className="grow">{L("טעון עכשיו", "Loaded now")}</h2>
        {main && <span className="pill">{L("זיכרון בשימוש:", "Memory in use:")} <bdi dir="ltr">{inUse(main)}</bdi></span>}
      </div>
      {rows.map((r) => {
        const measured = local.find((f) => f.path === r.path)?.measured;
        return (
          <div key={r.path} className="loaded-now">
            <span className="loaded-dot" aria-hidden="true" />
            <div className="grow">
              <strong dir="ltr">{r.path.split(/[\\/]/).pop()!.replace(/\.gguf$/i, "")}</strong>
              <span className="muted small">{r.label}{measured ? ` · ${Math.round(measured.tps)} ${L("טוקנים/שנ׳", "tokens/s")}` : ""}</span>
              {r.why && <span className="muted small loaded-why">{r.why}</span>}
            </div>
            <Button type="button" className="small" onClick={r.stop}>{L("פרוק", "Unload")}</Button>
          </div>
        );
      })}
      {main && <meter className="models-wide models-mem" aria-label={L("זיכרון בשימוש", "Memory in use")} min={0} max={main.total} value={main.used} />}
      {main && (
        <div className="row models-wide muted small">
          {vram && <span>{L("כרטיס מסך", "Graphics card")} <bdi dir="ltr">{inUse(vram)}</bdi></span>}
          {ram && <span>{L("זיכרון מערכת", "System memory")} <bdi dir="ltr">{inUse(ram)}</bdi></span>}
        </div>
      )}
    </section>
  );
}

/** Fired when a model is loaded beside the main one, so "Loaded now" shows it at once. */
const BESIDE_EVENT = "kesher:beside";

/**
 * "Load beside": a second model next to the main one (a small fast one beside a big one; audit F19). It shows in
 * every chat's model list as "beside".
 *
 * @param p.path - The GGUF file.
 */
function BesideButton({ path }: { path: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      disabled={busy}
      title={L("טוען את המודל במנוע שני, לצד המודל הראשי (שניהם בזיכרון; מתאים למודל קטן ומהיר)", "Loads the model in a second engine beside the main one (both stay in memory; best for a small fast model)")}
      onClick={() => {
        setBusy(true);
        void api<{ modelId: string }>("/api/engines/beside/load", { method: "POST", body: { modelPath: path } })
          .then((r) => { toast(L(`נטען לצד הראשי: ${r.modelId.split("/").pop()}`, `Loaded beside the main one: ${r.modelId.split("/").pop()}`)); dispatchEvent(new Event(BESIDE_EVENT)); }, (e: Error) => toast(e.message))
          .finally(() => setBusy(false));
      }}
    >
      {busy ? t("loading") : L("טען לצד", "Load beside")}
    </Button>
  );
}

function categoryLabel(id: string): string {
  if (id === VISION_CATEGORY.id) return VISION_CATEGORY.label[getLocale() === "he" ? "he" : "en"];
  const c = BUILT_IN_CATEGORIES.find((x) => x.id === id);
  return c ? (c.label[getLocale()] ?? c.label.en) : id;
}

interface RecImage {
  id: string; name: string; repo: string; file: string; note: { en: string; he?: string };
  downloaded: boolean; engineInstalled: boolean; vramGb: number;
  extras: Array<{ name: string; sizeGb: number; have: boolean }>;
}

/** Image models that run in the built-in engine on this computer: download, then use from any chat. */
function ImageStartHere() {
  const [list, setList] = useState<RecImage[]>([]);
  const [active, setActive] = useState("");
  const [msg, setMsg] = useState("");
  const downloads = useDownloads();
  const done = downloads.filter((j) => j.status === "done").length;
  useEffect(() => {
    void api<RecImage[]>("/api/models/recommended-images").then(setList).catch((e: Error) => toast(e.message));
    void api<{ activeModels: Record<string, string> }>("/api/settings").then((s) => setActive(s.activeModels.image ?? "")).catch(() => undefined);
  }, [done]);
  const idOf = (m: RecImage) => `sdcpp/${m.repo}/${m.file}`;
  const download = async (m: RecImage) => {
    setMsg("");
    try {
      await api("/api/downloads", { method: "POST", body: { repo: m.repo, path: m.file, category: "image" } });
      setMsg(t("imageDownloading"));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const use = async (m: RecImage) => {
    const s = await api<{ activeModels: Record<string, string> }>("/api/settings");
    await api("/api/settings", { method: "PUT", body: { activeModels: { ...s.activeModels, image: idOf(m) } } });
    setActive(idOf(m));
  };
  if (!list.length) return null;
  return (
    <section className="card stack">
      <h2>{t("imageStartHere")}</h2>
      <p className="muted">{t("imageStartHint")}</p>
      <div className="rec-grid">
        {list.map((m) => {
          const missing = m.extras.filter((e) => !e.have);
          return (
            <div key={m.id} className="card rec">
              <strong>{m.name}</strong>
              <p className="muted">{m.note[getLocale() as "he"] ?? m.note.en}</p>
              {missing.length > 0 && <p className="muted small">{t("imageExtras", { gb: missing.reduce((n, e) => n + e.sizeGb, 0).toFixed(1) })}</p>}
              {m.downloaded ? (
                active === idOf(m) ? <span className="pill good" style={{ alignSelf: "flex-start" }}>{t("imageActive")}</span> : <Button variant="primary" type="button" onClick={() => void use(m)}>{t("imageUse")}</Button>
              ) : (
                <Button variant="primary" type="button" onClick={() => void download(m)}>{t("download")}</Button>
              )}
              {!m.downloaded && <DownloadBar repo={m.repo} file={m.file} />}
            </div>
          );
        })}
      </div>
      {msg && <p className="muted">{msg}</p>}
    </section>
  );
}
