/* global window, document, localStorage, getComputedStyle, innerWidth -- the functions passed to page.evaluate run in the browser */
// UI check of the screens that were built before anyone opened them in a browser (Roee's rule: no text may escape its
// box, 390 px phone and 1280 px computer, Hebrew (RTL) and English, touch targets of at least 40 px on the phone).
//
// The real server starts on an empty temp data folder (nothing personal, no model starts) and a headless Chrome opens
// each screen with a few made-up API answers (long Hebrew and English names, a game running, a watch in each step).
// For every screen x language x width it saves a picture, then lists: sideways scrolling of the page, an element that
// is wider than its parent or leaves the screen, text cut off in its own box, and (on the phone) buttons, links and
// fields under 40 px. Exit code 1 on any finding.
//
// Usage: node scripts/ui-overflow-check.mjs [outDir] [--only <screen id>]
//   needs `pnpm build:packages` and the web build (`pnpm --filter @kesher/web build`).
//   Browser: CHROME_PATH, else /usr/bin/google-chrome when it exists, else Playwright's own Chromium.
//   Playwright: found as a dependency, or set PLAYWRIGHT_MODULE to its index.js.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args[onlyAt + 1] : undefined;
const outDir = resolve(args.find((a, i) => !a.startsWith("--") && (onlyAt < 0 || i !== onlyAt + 1)) ?? join(tmpdir(), "kesher-ui-overflow"));
const port = 7992;
const base = `http://127.0.0.1:${port}`;
const pw = process.env.PLAYWRIGHT_MODULE ? (await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href)).default : createRequire(join(root, "package.json"))("playwright");
const executablePath = process.env.CHROME_PATH ?? (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

const LONG_EN = "averyveryverylongunbrokenidentifier_".repeat(4) + " and a long sentence that must wrap inside its box on a phone";
const LONG_HE = "שם ארוך מאוד של מחשב בעברית שחייב לעטוף בתוך הקופסה שלו ".repeat(3) + "ו".repeat(60);
const now = Date.now();

/** A made-up chat: its summary, session and events (the check's KesherAI has no model, so it cannot make a real one). */
const CHAT = { id: "ui-overflow", title: "UI check", kind: "chat", projectId: null, modelId: "device-pc2/big-model", mode: "auto-edit", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() };
const SESSION = { id: CHAT.id, status: "idle", modelId: CHAT.modelId, mode: CHAT.mode, pendingApprovals: [], pendingQuestions: [], canUndo: false, grants: [] };
const at = new Date(now).toISOString();

/** A chat with one status-tool step (its card shows in the message). */
const chatWith = (tool, kind, data) => ({
  ...CHAT,
  session: SESSION,
  events: [
    { seq: 1, at, type: "user", text: "Where does heavy work run?" },
    { seq: 2, at, type: "tool_call", callId: "c1", name: tool, input: {} },
    { seq: 3, at, type: "tool_result", callId: "c1", name: tool, ok: true, output: "ok", surface: { kind, data } },
    { seq: 4, at, type: "assistant", turn: 1, text: "Here it is." },
  ],
});

const STUDY_QUESTIONS = [0, 1].map((n) => ({ q: `${n ? LONG_HE : LONG_EN}?`, options: [], answer: -1, explain: n ? LONG_HE : LONG_EN }));
const STUDY_GRADES = [
  { score: 80, covered: [LONG_EN, "short point"], missing: [LONG_HE], feedback: LONG_HE, source: "model" },
  { score: 30, covered: [], missing: [LONG_EN, LONG_HE], feedback: LONG_EN, source: "rules" },
];
const QUIZ = { id: "q1", t: now, questions: STUDY_QUESTIONS, kind: "case" };
const QUIZ_DONE = { ...QUIZ, score: 1, answers: [], texts: [LONG_EN, LONG_HE], marks: [1, 0], feedback: ["a", "b"], grades: STUDY_GRADES };
const COURSE = { course: { id: "c1", name: LONG_HE, createdAt: now }, lectures: [{ id: "l1", title: LONG_EN, t: now, chars: 5000, status: "ready" }], cards: 3, due: 1, drugs: [], quizzes: [], plan: null };

/** Made-up API answers (first match wins; GET only unless the entry says `any`). */
const MOCKS = [
  [/\/api\/engines\/auto-setup/, () => ({ installOn: true, engineInstalled: true, consentGb: 40, model: "too-big", starter: { name: LONG_EN, sizeGb: 83.6 }, choices: [0, 8, 16, 32, 64, 84] })],
  [/\/api\/cluster\/status/, () => ({ rows: [
    { id: "me", name: LONG_EN, state: "self", role: "runs", capacityGb: 24, light: false, busy: false },
    { id: "d2", name: LONG_HE, state: "wired", role: "part", capacityGb: 48.5, rttMs: 2, light: false, busy: true },
    { id: "d3", name: "Laptop", state: "wifi", role: "idle", capacityGb: 8, rttMs: 18, light: true, busy: true },
    { id: "d4", state: "offline", role: "idle", capacityGb: 16, light: false, busy: false },
  ], placement: { kind: "none", why: "game-running" }, choice: "device-d2", refused: "game-running", multi: true })],
  [/\/api\/devices\/target/, () => ({ target: "peer", reason: "game", heavy: true, id: "device-d2", name: LONG_EN, runOn: "device-d2", refused: "game", note: LONG_HE, me: LONG_EN, here: { ramMb: 65536, vramMb: 24576, power: "ac", game: true } })],
  [/\/api\/devices$/, () => ({ devices: [
    { id: "device-d2", name: LONG_EN, me: false, online: true, profile: { ramMb: 32768, vramMb: 12288, power: "battery", battery: true } },
    { id: "device-d3", name: LONG_HE, me: false, online: false, asleepSince: at, profile: { ramMb: 8192, game: true } },
    { id: "me", name: "PC", me: true, online: true, profile: { ramMb: 65536, vramMb: 24576, power: "ac", game: true } },
  ] })],
  [/\/api\/providers$/, () => [{ id: "device-pc2", name: `${LONG_EN} (your computer)` }, { id: "device-pc3", name: LONG_HE }, { id: "llamacpp", name: "llama.cpp" }]],
  [/\/api\/models$/, () => ({ errors: [], models: [
    { id: "device-pc2/big-model", providerId: "device-pc2", providerModelId: "big-model", name: LONG_EN, category: "chat", location: "server" },
    { id: "device-pc3/x", providerId: "device-pc3", providerModelId: "x", name: "x", category: "chat", location: "server" },
    { id: "llamacpp/local", providerId: "llamacpp", providerModelId: "local", name: "local", category: "chat", location: "local" },
  ] })],
  [/\/api\/models\/local$/, () => [{ name: `${LONG_EN}.gguf`, path: `/models/${LONG_EN}.gguf`, sizeBytes: 3e10, gguf: true, category: "chat" }]],
  [/\/api\/models\/load-settings\?/, () => ({ settings: { ctx: 32768, cpuMoe: 12 } })],
  [/\/api\/models\/moe-tune$/, () => ({ saved: { [`${LONG_EN}.gguf`]: { cpuMoe: 12, source: "plan", at: now, tokensPerSecond: 31.5 } }, build: "b9999", run: { model: `${LONG_EN}.gguf`, status: "failed", step: 2, steps: 6, gameStopped: true, error: "A game is running: tuning refused." } })],
  [/\/api\/downloads$/, () => [
    { id: "d1", label: `${LONG_EN}/${LONG_EN}.gguf`, url: "https://huggingface.co/x/a.gguf", dest: "models/a.gguf", status: "downloading", received: 6e9, total: 16e9, speed: 4e7, startedAt: now },
    { id: "d2", label: LONG_HE, url: "https://huggingface.co/x/b.gguf", dest: "models/b.gguf", status: "queued", received: 0, total: 18e9, speed: 0, position: 1, startedAt: now },
    { id: "d3", label: LONG_EN, url: "https://huggingface.co/x/c.gguf", dest: "models/c.gguf", status: "done", received: 2e9, total: 2e9, speed: 0, startedAt: now },
    { id: "d4", label: LONG_HE, url: "https://huggingface.co/x/d.gguf", dest: "models/d.gguf", status: "failed", received: 1, total: 9e9, speed: 0, error: LONG_EN, startedAt: now },
  ]],
  [/\/api\/personas$/, () => ({ personas: [{ id: "p1", name: LONG_EN, icon: "🤖", instructions: LONG_HE, sources: [{ title: LONG_EN, url: `https://example.com/${"a".repeat(120)}` }], updatedAt: now }], templates: [] })],
  [/\/api\/study\/courses\/c1$/, () => COURSE],
  [/\/api\/study\/courses$/, () => [COURSE.course]],
  // Updates page: a held-back update with named waits, a failed update in parts, a rolled-back version (board UpdateWaitsFor / UpdateInParts).
  [/\/api\/updates\/ready$/, () => ({ chats: 2, selfWork: true, downloads: 1, study: 0, agentTask: LONG_EN, engineBusy: 0, whenFree: true,
    wait: { waitingSince: now - 600_000 }, guard: { bad: ["0.6.580"], lastRollback: { from: "0.6.580", to: "0.6.579", at: now - 3_600_000, reason: LONG_EN, reinstalled: true } },
    waits: { holding: 3, canForce: true, items: [
      { kind: "chat", id: "c1", name: LONG_HE, holds: true }, { kind: "download", name: `${LONG_EN}.gguf`, holds: true }, { kind: "self-work", name: LONG_HE, holds: true }, { kind: "build", name: "web", holds: false },
    ] } })],
  [/\/api\/updates\/waiting$/, () => ({ holding: 1, canForce: true, items: [{ kind: "download", name: `${LONG_EN}.gguf`, holds: true }] })],
  [/\/api\/updates\/parts$/, () => ({ available: true, phase: "failed", running: { version: "0.6.581", fromParts: true }, error: LONG_EN, fallback: true })],
  [new RegExp(`/api/conversations/${CHAT.id}-(sched|device)$`), null], // placeholder, replaced below per screen
];

/** The publish folder's answer with a half-uploaded Drive copy: long design names, long errors, many designs (check for overflow). */
const PUBLISH_DRIVE_MOCK = [
  [/\/api\/design-proposals\/publish-folder$/, () => ({
    dir: `C:\\Users\\someone\\${"very-long-folder-name-".repeat(4)}`, isDefault: false, check: { exists: true, writable: true, reason: "", looksLikeDrive: false }, approved: 3,
    lastBatch: { batchId: "b-20261210-1", at, dir: "C:\\x\\publish", written: 8, failed: [] }, drive: { available: true, on: true }, incoming: [],
    lastDrive: {
      uploaded: 20, total: 34, link: "https://drive.google.com/drive/folders/top1",
      designs: Array.from({ length: 8 }, (_, i) => ({ folder: `${i % 2 ? "ScreenWithAVeryLongNameThatMustWrap" : LONG_EN.slice(0, 50)}-t${i}`, link: "https://drive.google.com/drive/folders/f" + i, board: "https://drive.google.com/file/d/b" + i + "/view" })),
      pending: Array.from({ length: 5 }, (_, i) => ({ file: `Design-t${i}/${"long-file-name-".repeat(3)}.png`, error: i % 2 ? LONG_HE : LONG_EN })),
    },
  })],
];

/** The weekly editor's real server answers need no mock; these are the POSTs the study quiz makes. */
const POSTS = [
  [/\/api\/study\/courses\/c1\/quiz$/, () => QUIZ],
  [/\/api\/study\/courses\/c1\/quiz\/q1\/open-answers$/, () => QUIZ_DONE],
];

/** A watch app in `step`, as the phone's own plugin would report it (injected before the page loads). */
const wearPlugin = (step) => {
  const state = { step, status: "IDLE", percent: 0, askOnWatch: true, canNext: true, canBack: true, revision: 1, watchName: "Galaxy Watch with a very long name 7 Pro", watchChecked: true, phoneOnWifi: true, paired: false, installed: false, pairAddress: "192.168.100.250:37123", connectAddress: "192.168.100.250:41235", watchAppFound: true, watchVersion: 3, phoneSupported: true, bundled: { available: true, versionCode: 4, versionName: "0.6.611" }, detail: "x".repeat(120) };
  const ok = () => Promise.resolve(state);
  window.Capacitor = { Plugins: { KesherWearInstall: { state: ok, check: ok, next: ok, back: ok, retry: ok, restart: ok, skipPairing: ok, discover: ok, pair: ok, install: ok, addListener: () => ({ remove() {} }) } } };
};

/** Finds the problems in the page; run in the browser. `phone` also checks touch targets under `focus`. */
const measure = ({ phone, focus, rootSel }) => {
  const W = innerWidth;
  const out = new Set();
  const name = (el) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/)[0]}` : ""}${(el.closest("label") ?? el).textContent && (el.children.length < 3 || el.closest("label")) ? ` "${(el.closest("label") ?? el).textContent.trim().slice(0, 28)}"` : ""}`;
  const sideways = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (sideways > 1) out.add(`page scrolls sideways by ${sideways}px`);
  for (const el of document.querySelectorAll(`${rootSel || "#root"} *`)) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || cs.display === "none" || cs.display === "contents" || cs.visibility === "hidden") continue;
    let scrolls = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX)) { scrolls = true; break; }
    const inFocus = (!focus || !!el.closest(focus)) && !el.closest(".bar-btn, .bar-status, .appbar, header");
    // Touch targets: a button, link or field of the screen under test that is under 40 px (inline links in a sentence are exempt).
    if (phone && inFocus && cs.display !== "inline" && el.matches("button, a[href], select, textarea, summary, [role=button], [role=switch], [role=radio], [role=tab], input:not([type=hidden])")) {
      const box = el.matches("input[type=checkbox], input[type=radio]") && el.closest("label") ? el.closest("label").getBoundingClientRect() : r;
      if (Math.min(box.height, 9999) < 39.5 || (box.width < 39.5 && !el.matches("input[type=checkbox], input[type=radio]"))) out.add(`small-target ${name(el)} (${Math.round(box.width)}x${Math.round(box.height)})`);
    }
    if (scrolls || /auto|scroll/.test(cs.overflowX)) continue;
    const parent = el.parentElement?.getBoundingClientRect();
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    const cut = ownText && cs.overflowX === "visible" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && cs.display !== "inline";
    const outOfParent = cs.position !== "fixed" && !el.matches(".dl-count") && /* the top bar's download badge sits on its button's corner on purpose */ parent && parent.width > 0 && (r.right > parent.right + 2 || r.left < parent.left - 2) && getComputedStyle(el.parentElement).display !== "contents";
    const offScreen = r.right > W + 2 || r.left < -2;
    if (cut || outOfParent || offScreen) out.add(`${cut ? "text-cut " : ""}${outOfParent ? "past-parent " : ""}${offScreen ? "off-screen " : ""}${name(el)} (${Math.round(r.left)}-${Math.round(r.right)})`);
  }
  return [...out].slice(0, 12);
};

