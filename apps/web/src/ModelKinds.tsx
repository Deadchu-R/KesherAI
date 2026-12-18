/**
 * Cards on the Models page for the kinds beyond chat and images (video, speech-to-text, text-to-speech,
 * embeddings; music and 3D through ComfyUI): what each kind does, which engine runs it, what is installed and
 * active, a picker for the active one, and what to download when there is none.
 */
import { useEffect, useState } from "react";
import type { ModelInfo } from "@kesher/shared";
import { api, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { DownloadsMatching, useDownloads } from "./Downloads";
import { toast } from "./library";
import { Select } from "./ui/Select";
import { startPolling } from "./poll";
import { ACE_MUSIC_URL, FLASH_NEEDS, flashPreflight, readMusicModel, saveMusicModel, type MusicModelId } from "./music-flash";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Kind {
  ready: boolean;
  busy: boolean;
  error?: string;
  model?: string;
  name: string;
  sizeGb: number;
  setup: string | null;
  voices?: Array<{ id: number; name: string; lang: string }>;
  active?: string | null;
  comfy?: { ready: boolean; missingGb: number };
}
type Kinds = Record<"video" | "speech-to-text" | "text-to-speech" | "embedding", Kind>;

const TEXT: Record<string, { title: [string, string]; what: [string, string]; where: [string, string]; dl: RegExp }> = {
  video: {
    title: ["וידאו", "Video"],
    what: ["סרטונים קצרים מתיאור במילים (Wan 2.1 1.3B, כשתי שניות ב-480p). מבקשים בצ'אט: \"תעשה סרטון של…\".", "Short clips from a description (Wan 2.1 1.3B, about two seconds at 480p). Ask in a chat: \"make a video of…\"."],
    where: ["המנוע המובנה: stable-diffusion.cpp, צריך כ-8 GB זיכרון גרפי.", "Built-in engine: stable-diffusion.cpp, needs about 8 GB of graphics memory."],
    dl: /wan|umt5|video/i,
  },
  "speech-to-text": {
    title: ["דיבור לטקסט", "Speech to text"],
    what: ["תמלול: כפתור המיקרופון בצ'אט, שיחה קולית, והקלטת פגישות ביום שלי.", "Transcription: the chat's microphone button, voice mode, and meeting recordings in My day."],
    where: ["המנוע: whisper.cpp, על המחשב, בלי אינטרנט.", "Engine: whisper.cpp, on this computer, offline."],
    dl: /whisper/i,
  },
  "text-to-speech": {
    title: ["טקסט לדיבור", "Text to speech"],
    what: ["קול טבעי שמקריא תשובות (🔊 ליד תשובה, ושיחה קולית).", "A natural voice that reads answers aloud (🔊 next to an answer, and voice mode)."],
    where: ["המנוע: Kokoro, על המחשב, בלי אינטרנט. אנגלית ושפות אירופיות; עברית מוקראת בקול של המערכת.", "Engine: Kokoro, on this computer, offline. English and European languages; Hebrew is read by the system voice."],
    dl: /kokoro|sherpa/i,
  },
  embedding: {
    title: ["חיפוש לפי משמעות (embedding)", "Search by meaning (embedding)"],
    what: ["מאגרי הידע ובחיפוש בשיחות: מוצא קטעים לפי משמעות, בכל שפה, ולא רק לפי מילים זהות.", "Knowledge bases and chat search: finds passages by meaning, in any language, not only by the same words."],
    where: ["המנוע: llama.cpp עם Qwen3 Embedding, על המחשב.", "Engine: llama.cpp with Qwen3 Embedding, on this computer."],
    dl: /embedding/i,
  },
};

/**
 * A model kind on the Models page (video, speech, voice, search by
 * meaning): what it does, whether it is ready, one button to set it up, and
 * its downloads with their percent.
 */
export function ModelKindCard({ kind }: { kind: keyof Kinds }) {
  const [k, setK] = useState<Kinds | null>(null);
  const [busy, setBusy] = useState(false);
  const done = useDownloads().filter((j) => j.status === "done").length;
  const load = () => void api<Kinds>("/api/models/kinds").then(setK, () => undefined);
  useEffect(load, [done]);
  useEffect(() => {
    if (!k?.[kind]?.busy) return;
    const id = startPolling(load, 3000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [k?.[kind]?.busy]);
  const x = k?.[kind];
  const text = TEXT[kind]!;
  if (!x) return null;
  const he = getLocale() === "he";
  const setup = async (path: string) => {
    setBusy(true);
    try {
      const r = await api<{ message?: string }>(path, { method: "POST" });
      if (r?.message) toast(r.message.replace(/ Tell the user.*$/, ""));
      setTimeout(load, 800);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const play = async (voice: number) => {
    try {
      const res = await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello! This is how I sound in KesherAI.", provider: "local", voice }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
      void new Audio(URL.createObjectURL(await res.blob())).play();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="card stack">
      <div className="row">
        <h2 className="grow">{text.title[he ? 0 : 1]}</h2>
        {x.ready ? <span className="pill good">{L("מוכן", "Ready")}</span> : x.busy ? <span className="pill">{L("מוריד…", "Downloading…")}</span> : <span className="pill">{L("לא מותקן", "Not set up")}</span>}
      </div>
      <p>{text.what[he ? 0 : 1]}</p>
      <p className="muted small">{text.where[he ? 0 : 1]} {x.model && <span dir="ltr" className="mono">· {x.model}</span>}</p>
      {x.error && <p className="error">{x.error}</p>}
      {!x.ready && !x.busy && x.setup && (
        <div className="row">
          <button type="button" className="primary" disabled={busy} onClick={() => void setup(x.setup!)}>
            {L(`התקן בלחיצה (${x.name}, כ-${x.sizeGb.toFixed(1)} GB)`, `Set it up (${x.name}, about ${x.sizeGb.toFixed(1)} GB)`)}
          </button>
        </div>
      )}
      {!x.setup && !x.ready && <p className="muted small">{L("אין למנוע הזה גרסה למערכת הזאת; אפשר לחבר שירות ענן בחיבורים.", "This engine has no version for this system; you can connect a cloud service under Connections.")}</p>}
      <DownloadsMatching match={text.dl} />
      {kind === "text-to-speech" && x.ready && x.voices && (
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <span className="muted small">{L("שמע קולות:", "Hear the voices:")}</span>
          {x.voices.map((v) => <button key={v.id} type="button" onClick={() => void play(v.id)}>▶ {v.name}</button>)}
        </div>
      )}
      {kind === "video" && <VideoChoice k={x} onChange={load} setup={setup} />}
    </section>
  );
}


/** Which engine makes the videos: the built-in one, or ComfyUI's Wan workflow. */
function VideoChoice({ k, onChange, setup }: { k: Kind; onChange: () => void; setup: (path: string) => Promise<void> }) {
  const [comfyModels, setComfyModels] = useState<ModelInfo[]>([]);
  useEffect(() => {
    void api<{ models: ModelInfo[] }>("/api/models").then((l) => setComfyModels(l.models.filter((m) => m.category === "video")), () => undefined);
  }, [k.comfy?.ready]);
  const use = async (id: string) => {
    const s = await api<{ activeModels: Record<string, string> }>("/api/settings");
    const next = { ...s.activeModels };
    if (id) next.video = id;
    else delete next.video;
    await api("/api/settings", { method: "PUT", body: { activeModels: next } });
    onChange();
  };
  const viaComfy = !!k.active && comfyModels.some((m) => m.id === k.active);
  return (
    <div className="stack" style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
      <strong>{L("עם ComfyUI", "With ComfyUI")}</strong>
      <p className="muted small">{L("אותו מודל Wan רץ גם ב-ComfyUI (מהיר יותר בכרטיסי NVIDIA, ואפשר לערוך את הזרימה בעמוד הנודים). ComfyUI צריך גם מקודד טקסט משלו (כ-6.7 GB).", "The same Wan model also runs in ComfyUI (faster on NVIDIA cards, and you can edit the flow on the Nodes page). ComfyUI needs its own text encoder too (about 6.7 GB).")}</p>
      {k.comfy && !k.comfy.ready && (
        <div className="row"><button type="button" onClick={() => void setup("/api/models/setup/comfy-video")}>{L(`הכן את Wan ל-ComfyUI (כ-${k.comfy.missingGb.toFixed(1)} GB)`, `Set up Wan in ComfyUI (about ${k.comfy.missingGb.toFixed(1)} GB)`)}</button></div>
      )}
      {k.comfy?.ready && !comfyModels.length && <p className="muted small">{L("הקבצים מוכנים. הפעל את ComfyUI למטה, והוא יופיע כאן לבחירה.", "The files are ready. Start ComfyUI below and it shows up here to choose.")}</p>}
      {comfyModels.length > 0 && (
        <label className="row" style={{ gap: "var(--sp-2)" }}>
          {L("מי מייצר את הסרטונים:", "Who makes the videos:")}
          <Select value={viaComfy ? k.active! : ""} onChange={(e) => void use(e.target.value)}>
            <option value="">{L("המנוע המובנה (stable-diffusion.cpp)", "The built-in engine (stable-diffusion.cpp)")}</option>
            {comfyModels.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </label>
      )}
    </div>
  );
}

/** Music and 3D: no built-in engine yet; ComfyUI (with the right custom nodes) can run them. */
export function ComfyOnlyKind({ kind }: { kind: "music" | "3d" }) {
  const he = getLocale() === "he";
  const t = kind === "music"
    ? [["מוזיקה", "Music"], ["מוזיקה נוצרת עם ACE-Step 1.5 ב-ComfyUI (כ-10 GB, גם שירים בעברית): התקינו את ComfyUI למטה, ואז בקשו שיר בכל צ'אט או טענו את זרימת ACE-Step 1.5 בעמוד הנודים.", "Music is made with ACE-Step 1.5 in ComfyUI (about 10 GB, songs in Hebrew too): install ComfyUI below, then ask for a song in any chat or load the ACE-Step 1.5 flow on the Nodes page."]]
    : [["תלת-ממד", "3D"], ["אין עדיין מנוע תלת-ממד מובנה. ComfyUI מריץ מודלי תלת-ממד (כמו Hunyuan3D) בעזרת נודים נוספים: התקן את ComfyUI למטה ועבוד איתם בעמוד הנודים.", "There is no built-in 3D engine yet. ComfyUI runs 3D models (such as Hunyuan3D) with extra nodes: install ComfyUI below and work with them on the Nodes page."]];
  return (
    <section className="card stack">
      <h2>{t[0]![he ? 0 : 1]}</h2>
      <p>{t[1]![he ? 0 : 1]}</p>
      {kind === "music" && <MusicModelChoice />}
      <div className="row"><a className="button" href="#/nodes">{L("פתח את עמוד הנודים", "Open the Nodes page")}</a></div>
    </section>
  );
}

/** Picks the music model: ACE-Step 1.5, or the optional ACE Music v1 Flash with its hardware check and credit link. */
function MusicModelChoice() {
  const [model, setModel] = useState<MusicModelId>(readMusicModel);
  const [vramGb, setVramGb] = useState<number | undefined>(undefined);
  const [freeGb, setFreeGb] = useState<number | undefined>(undefined);
  const flash = model === "ace-music-v1-flash";
  useEffect(() => {
    if (!flash) return;
    void api<{ gpus: Array<{ vramTotal: number }> }>("/api/hardware")
      .then((h) => setVramGb(Math.max(0, ...h.gpus.map((g) => g.vramTotal)) / 1024 ** 3), () => undefined);
    void api<{ freeGb?: number }>("/api/disk").then((d) => setFreeGb(d.freeGb), () => undefined);
  }, [flash]);
  const pick = (id: MusicModelId) => {
    setModel(id);
    saveMusicModel(id);
  };
  const pf = flashPreflight(vramGb, freeGb);
  const n = FLASH_NEEDS;
  return (
    <div className="stack" style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
      <label className="row" style={{ gap: "var(--sp-2)" }}>
        {L("מודל המוזיקה:", "Music model:")}
        <Select value={model} onChange={(e) => pick(e.target.value as MusicModelId)}>
          <option value="ace-step-1.5">ACE-Step 1.5</option>
          <option value="ace-music-v1-flash">{L("ACE Music v1 Flash (רשות, מהיר יותר)", "ACE Music v1 Flash (optional, faster)")}</option>
        </Select>
      </label>
      {flash && (
        <>
          <p className="muted small">{L(
            `Flash צריך לפחות ${n.minVramGb} GB זיכרון גרפי (מומלץ ${n.recVramGb} GB) וכ-${n.diskGb} GB בדיסק, ועוד ${n.diskMarginGb} GB פנויים לשירים.`,
            `Flash needs at least ${n.minVramGb} GB of graphics memory (${n.recVramGb} GB recommended) and about ${n.diskGb} GB on disk, plus ${n.diskMarginGb} GB free for the songs.`)}</p>
          {vramGb !== undefined && pf.vram === "short" && <p className="error small">{L(`בכרטיס המסך יש ${vramGb.toFixed(1)} GB בלבד: Flash לא ייטען. השאירו את ACE-Step 1.5.`, `The graphics card has only ${vramGb.toFixed(1)} GB: Flash will not load. Keep ACE-Step 1.5.`)}</p>}
          {vramGb !== undefined && pf.vram === "tight" && <p className="small">{L(`⚠ ${vramGb.toFixed(1)} GB זיכרון גרפי זה צפוף: שירים ארוכים עלולים להיות איטיים. סגרו משחקים ומודלים אחרים לפני יצירה.`, `⚠ ${vramGb.toFixed(1)} GB of graphics memory is tight: long songs may be slow. Close games and other models before making one.`)}</p>}
          {freeGb !== undefined && pf.disk === "short" && <p className="error small">{L(`בדיסק פנויים רק ${freeGb.toFixed(0)} GB: אין מקום ל-Flash. פנו מקום קודם.`, `Only ${freeGb.toFixed(0)} GB free on disk: no room for Flash. Free some space first.`)}</p>}
          {freeGb !== undefined && pf.disk === "tight" && <p className="small">{L(`⚠ בדיסק פנויים ${freeGb.toFixed(0)} GB: Flash ייכנס, אבל יישאר מעט מקום לשירים.`, `⚠ ${freeGb.toFixed(0)} GB free on disk: Flash fits, but little room is left for songs.`)}</p>}
          <p className="small">{L("המוזיקה נוצרת עם ACE Music: ", "Music made with ACE Music: ")}<a href={ACE_MUSIC_URL} target="_blank" rel="noreferrer" dir="ltr">acemusic.ai</a></p>
        </>
      )}
    </div>
  );
}
