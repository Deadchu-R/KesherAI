/* global window, document, localStorage, sessionStorage, getComputedStyle, innerWidth */
// Layout check of the phone app's own pages (apps/android/www) at 390 and 360 px, Hebrew and English, with a made-up
// phone (every native plugin answers) and filled lists: rows hidden until the phone says so are shown, names are long.
// It lists text or controls on top of each other, anything past the screen or its box, cut text, touch targets under
// 44 px and Hebrew laid out left to right. Exit code 1 on any finding.
//
// The pages are served inside the browser (no server, no port). Usage: node scripts/phone-app-check.mjs [outDir] [--only <text>]
//   Browser: CHROME_PATH, else /usr/bin/google-chrome when it exists, else Playwright's own Chromium.
//   Playwright: found as a dependency, or set PLAYWRIGHT_MODULE to its index.js.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const www = join(root, "apps", "android", "www");
const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args[onlyAt + 1] : undefined;
const outDir = resolve(args.find((a, i) => !a.startsWith("--") && (onlyAt < 0 || i !== onlyAt + 1)) ?? join(tmpdir(), "kesher-phone-app-check"));
const pw = process.env.PLAYWRIGHT_MODULE ? (await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href)).default : createRequire(join(root, "package.json"))("playwright");
const executablePath = process.env.CHROME_PATH ?? (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);
// The pages load bundles made from the shared code (not in git).
if (!existsSync(join(www, "vendor", "study-core.js"))) execFileSync(process.execPath, [join(root, "apps", "android", "scripts", "vendor.mjs")], { stdio: "inherit" });

const ORIGIN = "https://kesher.test";
const PC = "http://my-very-long-computer-name.tail1234.ts.net:7777";
const LONG_EN = "A very long name that must wrap inside its box on a narrow phone screen";
const LONG_HE = "שם ארוך מאוד בעברית שחייב לעטוף בתוך הקופסה שלו במסך צר של טלפון";
const WORD = "averyveryverylongunbrokenidentifier_averyveryverylongunbrokenidentifier";
const now = Date.now();

const lecture = (n) => ({ id: `l${n}`, title: n % 2 ? `${LONG_HE} ${n}` : `${LONG_EN} ${n}`, date: "2026-12-01", text: `${LONG_HE}. ${LONG_EN}. ${WORD}. `.repeat(12), summary: n === 1 ? `- ${LONG_HE}\n- ${LONG_EN}\n- ${WORD}` : "", terms: [{ term: "Pharmacokinetics", def: LONG_HE }, { term: WORD, def: LONG_EN }] });
const card = (n) => ({ id: `k${n}`, front: `${n % 2 ? LONG_HE : LONG_EN}?`, back: n === 1 ? WORD : LONG_HE, format: "text", createdAt: now, due: new Date(now - 1000).toISOString(), fsrs: { due: new Date(now - 1000).toISOString(), stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0, reps: 0, lapses: 0, state: 0, learning_steps: 0 }, lectureId: "l1" });
const STUDY = { courses: [1, 2, 3].map((i) => ({ id: `c${i}`, name: i === 2 ? LONG_EN : i === 3 ? WORD : `${LONG_HE} (פרמקולוגיה)`, createdAt: now, field: "nursing", examDate: new Date(now + 3 * 86400000).toISOString().slice(0, 10), lectures: [lecture(1), lecture(2)], cards: [card(1), card(2), card(3)], reviews: [], quizzes: [] })) };