/** Seeds the check's own empty server through its API (long names, several states), once per screen that asks for it. */
const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json().catch(() => ({})), () => ({}));
const seedInbox = async () => {
  for (const [i, kind] of ["code", "code", "design", "research", "code"].entries()) {
    const made = await post("/api/task-inbox/tasks", { title: `${i % 2 ? LONG_HE : LONG_EN}`.slice(0, 190), goal: i % 2 ? LONG_HE : LONG_EN, kind, executor: i === 3 ? "gemini" : "claude", risk: "low", check: "" });
    if (made.id && i === 1) await post(`/api/task-inbox/tasks/${made.id}/block`, { reason: LONG_EN });
  }
};
const seedResearch = async () => {
  for (const [i, deep] of [false, false, true].entries()) await post("/api/gemini-reader/prompts", { topic: `${i % 2 ? LONG_HE : LONG_EN}`.slice(0, 190), ...(deep ? { deep: true } : {}) });
};

/** Made-up answers for the Health and Settings cards: a busy processor, a game that tripped the light profile, many apps. */
const PROC_MOCKS = [
  [/\/api\/cpu-temp$/, () => ({ supported: true, installed: true, running: true, version: "0.9.4", task: true })],
  [/\/api\/guard$/, () => ({ config: { enabled: true, maxCpuPercent: 85, maxCpuTemp: 90, resumeCpuTemp: 80, cpuTempAuto: true }, cpuLimits: { tjmax: 95, slowAt: 80, stopAt: 84, resumeAt: 76, source: "table" }, cards: [], paused: false, cooling: false, system: { ramUsed: 6e9, ramTotal: 8e9, cpu: 91, cpuTemp: 86 }, cpuStage: "slow", waiting: 2, running: 1, systemHold: LONG_EN })],
  [/\/api\/cpu-pool$/, () => ({ available: true, settings: { enabled: true, keepLoaded: false, idleChat: 5, idleGate: 5, idleWatchdog: 10, idleTranslator: 5, idleEmbeddings: 5, unloadAfterMinutes: 5 }, threadsBudget: 16, throttle: "half", roles: [
    { role: "gate", model: `${LONG_EN}.gguf`, state: "loaded", threads: 4 }, { role: "chat", model: LONG_HE, state: "loading", threads: 8 }, { role: "translator", state: "off" }, { role: "embeddings", model: "e5", state: "loaded", threads: 2 }],
    procs: [{ pid: 4242, rssMb: 1843, privateMb: 1700, owner: "pool", role: "gate", model: `${LONG_EN}.gguf`, who: LONG_EN }, { pid: 4243, rssMb: 640, owner: "orphan", who: LONG_HE }, { pid: 4244, rssMb: 90, owner: "other", who: "other.exe" }] })],
];
const LIGHT_MOCK = [[/\/api\/light-profile$/, () => ({ on: true, enabled: true, apps: [LONG_EN, LONG_HE], why: [{ app: LONG_EN, kind: "gpu", value: 72, limit: 30, vramMb: 9000 }, { app: LONG_HE, kind: "fullscreen" }, { app: "game.exe", kind: "list" }], unloaded: [LONG_EN], freed: [LONG_EN, LONG_HE], chatOnCpu: true, waits: ["local-work", "cpu-models"], reloadAt: now + 600000, runsPaused: [], releaseMinutes: 3,
  settings: { enabled: true, unloadGpu: true, keepCpuPool: false, pauseInbox: true, reloadWhenDone: true, chatOnCpu: true, stopRuns: true, releaseMinutes: 3, programs: { [LONG_EN]: "light", [LONG_HE]: "ignore", "game.exe": "light" } } })]];
