/* global kesherReadPage, kesherShrinkImage */
// The side panel: KesherAI's own page from this computer, and "Ask about this page", which hands the page's text to
// it (only to the KesherAI page in this panel, by postMessage to its exact address).
const frame = document.getElementById("app");
let origin = "http://127.0.0.1:7420";
chrome.storage.local.get({ port: 7420 }).then((s) => {
  origin = `http://127.0.0.1:${Number(s.port) || 7420}`;
  frame.src = `${origin}/#/`;
  void checkConnection();
});
const he = (navigator.language || "").startsWith("he");
if (he) {
  document.getElementById("ask").textContent = "📄 לשאול על הדף הזה";
  document.getElementById("home").textContent = "💬 צ'אט חדש";
  document.getElementById("clip").textContent = "🎓 לשמור לקורס";
  document.getElementById("lens").textContent = "🔍 עדשה";
  document.documentElement.dir = "rtl";
}
document.getElementById("home").onclick = () => (frame.src = `${origin}/#/`);
// The page in front: its title, address, text and anything selected on it (sites must be allowed in Firefox).
// The site in front, kept up to date so a click can ask the browser for it at once (the question must come straight
// from the click, before anything else is awaited).
let front = "";
async function trackFront() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  front = t?.url && /^https?:/.test(t.url) ? new URL(t.url).origin : "";
}
chrome.tabs.onActivated.addListener(() => void trackFront());
chrome.tabs.onUpdated.addListener((_id, info) => info.url && void trackFront());
chrome.windows.onFocusChanged.addListener(() => void trackFront());
void trackFront();
async function readTab() {
  if (front) {
    const asked = chrome.permissions.request({ origins: [`${front}/*`] });
    if (!(await asked.catch(() => false))) return undefined;
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || "")) return undefined;
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    // The main text as Markdown, without menus and ads (read-page.js; whole-page text when there is no clear article).
    func: kesherReadPage,
    args: [20000],
  });
  return res?.result;
}
// "Ask about this page" first shows what would go to KesherAI (the Page Context Pill: title, site, length, and ✕ to
// drop it); a chip ("Summarise", "Key points", "Ask a question") then sends it.
const PAGE_MAX = 20000; // what readTab asks read-page.js for at most (its args above)
let pending = null;
const $ = (id) => document.getElementById(id);
if (he) {
  $("chip-summary").textContent = "סכם";
  $("chip-points").textContent = "חלץ נקודות";
  $("chip-question").textContent = "שאל שאלה";
  $("ctx-drop").setAttribute("aria-label", "הסר את הדף");
  document.querySelector(".pill").setAttribute("aria-label", "הקשר הדף");
  $("down-retry").textContent = "לנסות שוב";
  $("warn-retry").textContent = "לנסות שוב";
}
/** "≈ 1,200 words · ~2k tokens (cut to 20,000 characters)", from the text that would be sent. */
function sizeOf(text) {
  const words = (text.match(/\S+/g) || []).length;
  const tokens = Math.max(0.1, Math.round(text.length / 3.5 / 100) / 10); // thousands; ~3.5 characters a token
  const n = (v) => v.toLocaleString(he ? "he-IL" : "en-US");
  const cut = text.length >= PAGE_MAX;
  return he
    ? `≈ ${n(words)} מילים · ~${n(tokens)}k טוקנים${cut ? ` (נחתך ל-${n(PAGE_MAX)} תווים)` : ""}`
    : `≈ ${n(words)} words · ~${n(tokens)}k tokens${cut ? ` (cut to ${n(PAGE_MAX)} characters)` : ""}`;
}
function showContext(page) {
  pending = page;
  let domain = "";
  try { domain = new URL(page.url).hostname.replace(/^www\./, ""); } catch { domain = ""; }
  $("ctx-title").textContent = page.title || domain || (he ? "הדף הזה" : "This page");
  $("ctx-title").title = page.title || "";
  $("ctx-domain").textContent = domain;
  $("ctx-size").textContent = sizeOf(String(page.text || ""));
  $("ctx").hidden = false;
}
function dropContext() {
  pending = null;
  $("ctx").hidden = true;
}
$("ctx-drop").onclick = dropContext;
for (const chip of document.querySelectorAll(".chips button")) {
  chip.onclick = () => {
    if (!pending) return;
    frame.contentWindow.postMessage({ type: "kesher-page", ...pending, ask: chip.dataset.ask }, origin);
    dropContext();
  };
}
$("ask").onclick = async () => {
  const page = await readTab();
  if (page) showContext(page);
  void checkConnection();
};