const CHATS = [1, 2, 3, 4].map((i) => ({ id: `chat${i}`, title: i === 1 ? LONG_HE : i === 2 ? LONG_EN : i === 3 ? WORD : "Short", url: "api:openai/gpt-a-very-long-model-name-preview-2026-12-01", name: "gpt-a-very-long-model-name-preview-2026-12-01 · OpenAI", updatedAt: now - i * 86400000, ...(i === 1 ? { pinned: true } : {}) }));
const MESSAGES = [
  { role: "user", content: `${LONG_HE}? ${WORD}` },
  { role: "assistant", content: `${LONG_EN}. ${LONG_HE}.\n${WORD}` },
];
/** The long text in the screen's own language (what the app itself would say there). */
const long = (lang) => (lang === "he" ? LONG_HE : LONG_EN);
const STORE = (lang) => ({
  lang,
  "kesherai-user-name": "Alexandra-Margarethe Konstantinopolsky",
  "kesher-address": "f",
  "kesherai-server": `${PC}/?token=t1`,
  "kesherai-computers": JSON.stringify([{ token: "t1", name: LONG_EN, links: [PC], lastUsed: new Date(now).toISOString(), gpu: "RTX 4090" }, { token: "t2", name: LONG_HE, links: [PC], lastUsed: new Date(now).toISOString() }, { token: "t3", name: WORD, links: [PC] }]),
  "kesherai-phone-chats": JSON.stringify(CHATS),
  "kesherai-phone-chats-v": "1",
  "kesherai-phone-v": "2",
  "kesherai-phone-mt": "1",
  "kesherai-phone-msgs:chat1": JSON.stringify(MESSAGES),
  "kesherai-pc-chats": JSON.stringify([{ id: "p1", title: LONG_HE, updatedAt: new Date(now).toISOString(), kind: "chat" }, { id: "p2", title: WORD, updatedAt: new Date(now).toISOString(), kind: "code" }]),
  "kesherai-study": JSON.stringify(STUDY),
  "kesherai-phone-fast:litert-community/gemma-4-E2B-it-litert-lm": JSON.stringify({ name: "gemma-4-e2b.litertlm", size: 2.6e9 }),
});

/** Every native plugin the pages ask for, with a full answer (runs in the browser, before the page's scripts). */
const plugins = ({ store, LONG_EN, LONG_HE, WORD }) => {
  if (!sessionStorage.getItem("seeded")) {
    localStorage.clear();
    for (const [k, v] of Object.entries(store)) localStorage.setItem(k, v);
    sessionStorage.setItem("seeded", "1");
  }
  const table = {
    KesherLlm: {
      list: { models: ["stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf", "ggml-small-q5_1.bin", "gemma-4-e2b.litertlm"].map((name) => ({ name, size: 2e9 })) },
      health: { storageTotal: 256e9, storageFree: 12e9, ramTotal: 12e9, ramFree: 1e9, lowMemory: true, batteryPercent: 76, batteryTempC: 41.5, charging: true, modelsBytes: 6e9 },
      lockState: { needed: false, on: false, available: true },
      trash: { supported: true, filesAccess: true, items: 1234, bytes: 3.4e9 },
      apps: { usageAccess: false, apps: [LONG_EN, LONG_HE, WORD, "Chess"].map((name, i) => ({ name, package: `p${i}`, game: i % 2 === 0, appBytes: 3e9, dataBytes: 1e9, cacheBytes: 8e8, lastUsed: Date.now() - 9e8 })) },
    },
    OnDeviceModel: { status: { status: "available", available: true, state: "available" } },
    KesherImage: { available: { available: true } },
    KesherSpeech: { available: { available: true, languages: ["he-IL", "en-US"], offline: true }, voices: { voices: [] }, whisperAvailable: { available: true }, recState: { recording: false, pieces: [] } },
    KesherUpdater: { check: { available: true, currentName: "0.6.611 (1234)", latestName: "0.6.612 (1240)", apkUrl: "https://kesher.test/a.apk", changes: [{ t: 9e9, subject: LONG_EN, he: LONG_HE }, { t: 9e9, subject: WORD, he: WORD }] } },
    KesherNotify: { status: { permission: false, live: true }, crashLog: { native: { name: "crash-1", at: Date.now(), text: `java.lang.IllegalStateException: ${WORD}\n  at ai.kesher.${WORD}` } }, otherAccess: { granted: false }, otherList: { items: [] } },
    KesherTailscale: {},
    KesherShare: { take: {} },
    BarcodeScanner: { isGoogleBarcodeScannerModuleAvailable: { available: true } },
    WakeOnLan: { scan: { devices: [] } },
    KesherGoogle: {},
    KesherScreen: {},
    App: {},
  };
  const plugin = (answers) => new Proxy({}, { get: (_, k) => (k === "then" ? undefined : k === "addListener" ? () => Object.assign(Promise.resolve({ remove() {} }), { remove() {} }) : k === "providersGet" || k === "providersSet" || k === "providersOwnSet" ? undefined : () => Promise.resolve(structuredClone(answers[k] ?? {}))) });
  window.Capacitor = { isNativePlatform: () => true, Plugins: Object.fromEntries(Object.entries(table).map(([n, a]) => [n, n === "CapacitorHttp" ? undefined : plugin(a)])) };
  localStorage.setItem("kesherai-phone-providers", JSON.stringify([{ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "x" }, { id: "custom", name: `${LONG_EN}`, baseUrl: `https://${WORD}.example.com/v1`, apiKey: "x" }]));
  localStorage.setItem("kesherai-phone-api", localStorage.getItem("kesherai-phone-providers"));
  void LONG_HE;
};