const CONTROL_MOCK = [[/\/api\/control\/settings$/, () => ({ mode: "skip", helperMode: "manual", skipAllowed: true, skipActs: false, stepBudget: 40, js: "ask", sensitive: [LONG_EN], blocked: [], browserPreferred: "auto" })], [/\/api\/control\/decisions/, () => ({ decisions: [] })]];
// The last stops for no progress (stuck-stops.ts) with long names, under the stuck-stop row.
const STUCK_MOCK = [[/\/api\/task-inbox\/stuck-stops$/, () => ({ stops: [{ kind: "chat", ref: "c-long", title: LONG_HE, minutes: 15, outcome: "waits", at: Date.now() - 60_000 }, { kind: "task", ref: "t-long", title: LONG_EN, minutes: 120, outcome: "requeue", at: Date.now() - 2 * 86_400_000 }] })]];
const ANSWERS_MOCK = [[/\/api\/notifications\/answers$/, () => ({ answers: [{ at: Date.now() - 60_000, kind: "approve", via: "watch", device: "Galaxy Watch with a very long name 7 Pro", risk: "normal", title: LONG_HE.slice(0, 80), ok: true }, { at: Date.now() - 3 * 3_600_000, kind: "deny", via: "ntfy", risk: "high", title: LONG_EN.slice(0, 80), ok: false }] })]];
const TIER_MOCKS = [
  [/\/api\/task-inbox\?/, () => ({ settings: {}, tasks: [{ id: "c-1", title: LONG_EN, status: "needs-approval", pending: { requestId: "c-1-1", what: `node scripts/${LONG_EN.replace(/\s+/g, "-")}.mjs`, why: LONG_HE, where: `agy/c-1-${LONG_EN.slice(0, 40).replace(/\s+/g, "-")}`, rule: "an unknown kind of step", until: Date.now() + 25 * 60_000, ruleKey: "cmd:node scripts/long.mjs" } }] })],
  [/\/api\/task-inbox\/step-rules$/, () => ({ rules: [{ key: `cmd:node scripts/${LONG_EN.replace(/\s+/g, "-")}.mjs`, tier: "always", at: 1 }, { key: "edit:packages/core/src/very/deep/folder/", tier: "blocked", at: 2 }] })],
];
const MEM_MOCK = [[/\/api\/pc-health\/app-memory$/, () => ({ processes: [{ pid: 1, type: "Main", name: LONG_EN, mb: 812.4 }, { pid: 2, type: "Window", name: LONG_HE, mb: 420 }, { pid: 3, type: "GPU", name: "GPU", mb: 310.2 }, ...[4, 5, 6, 7].map((n) => ({ pid: n, type: "Utility", name: `${LONG_EN.slice(0, 50)} ${n}`, mb: 90 + n }))], totalMb: 2100.3, source: "electron" })]];
const DRIVE_MOCK = [[/\/api\/pc-health\/disk\/drives$/, () => ({ drives: [
  { root: "C:\\", key: "c", label: "C:", system: true, free: 4e10, total: 5e11, indexed: true, scanning: false },
  { root: `E:\\${LONG_EN}`, key: "e", label: LONG_EN, system: false, free: 9e11, total: 2e12, indexed: false, scanning: true },
  { root: "D:\\", key: "d", label: LONG_HE, system: false, free: 1e9, total: 1e12, indexed: true, scanning: false }] })]];

