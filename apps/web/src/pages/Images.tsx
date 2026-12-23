import { ImageTabs } from "./ImageTabs";
import { useEffect, useState } from "react";
import { HubBrowser } from "../HubBrowser";
import { CivitaiLoras } from "../CivitaiLoras";
import { MaskEditor, type StartImage } from "../MaskEditor";
import { pickModel } from "../ModelPicker";
import { api, withToken, type Asset } from "../api";
import { useModels } from "../useModels";
import { getLocale, he$, t } from "../i18n";
import { Select } from "../ui/Select";
import { startPolling } from "../poll";
import { phaseText } from "../chat/ChatLive";
import type { JobProgress } from "@kesher/shared";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server knows of a running request (`GET /api/images/progress/:key`): its step, and who is working. */
type ImageJob = JobProgress & { device?: string };

/**
 * A running request's progress (design ImagesDeviceProgress, as the chat bubble's ChatJobProgress): which computer
 * makes it, what it does, step x of y with a bar, and the newest preview frame. Before any update only the line shows.
 *
 * @param props.job - What is known now.
 */
function ImagesProgress({ job }: { job: ImageJob }) {
  const pct = job.step && job.steps ? Math.min(100, Math.round((job.step / job.steps) * 100)) : undefined;
  const who = job.device ? L(`${job.device} עובד על זה`, `${job.device} is making it`) : "";
  return (
    <div className="job-progress images-progress" role="status" aria-live="polite">
      {job.preview && <img className="job-preview" src={job.preview} alt={L("תצוגה מקדימה של מה שנוצר", "A preview of what is being made")} />}
      <span className="job-text" dir="auto">
        {who && <b>{who}</b>}
        {who && " · "}
        {job.device && job.phase === "queued" && !job.step ? L("נשלח", "Sent") : phaseText(job.phase)}
        {job.step && job.steps ? ` · ${L(`צעד ${job.step} מתוך ${job.steps}`, `step ${job.step} of ${job.steps}`)}` : ""}
      </span>
      {pct !== undefined && <span className="bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>}
    </div>
  );
}

/** Text-to-image with any image provider (ComfyUI today; cloud APIs through plugins). */
export function ImagesPage() {
  const { models } = useModels("image");
  const [modelId, setModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [enhancing, setEnhancing] = useState(false);
  const [width, setWidth] = useState(1024);
  const [height, setHeight] = useState(1024);
  const [steps, setSteps] = useState(20);
  const [busy, setBusy] = useState(false);
  // The running request's step progress, here or on another computer (CH-15); looked at once a second while it runs.
  const [job, setJob] = useState<ImageJob | undefined>();
  const [error, setError] = useState("");
  const [results, setResults] = useState<Asset[]>([]);
  const selected = modelId || models[0]?.id || "";
  const [loras, setLoras] = useState<Array<{ name: string; size: number }>>([]);
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [findLoras, setFindLoras] = useState(false);
  const [findFrom, setFindFrom] = useState<"civitai" | "hf">("civitai");
  // Trigger words of LoRAs from CivitAI, added to the prompt when the LoRA is chosen.
  const [triggers, setTriggers] = useState<Record<string, { triggers: string[] }>>({});
  const [start, setStart] = useState<StartImage | undefined>();
  const loadLoras = () => {
    void api<{ loras: Array<{ name: string; size: number }> }>("/api/loras").then((r) => setLoras(r.loras)).catch(() => undefined);
    void api<Record<string, { triggers: string[] }>>("/api/civitai/triggers").then(setTriggers).catch(() => undefined);
  };
  useEffect(loadLoras, []);
  // A LoRA downloading from CivitAI shows up in the list when it is done: look again for a few minutes.
  const [watching, setWatching] = useState(0);
  useEffect(() => {
    if (!watching) return;
    const stopPoll = startPolling(loadLoras, 10_000, { whenHidden: "pause", skipFirst: true });
    const stop = setTimeout(() => setWatching(0), 10 * 60_000);
    return () => {
      stopPoll();
      clearTimeout(stop);
    };
  }, [watching]);
  // The local engine reads LoRAs from the prompt, as <lora:name:weight>; each chosen LoRA's trigger words come first.
  const withLoras = (p: string) => {
    const words = Object.keys(chosen).flatMap((n) => triggers[n]?.triggers ?? []).filter((w) => !p.toLowerCase().includes(w.toLowerCase()));
    return [words.length ? `${words.join(", ")}, ${p}` : p, ...Object.entries(chosen).map(([n, w]) => `<lora:${n}:${w}>`)].join(" ");
  };

  async function generate() {
    let use = selected;
    if (!use) {
      // No image model yet: let the user choose or get one instead of an error.
      const picked = await pickModel("image");
      if (!picked) return;
      setModelId(picked);
      use = picked;
    }
    setBusy(true);
    setError("");
    const key = crypto.randomUUID();
    setJob(undefined);
    let finished = false;
    const stopLooking = startPolling(() =>
      api<ImageJob>(`/api/images/progress/${key}`, { cache: "no-store" }).then((p) => {
        if (!finished) setJob(Object.keys(p).length ? p : undefined);
      }, () => undefined), 1000, { whenHidden: "pause", skipFirst: true });
    try {
      const { assets } = await api<{ assets: Asset[] }>("/api/images", {
        method: "POST",
        headers: { "x-kesher-job": key, "accept-language": getLocale() },
        body: { modelId: use, prompt: withLoras(prompt), steps, ...(start ? { width: start.width, height: start.height, initImage: start.image, strength: start.strength, ...(start.mask ? { mask: start.mask } : {}) } : { width, height }) },
      });
      setResults((prev) => [...assets, ...prev]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      finished = true;
      stopLooking();
      setJob(undefined);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <h1>{t("images")}</h1>
      <ImageTabs at="#/images" />
      {models.length === 0 && <p className="muted">{t("noModels")}</p>}
      <form
        className="card"
        style={{ display: "grid", gap: "var(--sp-3)", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <label style={{ gridColumn: "1 / -1" }}>
          {t("pickModel")}
          <Select value={selected} onChange={(e) => setModelId(e.target.value)}>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.providerId}</option>)}
          </Select>
        </label>
        <label style={{ gridColumn: "1 / -1" }}>
          {t("prompt")}
          <textarea rows={3} dir="auto" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <span className="row">
            <button
              type="button"
              className="as-link"
              disabled={!prompt.trim() || enhancing}
              title={t("enhanceHint")}
              onClick={() => {
                setEnhancing(true);
                void api<{ prompt: string }>("/api/prompts/enhance", { method: "POST", body: { prompt, kind: "image" } })
                  .then((r) => setPrompt(r.prompt), (e: Error) => setError(e.message))
                  .finally(() => setEnhancing(false));
              }}
            >
              ✨ {enhancing ? "…" : t("enhancePrompt")}
            </button>
          </span>
        </label>
        <div className="stack" style={{ gridColumn: "1 / -1", gap: 6 }}>
          <span className="row">
            <span className="grow">{t("loras")}</span>
            <button type="button" className="as-link" onClick={() => setFindLoras(!findLoras)}>{findLoras ? t("lorasHide") : t("lorasFind")}</button>
          </span>
          {loras.length === 0 ? (
            <span className="muted small">{t("lorasNone")}</span>
          ) : (
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {loras.map((l) => {
                const on = l.name in chosen;
                return (
                  <span key={l.name} className={`chip-text lora-chip${on ? " on" : ""}`}>
                    <label className="row" style={{ gap: "var(--sp-1)" }}>
                      <input type="checkbox" checked={on} onChange={(e) => setChosen((c) => { const n = { ...c }; if (e.target.checked) n[l.name] = 0.8; else delete n[l.name]; return n; })} />
                      <span dir="ltr" title={triggers[l.name]?.triggers.length ? triggers[l.name]!.triggers.join(", ") : undefined}>{l.name}{triggers[l.name]?.triggers.length ? " ✦" : ""}</span>
                    </label>
                    {on && <input type="number" min={-2} max={2} step={0.1} value={chosen[l.name]} aria-label={t("loraWeight")} title={t("loraWeight")} style={{ width: 58 }} onChange={(e) => setChosen((c) => ({ ...c, [l.name]: Number(e.target.value) }))} />}
                    <button type="button" className="as-link" aria-label={t("remove")} title={t("remove")} onClick={() => void api(`/api/loras/${encodeURIComponent(l.name)}`, { method: "DELETE" }).then(() => { setChosen((c) => { const n = { ...c }; delete n[l.name]; return n; }); loadLoras(); })}>✕</button>
                  </span>
                );
              })}
            </div>
          )}
          <span className="muted small">{t("lorasHint")}</span>
        </div>
        <MaskEditor max={Math.max(width, height)} onChange={setStart} />
        <label>{t("width")}<input type="number" step={64} value={width} onChange={(e) => setWidth(Number(e.target.value))} /></label>
        <label>{t("height")}<input type="number" step={64} value={height} onChange={(e) => setHeight(Number(e.target.value))} /></label>
        <label>{t("steps")}<input type="number" value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></label>
        <div style={{ alignSelf: "end" }}>
          <button type="submit" className="primary" disabled={busy || !selected || !prompt.trim()}>
            {busy ? "…" : t("generate")}
          </button>
        </div>
      </form>
      {findLoras && (
        <>
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={findFrom === "civitai"} className={findFrom === "civitai" ? "on" : ""} onClick={() => setFindFrom("civitai")}>CivitAI</button>
            <button type="button" role="tab" aria-selected={findFrom === "hf"} className={findFrom === "hf" ? "on" : ""} onClick={() => setFindFrom("hf")}>Hugging Face</button>
          </div>
          {findFrom === "civitai" ? <CivitaiLoras onDownloaded={() => setWatching((w) => w + 1)} /> : <HubBrowser fixedCategory="image" initialQuery="lora" onDownloaded={loadLoras} />}
        </>
      )}
      {busy && job && <ImagesProgress job={job} />}
      {error && <p className="error">{error}</p>}
      <div style={{ display: "grid", gap: "var(--sp-3)", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
        {results.map((a) => (
          <figure key={a.id} style={{ margin: 0 }}>
            <img src={withToken(`/api/assets/${a.id}`)} alt={String(a.meta?.prompt ?? "")} style={{ width: "100%", borderRadius: 10 }} />
            <figcaption className="row wrap small" style={{ gap: 6, marginTop: 6 }}>
              <span className="muted grow">seed {String(a.meta?.seed ?? "")}</span>
              {/* Picture lanes (F4): one press sends this picture to the tool, ready to run. */}
              <button type="button" className="chip" onClick={() => { try { sessionStorage.setItem("kesher-batch-in", JSON.stringify({ assets: [a.id], action: "remove-bg" })); } catch { /* fine */ } location.hash = "#/batch"; }}>{t("batchRemoveBg")}</button>
              <button type="button" className="chip" onClick={() => { try { sessionStorage.setItem("kesher-batch-in", JSON.stringify({ assets: [a.id], action: "upscale" })); } catch { /* fine */ } location.hash = "#/batch"; }}>{t("batchUpscale")}</button>
              <button type="button" className="chip" onClick={() => { try { sessionStorage.setItem("kesher-nodes-open", JSON.stringify({ flow: "video-wan22-ti2v", asset: a.id })); } catch { /* fine */ } location.hash = "#/nodes"; }}>{getLocale() === "he" ? "🎬 הנפש" : "🎬 Animate"}</button>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
