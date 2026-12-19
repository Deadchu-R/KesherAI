/* global localStorage, navigator, window, setTimeout */
// Mode A on the phone itself (no computer, no network once the model is down): download Gemma 4 E2B or E4B, load it
// once into LiteRT-LM (NPU, then GPU, then CPU) and warm it up, then give a goal; a foreground service reads the
// screen through KesherAI's accessibility service and acts one step at a time. Rules: packages/shared/src/phone-control.ts.

const lang = localStorage.getItem("lang") || (navigator.language.startsWith("he") ? "he" : "en");
const he = lang === "he";
const T = (h, e) => (he ? (globalThis.kesherHebrew ? globalThis.kesherHebrew(h) : h) : e);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MODEL_KEY = "kesherai-control-model";

/**
 * Draws the Mode A block into a container (hidden outside the phone app).
 * @param {HTMLElement} root - Where it goes.
 */
export function renderPhoneControl(root) {
  const P = window.Capacitor?.Plugins?.KesherLlm;
  const M = globalThis.kesherPhoneModel;
  if (!P?.startControl || !M?.GEMMA4_MODELS) return;
  root.hidden = false;
  root.innerHTML = `
    <h2>${T("שליטה בטלפון בלי אינטרנט (Gemma 4)", "Phone control offline (Gemma 4)")}</h2>
    <p class="intro">${T("המודל בטלפון קורא את המסך ולוחץ, מקליד וגולל כדי להגיע למטרה שנתת. בלי מחשב ובלי אינטרנט. הוא לא משלם, לא מוחק ולא משנה הגדרות אבטחה.", "The model on the phone reads the screen and taps, types and scrolls to reach the goal you give. No computer and no internet. It never pays, deletes or changes security settings.")}</p>
    <div id="pcModels"></div>
    <p><button type="button" id="pcA11y" hidden>${T("הפעל את KesherAI בנגישות", "Turn on KesherAI in Accessibility")}</button></p>
    <p><input id="pcGoal" type="text" placeholder="${esc(T("מה לעשות? למשל: הפעל Wi-Fi", "What to do? For example: turn on Wi-Fi"))}" style="width:100%"></p>
    <p><button type="button" id="pcStart">${T("התחל", "Start")}</button> <button type="button" id="pcStop">${T("עצור", "Stop")}</button></p>
    <p class="muted small" id="pcNote" aria-live="polite"></p>`;
  const note = (t) => (root.querySelector("#pcNote").textContent = t);
  const err = (e) => note(String(e?.message || e));
  let chosen = localStorage.getItem(MODEL_KEY) || "";

  const drawModels = async () => {
    const [list, h] = await Promise.all([P.list().catch(() => ({ models: [] })), P.health().catch(() => ({}))]);
    const have = new Set((list.models || []).map((m) => m.name));
    const best = M.pickGemma4((h.ramTotal || 0) / 1024 ** 2);
    if (!chosen && best && have.has(best.file)) chosen = best.file;
    const box = root.querySelector("#pcModels");
    box.innerHTML = M.GEMMA4_MODELS.map((m) => {
      const on = have.has(m.file);
      const tag = best?.id === m.id ? T(" · מתאים לטלפון הזה", " · fits this phone") : "";
      return `<p><b>${esc(m.title)}</b> <span dir="ltr">${m.gb} GB</span>${tag}<br>
        ${on ? `<button type="button" data-use="${esc(m.file)}">${chosen === m.file ? T("נבחר ✓", "Chosen ✓") : T("בחר וחמם", "Choose and warm up")}</button>` : `<button type="button" data-get="${esc(m.id)}">${T("הורד", "Download")}</button>`}</p>`;
    }).join("");
    box.querySelectorAll("[data-get]").forEach((b) => b.addEventListener("click", () => download(M.GEMMA4_MODELS.find((m) => m.id === b.dataset.get))));
    box.querySelectorAll("[data-use]").forEach((b) => b.addEventListener("click", () => warm(b.dataset.use)));
  };

  const download = async (m) => {
    if (!m) return;
    note(T("מוריד…", "Downloading…"));
    const sub = await P.addListener("progress", (e) => {
      if (e.name === m.file && e.total > 0) note(`${T("מוריד", "Downloading")} ${Math.round((e.received / e.total) * 100)}%`);
    });
    try {
      await P.download({ url: m.url, name: m.file });
      note(T("הורד.", "Downloaded."));
      await warm(m.file);
    } catch (e) {
      err(e);
    } finally {
      void sub?.remove?.();
    }
  };

  const warm = async (file) => {
    note(T("טוען ומחמם את המודל…", "Loading and warming up the model…"));
    try {
      const r = await P.warmUp({ name: file });
      chosen = file;
      localStorage.setItem(MODEL_KEY, file);
      note(`${T("מוכן על", "Ready on")} ${String(r.backend).toUpperCase()} (${Math.round(r.warmMs)} ms)`);
    } catch (e) {
      err(e);
    }
    void drawModels();
  };

  const poll = async () => {
    const s = await P.controlStatus().catch(() => ({}));
    root.querySelector("#pcA11y").hidden = !!s.accessibility;
    if (s.status) note(s.status);
    if (s.running) setTimeout(poll, 1500);
  };

  root.querySelector("#pcA11y").addEventListener("click", () => void P.openAccessibility());
  root.querySelector("#pcStop").addEventListener("click", () => void P.stopControl());
  root.querySelector("#pcStart").addEventListener("click", async () => {
    const goal = root.querySelector("#pcGoal").value.trim();
    if (!goal) return note(T("כתוב מטרה.", "Write a goal."));
    if (!chosen) return note(T("הורד ובחר מודל Gemma 4 קודם.", "Download and choose a Gemma 4 model first."));
    try {
      await P.startControl({ goal, name: chosen });
      note(T("מתחיל…", "Starting…"));
      setTimeout(poll, 800);
    } catch (e) {
      err(e);
      void poll();
    }
  });
  void drawModels();
  void poll();
}