/** Finds the problems on the screen now (runs in the browser). */
const measure = () => {
  const W = innerWidth;
  const out = new Set();
    // Also false for what is inside a closed <details>.
  const shown = (el) => getComputedStyle(el).display === "contents" || el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/)[0]}` : ""} "${(el.textContent || el.getAttribute("aria-label") || el.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 30)}"`;
  // An open sheet, menu or live call covers the page: only it is looked at.
  const over = [...document.querySelectorAll("#live, .sheet, .plus-menu, .acc-pop, body.kd-open .kd-panel, [aria-modal=true]:not(.sheet):not(.plus-menu)")].find((el) => shown(el) && el.getBoundingClientRect().height > 0);
  const scope = over ?? document.body;
  /** A box as far as it can be seen: cut by every ancestor that scrolls or clips. */
  const clip = (el, r) => {
    let { left, right, top, bottom } = r;
    let side = false;
    // The box's own clipping counts for its text (an ellipsis), every ancestor's for both.
    for (let p = getComputedStyle(el).overflowX === "visible" ? el.parentElement : el; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const b = p.getBoundingClientRect();
      if (p !== el && /auto|scroll/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) side = true;
      left = Math.max(left, b.left); right = Math.min(right, b.right);
      // What a page scrolls to is still there: only a box that cannot scroll hides what is above or below it.
      if (!/auto|scroll/.test(cs.overflowY)) { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom); }
    }
    return { left, right, top, bottom, side };
  };
  const layer = (el) => {
    // A bar that stays, or the inside of something that scrolls, is its own layer: what passes under it is not on it.
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/fixed|sticky/.test(cs.position) || (p !== el && /auto|scroll/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1)) return p;
    }
    return document.body;
  };
  const items = [];
  const CONTROL = "button, a[href], select, textarea, summary, input:not([type=hidden]):not([type=file]), [role=button], [role=switch], [role=radio], [role=tab]";
  if (document.documentElement.scrollWidth > W + 1) out.add(`page scrolls sideways by ${document.documentElement.scrollWidth - W}px`);
  for (const el of [scope, ...scope.querySelectorAll("*")]) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    if (["SCRIPT", "STYLE", "OPTION", "BR"].includes(el.tagName) || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.display === "contents" || r.width < 2) continue;
    const seen = clip(el, r);
    const text = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    // A row that scrolls sideways is on purpose only for the tab and computer strips and for code.
    if (/auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && !el.matches(".cats, .kd-pcs, .c-filters, pre, textarea, input")) out.add(`scrolls sideways by ${el.scrollWidth - el.clientWidth}px: ${name(el)}`);
    if (!seen.side && el !== scope) {
      const parent = el.parentElement.getBoundingClientRect();
      const pcs = getComputedStyle(el.parentElement);
      if (r.right > W + 1 || r.left < -1) out.add(`off-screen: ${name(el)} (${Math.round(r.left)}..${Math.round(r.right)})`);
      else if (!/fixed|absolute/.test(cs.position) && pcs.display !== "contents" && parent.width > 0 && (r.right > parent.right + 2 || r.left < parent.left - 2)) out.add(`past its box: ${name(el)} (${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(parent.left)}..${Math.round(parent.right)})`);
    }
    // Words that stick out of the top or bottom of a framed row (a row squeezed lower than its text).
    const up = el.parentElement;
    if (text.length && up && up !== document.body && cs.position === "static" && parseFloat(getComputedStyle(up).borderTopWidth) > 0 && getComputedStyle(up).overflowY === "visible") {
      const f = up.getBoundingClientRect();
      if (r.bottom > f.bottom + 2 || r.top < f.top - 2) out.add(`past its box (height): ${name(el)}`);
    }
    if (text.length && cs.display !== "inline" && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== "ellipsis" && !/auto|scroll/.test(cs.overflowX)) out.add(`text cut: ${name(el)}`);
    if (text.length && el.tagName !== "PRE" && cs.direction === "ltr" && /^[^\p{L}]*[֐-׿]+\s+[֐-׿]/u.test(text.map((n) => n.textContent).join("")) && cs.unicodeBidi !== "plaintext") out.add(`Hebrew laid out left to right: ${name(el)}`);
    if (el.matches(CONTROL) && !el.disabled) {
      const inline = cs.display === "inline";
      const box = el.matches("input[type=checkbox], input[type=radio]") && el.closest("label") ? el.closest("label").getBoundingClientRect() : r;
      if (!inline && (box.height < 43.5 || box.width < 43.5)) out.add(`small target ${Math.round(box.width)}x${Math.round(box.height)}: ${name(el)}`);
    }
    // A line of words squeezed into a narrow column, and a time or date field too narrow to read.
    if (text.map((n) => n.textContent.trim()).join("").length > 6 && r.width < 60 && r.height > r.width * 2.5 && !/vertical/.test(cs.writingMode)) out.add(`squeezed text ${Math.round(r.width)}x${Math.round(r.height)}: ${name(el)}`);
    if ((el.matches("input[type=time]") && r.width < 115) || (el.matches("input[type=date]") && r.width < 140)) out.add(`field too narrow ${Math.round(r.width)}: ${name(el)}`);
    if (el.matches("select") && r.width < 90) out.add(`field too narrow ${Math.round(r.width)}: ${name(el)}`);
    // What must not sit on top of each other: lines of text, and controls and pictures.
    const rects = [];
    for (const n of text) {
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) rects.push(clip(el, { left: q.left, right: q.right, top: q.top + q.height * 0.15, bottom: q.bottom - q.height * 0.15 }));
    }
    if (el.matches("input:not([type=file]), select, textarea, button, img, svg, video")) rects.push(seen);
    for (const q of rects) if (q.right - q.left > 1 && q.bottom - q.top > 1) items.push({ el, q, layer: layer(el) });
  }
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (a.layer !== b.layer || a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const x = Math.min(a.q.right, b.q.right) - Math.max(a.q.left, b.q.left);
      const y = Math.min(a.q.bottom, b.q.bottom) - Math.max(a.q.top, b.q.top);
      if (x > 2 && y > 2) out.add(`overlap: ${name(a.el)} with ${name(b.el)}`);
    }
  }
  return [...out].slice(0, 40);
};

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm", ".json": "application/json" };
const serve = async (route) => {
  const url = new URL(route.request().url());
  if (url.origin === ORIGIN) {
    if (url.pathname === "/google-client.json") return route.fulfill({ json: { clientId: "x", clientSecret: "x" } });
    if (url.pathname === "/build.json") return route.fulfill({ json: { commit: "abc", date: 1 } });
    const body = await readFile(join(www, decodeURIComponent(url.pathname))).catch(() => null);
    return body ? route.fulfill({ body, contentType: TYPES[extname(url.pathname)] ?? "application/octet-stream" }) : route.fulfill({ status: 404, body: "" });
  }
  if (url.pathname.endsWith("/chat/completions")) {
    // "wait" is never answered, so the next message is queued.
    if (route.request().postData()?.includes('"content":"wait"')) return;
    const asked = "```questions\n" + JSON.stringify([{ question: `${LONG_HE}?`, options: [LONG_EN, LONG_HE, WORD, "OK"], multi: true }]) + "\n```";
    return route.fulfill({ contentType: "text/event-stream", headers: { "access-control-allow-origin": "*" }, body: `data: ${JSON.stringify({ choices: [{ delta: { content: `${LONG_EN}\n${asked}` } }] })}\n\ndata: [DONE]\n\n` });
  }
  const json = (j) => route.fulfill({ json: j, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
  if (url.pathname.endsWith("/models")) return json({ data: [{ id: "gpt-a-very-long-model-name-preview-2026-12-01" }, { id: WORD }, { id: "o5-mini" }] });
  if (url.pathname.includes("/api/providers/sync")) return json([]);
  if (url.hostname === "huggingface.co") return json([{ path: "model-q4_k_m.gguf", size: 9e8 }]);
  return route.abort();
};

/** The screens: an address, then what to press or show. */
const click = (sel) => async (page) => { await page.locator(sel).first().click({ timeout: 3000 }); };
const SCREENS = [
  { id: "home", url: "local.html" },
  { id: "more", url: "local.html", run: click('#appTabs [data-go="more"]') },
  { id: "tools", url: "local.html", run: async (page, lang) => {
    await click('#appTabs [data-go="more"]')(page);
    await page.locator("#moreView button").filter({ hasText: lang === "he" ? "כל הכלים" : "All tools" }).click();
  } },
  { id: "on-phone", url: "local.html", run: click('#appTabs [data-go="phone"]') },
  { id: "settings", url: "local.html?tab=settings" },
  { id: "settings-all-shown", url: "local.html?tab=settings", run: async (page, lang) => {
    await page.evaluate(() => { for (const el of document.querySelectorAll("#settingsView [hidden]")) el.hidden = false; });
    await page.locator("#setUpdate").click();
    await page.evaluate(([he, word]) => { document.getElementById("logMsg").textContent = `${he} ${word}`; }, [long(lang), WORD]);
  } },
  { id: "home-update", url: "local.html", run: async (page) => { await page.evaluate(() => { for (const id of ["phoneUpdate", "updBarWrap", "pcNote"]) { const el = document.getElementById(id); if (el) el.hidden = false; } }); } },
  { id: "chats", url: "local.html?tab=chats" },
  { id: "chats-select", url: "local.html?tab=chats", run: async (page) => {
    const b = await page.locator("#chatList > * >> visible=true").nth(1).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(800);
    await page.mouse.up();
  } },
  { id: "models-chat", url: "local.html?tab=chat" },
  { id: "models-images", url: "local.html?tab=images" },
  { id: "models-voice", url: "local.html?tab=voice" },
  { id: "models-api", url: "local.html?tab=api" },
  { id: "models-health", url: "local.html?tab=health" },
  { id: "models-health-apps", url: "local.html?tab=health", run: click("#phLoad") },
  { id: "chat", url: "local.html?c=chat1" },
  { id: "chat-plus", url: "local.html?c=chat1", run: click("#plus") },
  { id: "chat-switch", url: "local.html?c=chat1", run: click("#modelSwitch") },
  { id: "chat-long-input", url: "local.html?c=chat1", run: async (page, lang) => {
    await page.locator("#input").fill(`${LONG_HE}\n${WORD}`);
    await page.evaluate(([he, word]) => {
      document.getElementById("status").textContent = `${he} ${word}`;
      for (const id of ["queue", "attachRow", "tuneBar"]) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.hidden = false;
        if (id === "tuneBar") el.querySelector("span").textContent = `${he} ${word}`;
      }
    }, [long(lang), WORD]);
  } },
  // A made-up model answers: questions card, answer buttons, and (while it "thinks") a queued message and a file.
  { id: "chat-answered", url: "local.html?c=chat1", run: async (page, lang) => {
    await page.locator("#input").fill(long(lang));
    await page.locator("#send").click();
    await page.locator(".q-card").waitFor({ timeout: 8000 });
  } },
  { id: "chat-queue", url: "local.html?c=chat1", run: async (page, lang) => {
    await page.locator("#input").fill("wait");
    await page.locator("#send").click();
    await page.waitForTimeout(300);
    await page.locator("#input").fill(`${long(lang)} ${WORD}`);
    await page.locator("#send").click();
    await page.locator("#filePick").setInputFiles({ name: `${WORD}.txt`, mimeType: "text/plain", buffer: Buffer.from(long(lang)) });
  } },
  { id: "live", url: "local.html?c=chat1", run: async (page, lang) => {
    await page.evaluate((text) => {
      for (const id of ["live", "liveScreenBtn"]) document.getElementById(id).hidden = false;
      document.getElementById("liveWho").textContent = "gpt-a-very-long-model-name-preview-2026-12-01";
      for (const id of ["liveState", "livePrev", "liveSaid"]) document.getElementById(id).textContent = text;
    }, long(lang));
  } },
  { id: "study-empty", url: "local.html?tab=study", run: async (page) => {
    await page.evaluate(() => localStorage.setItem("kesherai-study", JSON.stringify({ courses: [] })));
    await page.reload();
  } },
  { id: "menu", url: "local.html", run: async (page) => { await page.evaluate(() => document.body.classList.add("kd-open")); } },
  { id: "study", url: "local.html?tab=study" },
  { id: "connect", url: "index.html?switch=1" },
  { id: "connect-all-shown", url: "index.html?switch=1", run: async (page, lang) => {
    await page.locator("details.more > summary").click();
    await page.evaluate(([he, word]) => {
      for (const id of ["update", "updateProgress", "cloudCard", "crash", "notify", "tsBox", "found", "google", "googleNote", "changes", "notifyAllow"]) { const el = document.getElementById(id); if (el) el.hidden = false; }
      document.getElementById("updateText").textContent = `${he} 0.6.612`;
      document.getElementById("changeList").innerHTML = `<li dir="auto">${he}</li><li dir="auto">${word}</li>`;
      document.getElementById("status").textContent = `${he} ${word}`;
      document.getElementById("notifyState").textContent = he;
      document.querySelector("#crash summary").textContent = he;
      document.getElementById("found").innerHTML = `<button type="button" class="primary">${word}</button>`;
    }, [long(lang), WORD]);
  } },
  { id: "connect-account", url: "index.html?switch=1", run: click("#accBtn") },
  { id: "more-link", url: "local.html?tab=more" },
  { id: "cloud", url: "cloud.html" },
];
/** Screens of Study, reached by pressing what each screen offers (nothing that deletes). */
const STUDY_PATHS = [
  ...["חזרה על", "חישובי", "ערכי", "השבוע", "ההתקדמות", "מערכת", "ציונים", "אנגלית", "הטבות", "שאלה על"].map((t) => ({ id: `study-home-${t}`, path: [t] })),
  { id: "study-course", path: ["פתח"] },
  ...["חזרה (", "בוחן", "שאלי", "סיכום הקורס", "כלים", "מילון", "תרופות", "מה עובד", "🎙"].map((t) => ({ id: `study-course-${t}`, path: ["פתח", t] })),
  { id: "study-lecture", path: ["פתח", "פתח"] },
  { id: "study-review-answer", path: ["חזרה על", "הצג"] },
  { id: "study-quiz-open", path: ["פתח", "בוחן", "בסגנון"] },
];
const EN = { "חזרה על": "Review ", "חישובי": "Medication calc", "ערכי": "Lab values", "השבוע": "My week", "ההתקדמות": "My progress", "מערכת": "Timetable", "ציונים": "Grades", "אנגלית": "Academic", "הטבות": "Student benefits", "שאלה על": "A question about", "פתח": "Open", "חזרה (": "Review (", "בוחן": "Quiz", "שאלי": "Ask the course", "סיכום הקורס": "Course summary", "כלים": "Field tools", "מילון": "Glossary", "תרופות": "Drugs", "מה עובד": "What works", "🎙": "🎙", "הצג": "Show", "בסגנון": "Licensing" };
for (const s of STUDY_PATHS) {
  SCREENS.push({ id: s.id, url: "local.html?tab=study", run: async (page, lang) => {
    for (const t of s.path) {
      // "Open" alone: the home screen also has "Open a course file".
      const want = t === "הצג" ? /תשובה|Show answer/ : t === "פתח" ? /^(פתח|פתחי|Open)$/ : lang === "he" ? t : EN[t];
      // Hebrew is rewritten to the form of address (כתבי / כתוב), so match on a start of the label.
      const b = page.locator("#studySection button >> visible=true").filter({ hasText: want }).first();
      await b.click({ timeout: 3000 });
      await page.waitForTimeout(250);
    }
  } });
}

await mkdir(outDir, { recursive: true });
const browser = await pw.chromium.launch({ args: ["--no-proxy-server"], ...(executablePath ? { executablePath } : {}) });
let found = 0;
/** Every screen in one language at one width; the four run side by side. */
const run = async (lang, width) => {
    for (const s of SCREENS) {
      if (only && !s.id.includes(only)) continue;
      const context = await browser.newContext({ viewport: { width, height: 780 }, hasTouch: true, isMobile: true, locale: lang === "he" ? "he-IL" : "en-GB", serviceWorkers: "block" });
      await context.route("**/*", serve);
      await context.addInitScript(plugins, { store: STORE(lang), LONG_EN, LONG_HE, WORD });
      const page = await context.newPage();
      page.on("dialog", (d) => void d.dismiss());
      const problems = [];
      page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
      try {
        await page.goto(`${ORIGIN}/${s.url}`);
        await page.waitForTimeout(700);
        if (s.run) await s.run(page, lang);
        await page.waitForTimeout(500);
        problems.push(...(await page.evaluate(measure)));
        await page.screenshot({ path: join(outDir, `${s.id}-${lang}-${width}.png`), fullPage: true });
      } catch (e) {
        problems.push(`could not open: ${String(e.message).split("\n")[0]}`);
      }
      if (problems.length) {
        found += problems.length;
        console.log(`\n${s.id} ${lang} ${width}\n  ${problems.join("\n  ")}`);
      }
      await context.close();
    }
};
await Promise.all(["he", "en"].flatMap((lang) => [390, 360].map((width) => run(lang, width))));
await browser.close();
console.log(`\n${found} finding(s). Pictures: ${outDir}`);
process.exit(found ? 1 : 0);