// Not connected: say which of the two it is. The app not answering at its address = KesherAI is closed (open it);
// the extension's key refused by the app (background.js "wrong-key") = copy the key again. They need different fixes.
async function appAnswers() {
  try {
    await fetch(`${origin}/`, { mode: "no-cors", cache: "no-store" });
    return true;
  } catch {
    return false;
  }
}
let wasDown = false;
async function checkConnection() {
  const up = await appAnswers();
  $("down").hidden = up;
  frame.hidden = !up;
  if (!up) {
    $("down-title").textContent = he ? "אפליקציית KesherAI סגורה" : "The KesherAI app is closed";
    $("down-text").textContent = he
      ? `אין תשובה מהאפליקציה במחשב הזה (${origin.replace("http://", "")}). פתחו את KesherAI ונסו שוב. המפתח לא קשור לזה.`
      : `Nothing answers on this computer (${origin.replace("http://", "")}). Open KesherAI, then try again. This is not about the key.`;
    $("down-text").dir = "auto";
  } else if (wasDown) frame.src = `${origin}/#/`;
  wasDown = !up;
  const r = await chrome.runtime.sendMessage("state").catch(() => undefined);
  const wrongKey = up && r?.state === "wrong-key";
  $("warn").hidden = !wrongKey;
  if (wrongKey)
    $("warn-text").textContent = he
      ? "האפליקציה פתוחה, אבל המפתח של התוסף שגוי. העתיקו את המפתח מהגדרות › דפדפן ב-KesherAI והדביקו אותו בחלון התוסף."
      : "The app is open, but the extension's key is wrong. Copy the key from Settings › Browser in KesherAI and paste it in the extension's window.";
}
const retry = async () => {
  await chrome.runtime.sendMessage("reconnect").catch(() => undefined);
  await checkConnection();
};
$("down-retry").onclick = retry;
$("warn-retry").onclick = retry;
// Once the port is known (storage at the top), then every few seconds, so the screen clears by itself once the app is up.
setInterval(() => void checkConnection(), 5000);
// "Save to course": KesherAI shows where to save it (design SaveToCourse).
document.getElementById("clip").onclick = async () => {
  const page = await readTab();
  if (page) frame.contentWindow.postMessage({ type: "kesher-clip", ...page }, origin);
};

// "🔍 Lens" (design ScreenLens): she drags a box over the page itself; that part of the visible tab goes to the
// KesherAI page in this panel (by postMessage to its exact address), which asks, searches, translates or summarizes it.
function markRegion(hebrew) {
  return new Promise((resolve) => {
    const cover = document.createElement("div");
    cover.style.cssText = "position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(0,0,0,.35)";
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;border:2px solid #a5b4ff;border-radius:6px;background:rgba(255,255,255,.08);box-shadow:0 0 0 9999px rgba(0,0,0,.25);display:none";
    const hint = document.createElement("div");
    hint.textContent = hebrew ? "גוררים כדי לסמן · Esc לביטול" : "Drag to mark · Esc to cancel";
    hint.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#1d1d22;color:#fff;padding:6px 12px;border-radius:999px;font:14px system-ui";
    cover.append(box, hint);
    document.documentElement.append(cover);
    let start = null;
    const done = (r) => { cover.remove(); removeEventListener("keydown", key, true); resolve(r); };
    const key = (e) => { if (e.key === "Escape") { e.preventDefault(); done(null); } };
    addEventListener("keydown", key, true);
    cover.addEventListener("pointerdown", (e) => { start = { x: e.clientX, y: e.clientY }; cover.setPointerCapture(e.pointerId); box.style.display = "block"; });
    cover.addEventListener("pointermove", (e) => {
      if (!start) return;
      Object.assign(box.style, { left: `${Math.min(start.x, e.clientX)}px`, top: `${Math.min(start.y, e.clientY)}px`, width: `${Math.abs(e.clientX - start.x)}px`, height: `${Math.abs(e.clientY - start.y)}px` });
    });
    cover.addEventListener("pointerup", (e) => {
      if (!start) return;
      const r = { x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y) };
      // A tap marks the whole visible page.
      done(r.w < 8 || r.h < 8 ? { x: 0, y: 0, w: innerWidth, h: innerHeight, vw: innerWidth } : { ...r, vw: innerWidth });
    });
  });
}
document.getElementById("lens").onclick = async () => {
  await readTab();
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || "")) return;
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: markRegion, args: [he] });
  const r = res?.result;
  if (!r) return;
  // The box is hidden again before the picture is taken.
  await new Promise((ok) => setTimeout(ok, 120));
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const bmp = await createImageBitmap(await (await fetch(shot)).blob());
  // The picture's pixels per page pixel (screen density and zoom).
  const k = bmp.width / (r.vw || bmp.width);
  // The marked part, shrunk so its long side is at most 1568 px (image-fit.js); still PNG, as the lens expects.
  const blob = await kesherShrinkImage(bmp, { x: r.x * k, y: r.y * k, w: Math.max(1, Math.round(r.w * k)), h: Math.max(1, Math.round(r.h * k)) });
  const b64 = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
  frame.contentWindow.postMessage({ type: "kesher-lens", image: b64 }, origin);
};