const click = (page, re) => page.getByText(re).first().click({ timeout: 2500 }).catch(() => undefined);
const clickRole = (page, role, re) => page.getByRole(role, { name: re }).first().click({ timeout: 2500 }).catch(() => undefined);

/**
 * The screens. `hash`: where to go; `chat`: the made-up chat to open; `wear`: the watch step; `steps`: what to click to
 * open the part under test; `focus`: the box whose buttons are checked for 40 px (the whole page when missing).
 */
/** A disk cleaning that runs (a very long path) and an ended automatic one (what was left, and why). */
const CLEAN_PATH = `C:\\Users\\someone\\AppData\\Local\\${"averyveryverylongunbrokenfoldername_".repeat(5)}\\cache`;
const CLEAN_MOCK = [[/\/api\/pc-health\/clean-progress$/, () => ({ now, runs: [
  { id: 2, kind: "disk", startedAt: now, total: 12e9, freed: 5e9, moved: 2e9, files: 1234, now: CLEAN_PATH, live: true, places: [] },
  { id: 1, kind: "auto", startedAt: now - 60_000, endedAt: now - 1000, freed: 3e9, moved: 0, files: 40, live: true, places: [{ id: "a", he: CLEAN_PATH, en: CLEAN_PATH, state: "done", freed: 3e9, moved: 0, files: 40, kept: { "in-use": 3, "too-new": 2 } }, { id: "b", he: LONG_HE, en: LONG_EN, state: "skipped", freed: 0, moved: 0, files: 0, kept: { failed: 1 }, error: LONG_EN }] },
] })]];
const SCREENS = [
  { id: "clean-progress", mocks: CLEAN_MOCK, scroll: /(ניקוי הדיסק|Cleaning the disk)/, expect: /(ניקוי הדיסק|Cleaning the disk)/, label: "Health > Disk manager: cleaning progress", hash: "#/health", focus: ".clean-progress" },
  { id: "inbox-weekly", scroll: /(שעות עבודה אוטונומית|Autonomous work hours)/i, expect: /(שעות עבודה אוטונומית|Autonomous work hours)/i, label: "Settings > Task inbox: weekly schedule editor", hash: "#/settings/inbox", steps: async (p) => { await click(p, /(שעות עבודה|Autonomous work hours|Work hours)/i); await p.locator(".wsched-label").first().fill("W".repeat(40)).catch(() => undefined); await p.locator(".wsched-label").last().fill("ש".repeat(40)).catch(() => undefined); }, focus: "#root" },
  { id: "update-hours", expect: /(00–03|שעות עדכון|Update hours)/, label: "Updates > Update hours card", hash: "#/updates", steps: async (p) => { await click(p, /(שעות עדכון|Update hours)/i); }, focus: "#root" },
  { id: "quiet-hours", scroll: /(שעות שקט|Quiet hours)/, expect: /(שעות שקט|Quiet hours)/, label: "Settings > Notifications > Quiet hours", hash: "#/settings/notifications", focus: "#root" },
  { id: "chat-schedule-card", expect: /(שעות שקט|Quiet hours)/, label: "Chat: schedule card", chat: () => chatWith("schedule_status", "schedule", { at: now, which: "quiet" }), focus: ".item-card, .status-card" },
  { id: "chat-schedule-panel", expect: /(שעות עדכון|Update hours)/, label: "Chat: schedule panel", chat: () => chatWith("schedule_status", "schedule", { at: now, which: "updates" }), steps: async (p) => { await clickRole(p, "button", /(פתיחה|Open)/); await p.waitForTimeout(800); }, focus: ".artifact-panel" },
  { id: "model-menu-heavy", expect: /(עבודה כבדה|Heavy work)/, label: "Chat: model menu, Heavy work row", chat: () => ({ ...CHAT, session: SESSION, events: [{ seq: 1, at, type: "user", text: "hi" }] }), steps: async (p) => { await p.locator(".composer .model-menu:not(.persona-menu) > button.model-chip").last().click({ timeout: 3000 }).catch(() => undefined); await p.waitForTimeout(500); }, focus: ".model-menu, .model-pop, [role=listbox]" },
  { id: "auto-setup", expect: /(התקנה אוטומטית|Set up by itself)/, label: "Settings > Computer: Set up by itself (engine + starter model)", hash: "#/settings/computer", focus: "[data-testid=auto-setup]" },
  { id: "my-computers", expect: /(Game running|משחק פעיל)/, label: "Settings > Computer: My computers + Game running", hash: "#/settings/computer", focus: ".cluster-status" },
  { id: "device-target-card", expect: /(איפה רצה עבודה כבדה|Where heavy work runs)/, label: "Chat: device-target card", chat: () => chatWith("device_target_status", "device-target", { at: now }), focus: ".item-card, .status-card" },
  { id: "device-target-panel", expect: /(איפה רצה עבודה כבדה|Where heavy work runs)/, label: "Chat: device-target panel", chat: () => chatWith("device_target_status", "device-target", { at: now }), steps: async (p) => { await clickRole(p, "button", /(פתיחה|Open)/); await p.waitForTimeout(800); }, focus: ".artifact-panel" },
  ...["WATCH", "NETWORK", "PAIR", "INSTALL", "FINISH"].map((step) => ({ id: `watch-${step.toLowerCase()}`, expect: /(שלב|Step) \d/, label: `Settings > Watch install (${step})`, hash: "#/settings/watch", wear: step, focus: ".wear-install" })),
  { id: "study-case-grading", expect: /\/100/, label: "Study: open/case quiz, graded view", hash: "#/study/c1/quiz", steps: async (p) => {
    await click(p, /^(מקרה|Case)$/); await click(p, /(התחל בוחן|Start quiz)/); await p.waitForTimeout(500);
    for (let i = 0; i < 2; i++) { await p.locator("textarea").first().fill(i ? LONG_HE : LONG_EN).catch(() => undefined); await click(p, /(הבא|Next)/); }
    await click(p, /(סיום ובדיקת|Finish and grade)/); await p.waitForTimeout(800);
  }, focus: ".study-quiz-done, .study-page" },
  // The picture editor's denoise panel (live before/after piece, progress, Cancel). A plugin page runs in an iframe of the
  // app; here it is opened on its own at the same width (plugin-files key from /api/plugins/ui), on a made-up picture.
  { id: "image-denoise", plugin: "image-editor/ui/editor.html", rootSel: ".tabpage[data-page=adjust]", expect: /(Before|לפני)/, label: "Picture editor > Adjustments: denoise preview", steps: async (p) => {
    // The same way a person gets there (Filter menu), which also opens the phone's sheet.
    await p.locator(".menu-btn[data-menu=mFilter]").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".menu-pop [data-cmd=filter-denoise-median]").click({ timeout: 3000 }).catch(() => undefined);
    // Shown as while a denoise runs, so the progress bar and Cancel are measured too.
    await p.evaluate(() => { for (const id of ["dnProg", "dnCancel"]) document.getElementById(id).hidden = false; });
    await p.waitForTimeout(900);
  }, focus: ".tabpage[data-page=adjust]" },
  // The picture editor's Liquify tool bar (mode, strength, hint), opened by choosing the tool.
  { id: "image-liquify", plugin: "image-editor/ui/editor.html", expect: /(Strength|עוצמה)/, label: "Picture editor > Liquify bar", steps: async (p) => {
    await p.evaluate(() => (document.querySelector("[data-tool=liquify]"))?.click());
    await p.waitForTimeout(300);
  }, focus: "#context" },
  // The picture editor's Refine brush bar (range, shift, hint; size and hardness are shared with the brushes).
  { id: "image-refine-brush", plugin: "image-editor/ui/editor.html", expect: /(Shift edge|הזזת קצה)/, label: "Picture editor > Refine brush bar", steps: async (p) => {
    await p.evaluate(() => (document.querySelector("[data-tool=refinebrush]"))?.click());
    await p.waitForTimeout(300);
  }, focus: "#context" },
  // The picture editor's Export sizes dialog (preset list with long Hebrew / English names, colour, buttons).
  { id: "image-export-sizes", plugin: "image-editor/ui/editor.html", expect: /(Export sizes|ייצוא לפי גדלים)/, label: "Picture editor > Export sizes dialog", steps: async (p) => {
    await p.evaluate(async () => {
      const XP = await import("./export-presets.js");
      const box = document.getElementById("xpList");
      if (!box.childElementCount) for (const pr of XP.PRESETS) { const l = document.createElement("label"); l.className = "row"; l.innerHTML = `<input type="checkbox" value="${pr.id}"><span class="grow"></span>${pr.format === "png" ? "" : `<input type="number" class="xp-q" data-q="${pr.id}" value="${pr.quality}">`}`; l.children[1].textContent = document.documentElement.lang === "he" ? pr.he : pr.en; box.append(l); }
      document.getElementById("xpDialog").showModal();
    });
    await p.waitForTimeout(300);
  }, focus: "#xpDialog" },
  // The picture editor's Refine edge dialog (four sliders, a tick, a long hint).
  { id: "image-refine-edge", plugin: "image-editor/ui/editor.html", expect: /(Refine edge|ליטוש קצה)/, label: "Picture editor > Refine edge dialog", steps: async (p) => {
    await p.evaluate(() => { document.getElementById("rePreviewBox").hidden = false; document.getElementById("reDialog").showModal(); });
    await p.waitForTimeout(300);
  }, focus: "#reDialog" },
  // The video editor's burned-caption look (size, colour, place, box and the small preview) in the send dialog. The dialog is
  // opened as it is with a transcript (the two caption rows shown, burn ticked) and a long sample line to try the wrapping.
  { id: "video-caption-style", plugin: "video-editor/ui/editor.html", expect: /(Caption size|גודל כתוביות)/, label: "Video editor > Send: caption look", steps: async (p) => {
    await p.evaluate((long) => {
      for (const id of ["capRow", "burnRow", "capStyleBox"]) document.getElementById(id).hidden = false;
      const b = document.getElementById("burnCaptions"); b.checked = true; b.dispatchEvent(new Event("change"));
      const box = document.getElementById("capBox"); box.checked = true; box.dispatchEvent(new Event("change"));
      document.getElementById("capSample").textContent = long;
      // The word-by-word look too: its tick, the note under it and the preview with highlighted words.
      const k = document.getElementById("capKaraoke"); k.checked = true; k.dispatchEvent(new Event("change"));
      document.getElementById("chatDialog").showModal();
    }, LONG_EN);
    await p.waitForTimeout(300);
  }, focus: "#chatDialog" },
  // The video editor's Speed ramp row next to Speed (its select holds the four presets), measured in the clip inspector.
  { id: "video-speed-ramp", plugin: "video-editor/ui/editor.html", expect: /(Speed ramp|עקומת מהירות)/, label: "Video editor > Clip: speed ramp", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.waitForTimeout(300);
  }, focus: ".inspector" },
  // The video editor's Markers and range box (marker buttons, In / Out / Delete range, the magnet, the range line) with a long range line.
  { id: "video-markers-range", plugin: "video-editor/ui/editor.html", expect: /(Markers and range|סמנים וטווח)/, label: "Video editor > Clip: markers, range, magnet", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#markAdd").click({ timeout: 3000 }).catch(() => undefined);
    await p.evaluate((long) => { document.getElementById("rangeInfo").textContent = long; }, LONG_EN);
    await p.waitForTimeout(300);
  }, focus: ".inspector" },
  // The video editor's marker names: the name box and the marker chips with very long names (filled in as the page would).
  { id: "video-marker-names", plugin: "video-editor/ui/editor.html", expect: /(Save the markers as chapters|לשמור את הסמנים כפרקים)/, label: "Video editor > Markers: names and chapters", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.evaluate((long) => {
      const list = document.getElementById("markList");
      if (!list) return;
      list.hidden = false;
      for (let i = 0; i < 4; i++) { const b = document.createElement("button"); b.className = i === 1 ? "on" : ""; b.textContent = `◆ 0:0${i} ${long}`; list.append(b); }
      const n = document.getElementById("markName");
      if (n) n.value = long.slice(0, 40);
    }, LONG_EN);
    await p.waitForTimeout(300);
  }, focus: ".inspector" },
  // The video editor's Turn and flip box (four buttons and Reset), with the mirror button shown as switched on.
  { id: "video-orient", plugin: "video-editor/ui/editor.html", expect: /(Turn and flip|סיבוב והיפוך)/, label: "Video editor > Clip: turn and flip", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.evaluate(() => { document.getElementById("orFH")?.classList.add("on"); });
    await p.waitForTimeout(300);
  }, focus: "#orientBox" },
  // The video editor's Straighten and crop box (angle, shapes, four sides, Fill the corners), with a shape button shown as switched on.
  { id: "video-crop", plugin: "video-editor/ui/editor.html", expect: /(Straighten and crop|יישור וחיתוך)/, label: "Video editor > Clip: straighten and crop", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.evaluate(() => { document.getElementById("cropS169")?.classList.add("on"); document.getElementById("cropDrag")?.setAttribute("aria-pressed", "true"); const a = document.getElementById("cropAngleV"); if (a) a.textContent = "-12.5°"; });
    await p.waitForTimeout(300);
  }, focus: "#cropBox" },
  // The video editor's music ducking rows (depth, voice level, goes down in, comes back in), shown as with music chosen.
  { id: "video-duck-timing", plugin: "video-editor/ui/editor.html", expect: /(Comes back in|חוזרת תוך)/, label: "Video editor > Music: ducking attack and release", steps: async (p) => {
    await p.locator(".phonebar [data-do=words]").click({ timeout: 2000 }).catch(() => undefined);
    await p.evaluate(() => { document.getElementById("musicTools").hidden = false; });
    await p.waitForTimeout(300);
  }, focus: "#musicTools" },
  // The sound editor's Effects list with its new entries (limiter, chorus, wider stereo), the select opened as wide as its longest name.
  { id: "sound-effects-list", plugin: "sound-editor/ui/editor.html", expect: /(Wider stereo|סטריאו רחב יותר)/, label: "Sound editor > Effects: limiter, chorus, wider stereo", steps: async (p) => {
    await p.evaluate(() => { const f = document.getElementById("fxBox"); if (f) f.scrollIntoView(); });
    await p.waitForTimeout(300);
  }, focus: "#fxBox" },
  // The sound editor's Add menu with the two new rows (Record over the sound, Recording delay): long labels and hints inside the menu.
  { id: "sound-add-overdub", plugin: "sound-editor/ui/editor.html", expect: /(Record over the sound|הקלטה מעל הצליל)/, label: "Sound editor > Add menu: record over the sound", steps: async (p) => {
    await p.locator("#addBtn").first().click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(400);
  }, focus: ".am-menu" },
  // The sound editor's master panel (Mix row "∿"): ceiling / release / width / chorus sliders and the lane buttons Volume, Ceiling, Width, Chorus over the canvas.
  { id: "sound-master-bus", plugin: "sound-editor/ui/editor.html", expect: /(Limiter ceiling|תקרת המגביל)/, label: "Sound editor > Mix: master effects sliders and automation lanes", steps: async (p) => {
    await p.evaluate(() => { const b = document.getElementById("bus"); if (b) b.hidden = false; });
    await p.locator("#busAuto").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".bus-panel .auto-row button", { hasText: /Ceiling|תקרה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#bus" },
  // The sound editor's Mix row with a clipping mix (every Fit button shown): the peak / average / clips line must keep a readable width.
  { id: "sound-bus-clips", plugin: "sound-editor/ui/editor.html", expect: /(clips|קטיעה)/, label: "Sound editor > Mix: clipping readout and Fit buttons", steps: async (p) => {
    await p.evaluate(() => {
      const $ = (id) => document.getElementById(id), he = document.documentElement.dir === "rtl";
      $("bus").hidden = false;
      for (const id of ["busFit", "busFit14", "busFit16"]) $(id).hidden = false;
      $("busLufs").textContent = "−5.2 LUFS";
      $("busMeter").textContent = he ? "שיא +3.4 dB · ממוצע −8.1 dB · קטיעה" : "Peak +3.4 dB · average −8.1 dB · clips";
      $("busMeter").classList.add("clip");
      const w = $("busMeter").getBoundingClientRect().width;
      if (w < 180) $("busMeter").textContent = `squeezed to ${Math.round(w)}px`;
    });
  }, focus: "#bus" },
  // The sound editor's effect sliders (gate, de-esser, limiter ceiling, chorus, width) in the selection's tools.
  { id: "sound-fx-sliders", plugin: "sound-editor/ui/editor.html", expect: /(Ceiling|תקרה)/, label: "Sound editor > Effects: five sliders", steps: async (p) => {
    await p.evaluate(() => { const f = document.getElementById("fxSliders"); if (f) f.scrollIntoView(); });
    await p.waitForTimeout(300);
  }, focus: "#fxSliders" },
  // The 3D editor's Subdivision modifier row (Levels) in the modifier stack, on a cube added the way a person adds one.
  { id: "model-subdiv-modifier", plugin: "model-editor/ui/editor.html", expect: /(Subdivision|חלוקה והחלקה)/, label: "3D editor > Modifiers: Subdivision", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button").first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#addMod").selectOption("subdiv", { timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#mods" },
  // The 3D editor's Bevel rows (choose edges, all sharp, width, segments, the count) on a cube, with all its sharp edges chosen the way a person does.
  { id: "model-bevel-edges", plugin: "model-editor/ui/editor.html", expect: /(Choose edges|בחירת קצוות)/, label: "3D editor > Bevel: choose edges, width, segments", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button").first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#bevelSharp").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#bevelRow" },
  // The 3D editor's Thickness row (share of the part, Outside, Thicken) on a cube, then thickened the way a person does.
  { id: "model-solidify-row", plugin: "model-editor/ui/editor.html", expect: /(Thickness 2%|עובי 2%)/, label: "3D editor > Thickness (Solidify) row", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button").first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#solidBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#solidRow" },
  // The drum step grid (roll surface, as in the chat): Drums opens it; the Paint switch and a mouse drag across a row light several cells at once.
  { id: "sound-steps-paint", plugin: "sound-editor/ui/roll.html", expect: /(Paint|צביעה)/, label: "Sound roll > Drum steps: Paint switch and drag", steps: async (p) => {
    await p.locator("#wave").selectOption("drums", { timeout: 3000 }).catch(() => undefined);
    await p.locator(".stepPaint").click({ timeout: 3000 }).catch(() => undefined);
    const cells = p.locator(".stepRow").last().locator(".stepCell");
    const a = await cells.nth(0).boundingBox().catch(() => null), b = await cells.nth(5).boundingBox().catch(() => null);
    if (a && b) { await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await p.mouse.down(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 }); await p.mouse.up(); }
    await p.waitForTimeout(400);
  }, focus: "#stepBox" },
  // The drum step grid's Nudge switch: a lit step is chosen and pushed late twice with the arrow buttons; the nudge row shows its words.
  { id: "sound-steps-nudge", plugin: "sound-editor/ui/roll.html", expect: /(Nudge|הסטה)/, label: "Sound roll > Drum steps: Nudge row", steps: async (p) => {
    await p.locator("#wave").selectOption("drums", { timeout: 3000 }).catch(() => undefined);
    const cells = p.locator(".stepRow").last().locator(".stepCell");
    await cells.nth(4).click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".stepNudgeBtn").click({ timeout: 3000 }).catch(() => undefined);
    await cells.nth(4).click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".stepNudge button").nth(1).click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(400);
  }, focus: "#stepBox" },
  // The 3D editor's UV row after "Project UVs" and "Pack islands" on a cube: the layout box and the packed-islands line.
  { id: "model-uv-pack", plugin: "model-editor/ui/editor.html", expect: /(Pack islands|סידור האיים)/, label: "3D editor > UV: Project, Pack islands, layout", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button", { hasText: /Cube|קובייה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#uvGo").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator("#uvPack").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#uvBox" },
  // The 3D editor's seam row after "Seams by angle", "Unwrap by seams" and "Relax UVs" on a cube: the buttons, the sweeps box and the seam/unwrap lines.
  { id: "model-uv-unwrap", plugin: "model-editor/ui/editor.html", expect: /(Unwrap by seams|פריסה לפי תפרים)/, label: "3D editor > UV: seams, Unwrap by seams, Relax", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button", { hasText: /Cube|קובייה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#seamAuto").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator("#unwrapGo").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator("#relaxGo").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#seamInfo" },
  // The 3D editor's seam path button (two taps) switched on, with its hint in the status line, beside the other seam buttons.
  { id: "model-seam-path", plugin: "model-editor/ui/editor.html", expect: /(Seam path|נתיב תפר)/, label: "3D editor > UV: seam path (two taps)", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button", { hasText: /Cube|קובייה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#seamPathBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(500);
  }, focus: "#seamPathBtn" },
  // The origin menu's tapped-corner option: it asks for a tap and says so in the status line.
  { id: "model-origin-pick", plugin: "model-editor/ui/editor.html", expect: /(Origin|ציר)/, label: "3D editor > Origin to a tapped corner or face", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button", { hasText: /Cube|קובייה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#originTo").selectOption("vertex", { timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(400);
  }, focus: "#originTo" },
  // The clean-up row's new close-holes option on a cube (nothing to close: the status line says so).
  { id: "model-clean-fill", plugin: "model-editor/ui/editor.html", expect: /(Close holes|סגירת חורים)/, label: "3D editor > Clean-up: Close holes", steps: async (p) => {
    await p.locator("#addBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".am-menu button", { hasText: /Cube|קובייה/ }).first().click({ timeout: 3000 }).catch(() => undefined);
    await p.locator(".phonebar [data-do=inspector]").click({ timeout: 2000 }).catch(() => undefined);
    await p.locator("#cleanOp").selectOption("fill", { timeout: 3000 }).catch(() => undefined);
    await p.locator("#cleanBtn").click({ timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(400);
  }, focus: "#cleanBtn" },
  { id: "updates-waiting", expect: /(ממתין לרגע פנוי|Waiting for a free moment)/, label: "Updates: waiting-for row, named list, failed update in parts, rollback", hash: "#/updates", focus: "#root" },
  { id: "health", expect: /(בריאות|Health)/, label: "Health page (Hebrew 390 px was never checked)", hash: "#/health", focus: "#root" },
  { id: "tools-all", expect: /(כל הכלים|All tools)/, label: "All tools: colour-coded tiles", hash: "#/apps", focus: "#root" },
  { id: "downloads-filter", expect: /(סינון הורדות|Filter downloads|Running|רצות)/, label: "Downloads: state filter and colour-coded groups", hash: "#/downloads", steps: async (p) => { await click(p, /^(בתור|Waiting)/i); }, focus: ".dl-page" },
  { id: "persona-refresh", expect: /(רענון מחקר|Refresh web research)/, label: "Personas > Edit: refresh web research block", hash: "#/personas", steps: async (p) => { await click(p, /^(עריכה|Edit)$/i); await p.locator(".persona-refresh input").first().fill("W".repeat(120)).catch(() => undefined); }, focus: ".persona-refresh" },
  { id: "moe-tune", expect: /(כוונון|Tune)/, label: "Models > gear: Tune for this PC (MoE)", hash: "#/models", steps: async (p) => { await click(p, /^(מקומי|Local|On this computer)/i); await p.waitForTimeout(500); await p.locator("button[title*='Load settings'], button[title*='הגדרות טעינה']").first().click({ timeout: 3000 }).catch(() => undefined); await p.waitForTimeout(800); }, focus: "[data-testid=moe-tune]" },
  { id: "companion-connection", expect: /(חיבור מקומי|Local connection)/, label: "Companion: local connection (address, masked key, live status)", hash: "#/companion", mocks: [[/\/api\/companion\/status$/, () => ({ companion: { version: "0.0.0" }, app: { running: true, apiAnswering: true, version: "0.0.0" }, disk: { drive: "C:", freeBytes: 5e10, lowForUpdate: false }, watchdog: { used: 0, max: 3, stoppedByUser: false }, update: { phase: "idle" }, autostart: false })], [/\/api\/companion\/connection$/, () => ({ available: true, address: "http://127.0.0.1:47831", canReveal: true })]], scroll: /(חיבור מקומי|Local connection)/, focus: ".card" },
  { id: "models-effort", expect: /(מאמץ חשיבה מכויל|Calibrated thinking effort)/, label: "Models > Chat: calibrated effort switch", hash: "#/models", mocks: [[/\/api\/chat\/effort$/, () => ({ on: true })]], scroll: /(מאמץ חשיבה מכויל|Calibrated thinking effort)/, focus: ".card" },
  // The finishing-pass screens (design alignment): Tasks inbox, Research tab, Settings Light profile, Health cards.
  { id: "tasks-inbox", expect: /(תיבת משימות|Task inbox)/, label: "Tasks: inbox list (chips, stripes, long titles)", hash: "#/task-inbox", seed: seedInbox, focus: ".tinbox" },
  { id: "mini-apps", expect: /(מיני-אפליקציות מותקנות|Installed Mini-Apps)/, label: "Mini-apps: installed list (long name, waiting update, pages)", hash: "#/mini-apps", mocks: [[/\/api\/mini-apps$/, () => ({ apps: [LONG_EN, LONG_HE].map((name, i) => ({ id: `app-${i}`, currentVersion: 1, latestVersion: 2, updatedAt: 0, manifest: { id: `app-${i}`, name, description: name, permission: "sandboxed", hotkey: "Ctrl+Alt+M", pages: [{ id: "main", title: name }, { id: "more", title: "More" }] }, pending: { version: 2, changes: [{ scope: "app", from: "sandboxed", to: "network" }] } })) })]] },
  { id: "tasks-research", expect: /(מחקרים|Research)/, label: "Tasks: Research tab (status chips, prompt cards)", hash: "#/task-inbox?research", seed: seedResearch, focus: ".tinbox" },
  { id: "settings-light-profile", expect: /(פרופיל קל|Light profile)/, label: "Settings > Computer: Light profile", hash: "#/settings/computer", mocks: LIGHT_MOCK, scroll: /(פרופיל קל|Light profile)/, focus: ".card" },
  { id: "processor-card", expect: /(מעבד|Processor)/i, label: "Settings > Computer: Processor card (models in memory, Stop, warning)", hash: "#/settings/computer", mocks: PROC_MOCKS, scroll: /(מעבד|Processor)/, focus: ".card" },
  // The chat's status cards on the shared `.card-head` (18 px title): the longest titles and states at 390 px.
  { id: "chat-reroute-line", expect: /(לענות דרך הענן החינמי|answer through the free cloud)/i, label: "Chat: one-tap reroute to the free cloud (line, two buttons)", chat: () => ({ ...CHAT, session: SESSION, events: [{ seq: 1, at, type: "user", text: LONG_HE }, { seq: 2, at, type: "reroute_offer", reason: "slow" }] }), focus: ".reroute-line" },
  { id: "chat-stale-card", expect: /(משימות שמחכות יותר מדי|Tasks waiting too long)/, label: "Chat: stale-move card (card head, 18 px title)", chat: () => chatWith("stale_move_status", "stale-move", { at: now }), focus: ".item-card, .status-card" },
  { id: "chat-device-answers-card", expect: /(נענו מהמכשירים|Answered from your devices)/, label: "Chat: watch card with the answers list (long device name, high risk, late tap)", chat: () => chatWith("device_answers_status", "watch-notify-test", { at: now, answers: true }), mocks: ANSWERS_MOCK, focus: ".item-card, .status-card, .watch-notify-test-card" },
  { id: "chat-stuck-stop-card", expect: /(עצירה של מה שתקוע|Stop what is stuck)/, label: "Chat: stuck-stop card (card head, switch row, minutes)", chat: () => chatWith("stuck_stop_status", "stuck-stop", { at: now }), seed: seedInbox, mocks: STUCK_MOCK, focus: ".item-card, .status-card" },
  { id: "chat-design-publish-card", expect: /(Google Drive)/, label: "Chat: design publish card with a half-uploaded Drive copy (links per design, Send the rest)", chat: () => chatWith("design_publish_status", "design-publish", { at: now }), mocks: PUBLISH_DRIVE_MOCK, focus: ".item-card, .status-card" },
  { id: "chat-processor-card", expect: /(מעבד|Processor|מודלים|models)/i, label: "Chat: processor card (card head, models in memory)", chat: () => chatWith("processor_status", "processor", { at: now }), mocks: PROC_MOCKS, focus: ".item-card, .status-card" },
  { id: "chat-dispatcher-card", expect: /(מתזמן המשימות|Task dispatcher)/, label: "Chat: dispatcher card (card head)", chat: () => chatWith("dispatcher_status", "dispatcher", { at: now }), seed: seedInbox, focus: ".item-card, .status-card" },
  { id: "control-skip-buckets", expect: /(דלי שני|Second bucket)/, label: "Settings > For developers: browser Skip with the second risk bucket and its warning", hash: "#/settings/developers", mocks: CONTROL_MOCK, steps: async (p) => { await p.getByText(/(דלי שני|Second bucket)/).first().click({ timeout: 3000 }).catch(() => undefined); await p.waitForTimeout(300); }, scroll: /(דלי שני|Second bucket)/, focus: ".cs-section" },
  { id: "chat-step-permissions-card", expect: /(אישורי סוכנים והרשאות|Agent approvals and permissions)/, label: "Chat: agent approval card with the four answers and the remembered tiers", chat: () => chatWith("step_permissions_status", "step-permissions", { at: now }), mocks: TIER_MOCKS, focus: ".item-card, .status-card" },
  { id: "chat-autonomy-budget-card", expect: /(תקציב צעדים לאוטונומיה|Autonomy budget)/, label: "Chat: autonomy budget card (select, explanation)", chat: () => chatWith("autonomy_budget_status", "autonomy-budget", { at: now }), mocks: CONTROL_MOCK, focus: ".item-card, .status-card" },
  { id: "chat-light-jobs-card", expect: /(עבודות קלות למודל קטן|Small-model light jobs)/, label: "Chat: small-model light jobs card (3 switches, limit, game note)", chat: () => chatWith("light_jobs_status", "light-jobs", { at: now }), mocks: [[/\/api\/light-jobs$/, () => ({ title: true, tags: true, query: false, perHour: 30, used: 12, lastSkip: "game" })]], focus: ".item-card, .status-card" },
  { id: "settings-step-permissions", expect: /(הרשאות צעדים של סוכנים|Agent step permissions)/, label: "Settings > Task inbox: remembered step tiers with Remove", hash: "#/settings/inbox", mocks: [TIER_MOCKS[1]], scroll: /(הרשאות צעדים של סוכנים|Agent step permissions)/, focus: "#settings-step-permissions" },
  { id: "health-app-memory", expect: /(זיכרון|memory)/i, label: "Health: App memory (opened)", hash: "#/health", mocks: MEM_MOCK, steps: async (p) => { await p.getByText(/(זיכרון של KesherAI|KesherAI.s memory|App memory|זיכרון האפליקציה)/i).first().waitFor({ timeout: 30_000 }).catch(() => undefined); await click(p, /(זיכרון של KesherAI|KesherAI.s memory|App memory|זיכרון האפליקציה)/i); await p.waitForTimeout(600); }, focus: ".card" },
  { id: "health-disk", expect: /(מנהל הדיסק|Disk manager)/i, label: "Health: Disk manager (drive chips)", hash: "#/health/disk", mocks: DRIVE_MOCK, steps: async (p) => { await p.getByText(/(מנהל הדיסק|Disk manager)/i).first().waitFor({ timeout: 15000 }).catch(() => undefined); }, focus: ".card" },
];

await mkdir(outDir, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "kesher-uiov-"));
const server = spawn(process.execPath, [join(root, "packages/core/dist/main.js"), "--port", String(port), "--data-dir", data, "--no-autodetect"], { stdio: "ignore", env: { ...process.env, KESHER_NO_BEACON: "1" } });
const rows = [];
const problems = [];
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 500));
    up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error("The server did not start.");
  const filesKey = (await fetch(`${base}/api/plugins/ui`).then((r) => r.json(), () => ({}))).filesKey ?? "";
  const browser = await pw.chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  for (const screen of SCREENS.filter((s) => !only || new RegExp(`^(?:${only})$`).test(s.id))) {
    const cells = [];
    await screen.seed?.();
    for (const lang of ["he", "en"]) {
      for (const w of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width: w, height: 844 } });
        await page.addInitScript((l) => { try { localStorage.setItem("kesher-token", "uiov"); localStorage.setItem("locale", l); } catch { /* private mode */ } }, lang);
        if (screen.wear) await page.addInitScript(wearPlugin, screen.wear);
        await page.route("**/api/**", (route) => {
          const req = route.request();
          const url = req.url();
          if (screen.chat && req.method() === "GET" && url.endsWith(`/api/conversations/${CHAT.id}`)) return route.fulfill({ json: screen.chat() });
          const list = req.method() === "GET" ? [...(screen.mocks ?? []), ...MOCKS] : req.method() === "POST" ? POSTS : [];
          const hit = list.find(([re, fn]) => fn && re.test(url));
          return hit ? route.fulfill({ json: hit[1]() }) : route.continue();
        });
        if (process.env.UIOV_DEBUG) page.on("console", (m) => m.type() === "error" && console.error("console:", m.text().slice(0, 600)));
        await page.goto(`${base}/#/`);
        await page.waitForTimeout(700);
        await click(page, /^(דלג|Skip)/);
        await page.goto(screen.plugin ? `${base}/api/plugin-files/${filesKey}/${screen.plugin}` : `${base}/${screen.chat ? `#/c/${CHAT.id}` : screen.hash}`);
        await page.waitForTimeout(1500);
        await screen.steps?.(page);
        if (screen.scroll) await page.getByText(screen.scroll).first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(400);
        const found = await page.evaluate(measure, { phone: w === 390, focus: screen.focus ?? "", rootSel: screen.rootSel ?? "" });
        await page.screenshot({ path: join(outDir, `${screen.id}-${lang}-${w}.png`) }).catch(() => undefined);
        if (screen.expect && !screen.expect.test(await page.evaluate(() => document.body.innerText))) found.unshift("the screen did not show the part under test (check the clicks or mocks)");
        cells.push(found.length ? `FOUND ${found.length}` : "ok");
        for (const line of found) problems.push(`${screen.id} ${lang} ${w}px: ${line}`);
        await page.close();
      }
    }
    rows.push(`| ${screen.label} | ${cells.join(" | ")} |`);
  }
  await browser.close();
} finally {
  server.kill();
  await rm(data, { recursive: true, force: true }).catch(() => undefined);
}
console.log("| Screen | he 390 | he 1280 | en 390 | en 1280 |\n|---|---|---|---|---|\n" + rows.join("\n"));
console.log(`Pictures: ${outDir}`);
if (problems.length) {
  console.error(`\n${problems.length} finding(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("No overflow, clipping or small touch target found.");
