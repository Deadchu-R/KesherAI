/**
 * R158: the cases the Rust port of design-render.ts replays (apps/kesherd/crates/kesher-core/tests/design_render.rs).
 * The browser, the render's server and its ports are faked (no program and no network); the files are real, in a temp
 * folder written as "<tmp>" in the fixture. Made-up data only.
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { test, type TestContext } from "node:test";
import { deflateSync } from "node:zlib";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { FAKE_VAPID, HUB_ORIGIN_JS, HUB_PUSH_JS, HUB_SEED_JS, hubOwnerState, hubPlan } from "./design-hub.js";
import { BOARD_NAME, BUNDLED_SCENARIOS, findDesignRepo, findDesignSources, OUT_DIR, readDesignOut, renderDesign, SCENARIO_DIR, setBoardNote } from "./design-render.js";

type Json = Record<string, unknown>;
const HERE = resolve(import.meta.dirname, "../../..");
const slash = (s: string) => s.split(sep).join("/");

/** A tiny grey PNG (8x`h`, one value everywhere). */
function png(value: number, h = 5): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(8, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length, 0);
    return Buffer.concat([len, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.from([0, ...Array<number>(8).fill(value)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

/** Every file under a folder as "relative path" → text (PNG bytes as "base64:…"). */
async function tree(root: string, at = ""): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  const entries = await readdir(join(root, at), { withFileTypes: true }).catch(() => []);
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await tree(root, rel)));
    else {
      const bytes = await readFile(join(root, rel));
      out.push([rel, /\.(png|webp)$/.test(rel) ? `base64:${bytes.toString("base64")}` : bytes.toString("utf8")]);
    }
  }
  return out;
}

async function put(root: string, files: Array<[string, string]>): Promise<void> {
  for (const [rel, text] of files) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text.startsWith("base64:") ? Buffer.from(text.slice(7), "base64") : text);
  }
}

/** publish.json holds absolute paths: written with the temp folder replaced. */
function clean(files: Array<[string, string]>, tmp: string): Array<[string, string]> {
  return files.map(([rel, text]) => {
    if (!rel.endsWith("publish.json")) return [rel, text];
    const list = JSON.parse(text) as Array<{ as: string; path: string }>;
    return [rel, JSON.stringify(list.map((e) => ({ ...e, path: slash(e.path).replace(slash(tmp), "<tmp>") })), null, 1)];
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// renderDesign with a fake browser and server

interface Fake {
  /** Files under the temp folder before the run. */
  files: Array<[string, string]>;
  /** RenderOptions, paths under "<tmp>". */
  o: Json;
  /** Pictures of each board's screenshots, base64, in order (the last repeats). */
  shots: Record<string, string[]>;
  /** A call that fails: "board method" → the error's message. */
  fail?: Record<string, string>;
  down?: boolean;
  noPlaywright?: boolean;
  busyPort?: boolean;
  noPort?: boolean;
  webp?: boolean;
  sealed?: Json;
  now?: number;
}

async function render(t: TestContext, name: string, fake: Fake): Promise<Json> {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-r158-"));
  const log: unknown[] = [];
  const mask = (s: string) => slash(s).split(slash(tmp)).join("<tmp>");
  const real = { spawn: childProcess.spawn, net: net.createServer, http: http.createServer, fetch: globalThis.fetch, timeout: globalThis.setTimeout };
  const starting = fake.now ?? Date.parse("2026-11-21T08:00:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: starting });
  let data = "";
  let plan: unknown;
  let owner: unknown;
  let presence: unknown;
  try {
    await put(tmp, fake.files);
    const o = JSON.parse(JSON.stringify(fake.o).split("<tmp>").join(slash(tmp))) as Parameters<typeof renderDesign>[0];
    childProcess.spawn = ((_exe: string, args: string[]) => {
      data = args[4]!;
      log.push(["server", args.map((a) => (a === data ? "<data>" : mask(a)))]);
      return { kill: () => log.push(["stopServer"]) };
    }) as unknown as typeof childProcess.spawn;
    net.createServer = (() => {
      let port = 0;
      let onError = () => {};
      return {
        once: (_: string, f: () => void) => (onError = f),
        listen: (p: number, _h: string, ok: () => void) => {
          log.push(["port", p]);
          if (fake.noPort || (fake.busyPort && p)) return queueMicrotask(onError);
          port = p || 40000;
          queueMicrotask(ok);
        },
        address: () => ({ port }),
        close: (f: () => void) => f(),
      };
    }) as unknown as typeof net.createServer;
    http.createServer = (() => ({
      once: () => {},
      listen: (_p: number, _h: string, ok: () => void) => {
        log.push(["hub"]);
        ok();
      },
      address: () => ({ port: 5555 }),
      close: () => log.push(["stopHub"]),
    })) as unknown as typeof http.createServer;
    syncBuiltinESMExports();
    globalThis.setTimeout = ((f: () => void, ms: number) => {
      log.push(["sleep", ms]);
      queueMicrotask(f);
      return 0;
    }) as unknown as typeof setTimeout;
    globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") {
        log.push(["put", url, init.body]);
        return { ok: true };
      }
      log.push(["get", url]);
      if (fake.down) throw new Error("refused");
      return { ok: true };
    }) as unknown as typeof fetch;

    let board = "";
    const failing = (method: string) => {
      const message = fake.fail?.[`${board} ${method}`];
      if (message !== undefined) throw new Error(message);
    };
    let taken = 0;
    const handlers: Array<(r: unknown) => Promise<void>> = [];
    const call = (method: string, ...args: unknown[]) => {
      log.push([method, ...args]);
      failing(method);
    };
    const locator = (selector: string) => ({
      first: () => ({
        click: async (opts: unknown) => call("click", selector, opts),
        waitFor: async (opts: { timeout: number }) => call("waitFor", selector, opts.timeout),
        fill: async (v: string, opts: { timeout: number }) => call("fill", selector, v, opts.timeout),
        selectOption: async (v: string, opts: { timeout: number }) => call("selectOption", selector, v, opts.timeout),
        hover: async (opts: { timeout: number }) => call("hover", selector, opts.timeout),
        scrollIntoViewIfNeeded: async (opts: { timeout: number }) => call("scroll", selector, opts.timeout),
        evaluate: async (fn: unknown) => call("evaluateOn", selector, String(fn).includes("scrollMarginTop") ? "top" : "select"),
        screenshot: async (opts: Json) => shot(selector, opts),
      }),
    });
    const shot = (selector: string | null, opts: Json) => {
      call("screenshot", selector, opts);
      const list = fake.shots[board] ?? [png(0).toString("base64")];
      const b = opts.type === "webp" ? Buffer.from(`webp ${board}`).toString("base64") : list[Math.min(taken++, list.length - 1)]!;
      return Buffer.from(b, "base64");
    };
    const fakeRoute = (method: string) => ({
      request: () => ({ method: () => method }),
      fulfill: async (o: Json) => void log.push(["fulfill", Buffer.isBuffer(o.body) ? { ...o, body: { base64: o.body.toString("base64") } } : o]),
      fallback: async () => void log.push(["fallback"]),
      abort: async (code: string) => void log.push(["abort", code]),
      // The server's answers to /api/version and /api/onboarding (a Games board gets ones that are not as expected).
      fetch: async () => ({
        json: async () => {
          if (board.startsWith("Games")) throw new Error("not JSON");
          return { version: "1.2.3", commit: "abc", done: true, show: true };
        },
      }),
    });
    const route = async (url: string, handler: (r: unknown) => Promise<void>) => {
      call("route", url);
      handlers.push(handler);
    };
    const page = {
      clock: { setFixedTime: async (ms: number) => call("fixedTime", ms) },
      route,
      addInitScript: async (script: unknown, arg?: unknown) => {
        if (typeof script === "function") return call("initLocale", arg);
        call("initScript", String(script).split(HUB_PUSH_JS).join("<push_js>"));
      },
      evaluate: async (expression: string) => {
        call("evaluate", expression.split(HUB_SEED_JS).join("<seed_js>").split(HUB_ORIGIN_JS).join("<origin_js>"));
        if (!expression.startsWith(`(${HUB_SEED_JS})`)) return undefined;
        plan = JSON.parse(expression.slice(HUB_SEED_JS.length + 3, -1));
        return fake.sealed;
      },
      routeWebSocket: async (pattern: RegExp, handler: (ws: { send(m: unknown): void }) => void) => {
        const sent: unknown[] = [];
        handler({ send: (m) => sent.push(typeof m === "string" ? m : { base64: (m as Buffer).toString("base64") }) });
        call("webSocket", pattern.source, sent);
      },
      // Once every route is there (the page that is shot), each handler answers a GET and a POST.
      goto: async (url: string, opts: unknown) => {
        call("goto", url, opts);
        if (url.endsWith("/__blank")) return;
        for (const handler of handlers) for (const method of ["GET", "POST"]) await handler(fakeRoute(method)).catch((e: Error) => log.push(["routeFailed", e.message]));
      },
      waitForTimeout: async (ms: number) => call("wait", ms),
      locator,
      screenshot: async (opts: Json) => shot(null, opts),
    };
    const browser = {
      webp: fake.webp ?? false,
      newContext: async (options: unknown) => {
        taken = 0;
        handlers.length = 0;
        call("context", options);
        return { newPage: async () => page, close: async () => void log.push(["closeContext"]) };
      },
      close: async () => void log.push(["closeBrowser"]),
    };
    (globalThis as Json).__r158 = {
      chromium: {
        launch: async () => {
          log.push(["launch"]);
          return browser;
        },
      },
    };
    let result: unknown;
    let error: string | undefined;
    try {
      result = await renderDesign({
        ...o,
        log: (line) => {
          const m = /^(.*\.dc\.html) \((desktop|phone)\)$/.exec(line);
          if (m) board = m[1]!;
          log.push(["log", line]);
        },
      });
    } catch (e) {
      error = (e as Error).message;
    }
    if (plan) {
      // The same calls the render made, for the fake hub of the Rust test.
      const jobsSeed = JSON.parse(await readFile(join(tmp, "seed.json"), "utf8")) as Parameters<typeof hubPlan>[0];
      const me = jobsSeed.device ? [{ id: (plan as Json).deviceId as string, name: jobsSeed.device.name, kind: "phone", publicKey: "", online: true, busy: false, optIn: (plan as Json).optIn, agents: [] }] : [];
      presence = [...(fake.sealed!.presence as Array<{ id: string; name: string; kind: string; online: boolean }>), ...me];
      owner = hubOwnerState(jobsSeed, presence as Parameters<typeof hubOwnerState>[1]);
    }
    const files = clean(await tree(tmp, "out"), tmp);
    const out = fake.o.out ? [] : clean(await tree(tmp, `repo/${OUT_DIR}`), tmp);
    return JSON.parse(
      JSON.stringify({
        fn: "render",
        name,
        i: { files: fake.files, o: fake.o, shots: fake.shots, fail: fake.fail ?? {}, down: fake.down ?? false, noPlaywright: fake.noPlaywright ?? false, busyPort: fake.busyPort ?? false, noPort: fake.noPort ?? false, webp: fake.webp ?? false, sealed: fake.sealed ?? null, plan: plan ?? null, owner: owner ?? null, now: starting },
        o: { result: result ?? null, error: error ? mask(error) : null, log, files: [...files, ...out], dataLeft: data ? existsSync(data) : false },
      }),
    ) as Json;
  } finally {
    childProcess.spawn = real.spawn;
    net.createServer = real.net;
    http.createServer = real.http;
    syncBuiltinESMExports();
    globalThis.fetch = real.fetch;
    globalThis.setTimeout = real.timeout;
    delete (globalThis as Json).__r158;
    t.mock.timers.reset();
    if (data) await rm(data, { recursive: true, force: true });
    await rm(tmp, { recursive: true, force: true });
  }
}

const file = (group: string, boards: Json[], rest: Json = {}) => JSON.stringify({ group, boards, ...rest });
const scenarios = (name: string, text: string): [string, string] => [`repo/${SCENARIO_DIR}/${name}`, text];
const built: Array<[string, string]> = [
  ["repo/package.json", "{}"],
  ["repo/packages/core/dist/main.js", ""],
  ["repo/apps/web/dist/index.html", ""],
  ["repo/node_modules/playwright/index.js", "module.exports = globalThis.__r158;"],
];
const REPO = { repo: "<tmp>/repo" };
const shotsOf = (value: number, h = 5) => [png(value, h).toString("base64")];

async function renderCases(t: TestContext): Promise<Json[]> {
  const cases: Json[] = [];
  const run = async (name: string, fake: Fake) => cases.push(await render(t, name, fake));
  const chats = scenarios(
    "a.json",
    file("צ'אטים", [
      {
        id: "Chat",
        title: "שיחה <1> & \"2\"",
        route: "#/chat",
        shot: { phone: ".card" },
        nativeRec: { running: true, recordedMs: 5000, tag: "ideas" },
        ws: [{ path: "/api/browser/view-1", messages: [{ json: { a: 1 } }, { base64: "AAEC" }] }],
        steps: [
          { click: ".a" },
          { click: ".b", optional: true, force: true },
          { wait: ".c" },
          { waitMs: 7 },
          { local: { key: "kh.x", value: "ערך \"1\"" } },
          { fill: "#f", value: "טקסט" },
          { hover: ".h" },
          { scroll: ".s" },
          { top: ".t" },
          { select: ".sel" },
        ],
        mocks: [{ url: "**/api/x", json: { at: { $ago: "1h" } } }],
      },
      { id: "Games", title: "Games", route: "#/games", viewports: ["desktop"], fullPage: true, locale: "en" },
    ], { mocks: [{ url: "**/api/y", method: "POST", status: 201, body: "hi" }, { url: "**/api/z", abort: true }, { url: "**/api/w", bodyBase64: "AAEC", contentType: "image/png", delayMs: 30 }] }),
  );
  const first: Fake = { files: [...built, chats, scenarios("b.json", "{}"), scenarios("note.txt", "no")], o: { ...REPO }, shots: { "Chat.dc.html": shotsOf(10), "ChatPhone.dc.html": [png(1).toString("base64"), png(2, 6).toString("base64")], "Games.dc.html": shotsOf(30, 3) } };
  await run("first render", first);

  // A second render over the first one's folder: one board looks the same, one changed, one is gone, one fails.
  const state = JSON.stringify({
    boards: {
      "Gone.dc.html": { title: "ישן", group: "צ'אטים", viewport: "desktop", w: 1200, h: 750, hash: "aa", changedAt: "2026-01-01T00:00:00.000Z" },
      "Chat.dc.html": { title: "שיחה <1> & \"2\"", group: "צ'אטים", viewport: "desktop", w: 1200, h: 750, hash: "old", changedAt: "2026-02-02T00:00:00.000Z" },
      "Games.dc.html": { title: "Games", group: "צ'אטים", viewport: "desktop", w: 1200, h: 450, hash: "old", changedAt: "2026-02-02T00:00:00.000Z" },
    },
    pending: ["Gone.dc.html", "Games.dc.html"],
    base: "v1",
  });
  const out = `repo/${OUT_DIR}`;
  const before: Array<[string, string]> = [
    ...built,
    chats,
    [`${out}/state.json`, state],
    [`${out}/BASE_VERSION`, "v1\n"],
    [`${out}/notes.json`, JSON.stringify({ "Chat.dc.html": " הערה ", "Nope.dc.html": "x" })],
    [`${out}/shots/Chat.png`, `base64:${png(10).toString("base64")}`],
    [`${out}/shots/Games.png`, `base64:${png(200, 3).toString("base64")}`],
  ];
  const second: Fake = { files: before, o: { ...REPO }, shots: { "Chat.dc.html": shotsOf(11), "Games.dc.html": shotsOf(30, 3) }, webp: true, busyPort: true, fail: { "ChatPhone.dc.html goto": "Timeout 30000ms exceeded.\nCall log:" } };
  await run("second render", second);
  await run("published meanwhile", { ...second, files: [...before.filter(([n]) => !n.endsWith("BASE_VERSION")), [`${out}/BASE_VERSION`, "v2"]], busyPort: false, webp: false, fail: {} });
  await run("only one", { ...second, o: { ...REPO, only: ["Games.dc.html"] } });
  await run("only a base name", { ...second, o: { ...REPO, only: ["Chat"] }, fail: {} });
  await run("only none", { ...second, o: { ...REPO, only: ["אין"] } });
  await run("a select is chosen", { ...first, fail: { "Chat.dc.html fill": "Element is not an <input>, <textarea>", "Chat.dc.html click": "no", "ChatPhone.dc.html fill": "gone" } });
  await run("an optional click fails", { files: [...built, scenarios("a.json", file("g", [{ id: "A", title: "a", route: "#/", viewports: ["desktop"], steps: [{ click: ".o", optional: true }] }]))], o: { ...REPO }, shots: {}, fail: { "A.dc.html click": "missing" } });

  const seed = { signedIn: true, setup: { allowedEmail: true, googleClientId: false }, device: { name: "טלפון" }, pcs: [{ id: "pc1", name: "מחשב" }], push: true };
  const hubFile = file("Hub", [{ id: "Hub", title: "Hub", route: "/connect?x=1", viewports: ["phone"] }], { target: "hub", hub: seed });
  const sealed = { presence: [{ id: "pc1", name: "מחשב", kind: "pc", online: true }], envs: [{ e: 1 }], boardEnvs: [{ b: 1 }, { b: 2 }], hubKey: "k" };
  const hubFake: Fake = { files: [...built, scenarios("h.json", hubFile), ["seed.json", JSON.stringify(seed)]], o: { ...REPO }, shots: {}, sealed };
  await run("a hub board", hubFake);
  const out2 = { signedIn: false, push: false };
  await run("a hub board signed out", { ...hubFake, files: [...built, scenarios("h.json", file("Hub", [{ id: "Hub", title: "Hub", route: "#settings", viewports: ["desktop"] }], { target: "hub", hub: out2 })), ["seed.json", JSON.stringify(out2)]], sealed: { presence: [], envs: [], boardEnvs: [], hubKey: "k" } });

  const one = scenarios("a.json", file("g", [{ id: "A", title: "a", route: "#/", viewports: ["desktop"] }]));
  await run("the server does not start", { files: [...built, one], o: { ...REPO }, shots: {}, down: true });
  await run("no port", { files: [...built, one], o: { ...REPO }, shots: {}, noPort: true });
  await run("not built", { files: [["repo/package.json", "{}"], one], o: { ...REPO }, shots: {} });
  // A module that throws, so an installed Playwright elsewhere on the computer is never loaded.
  const broken = built.map(([n, x]): [string, string] => [n, n.includes("playwright") ? "throw new Error('not here');" : x]);
  await run("no playwright", { files: [...broken, one], o: { ...REPO }, shots: {}, noPlaywright: true });
  await run("nothing to render", { files: [...built, scenarios("x.txt", "")], o: { ...REPO }, shots: {} });
  await run("only errors", { files: [...built, scenarios("bad.json", file("g", [{ id: "A", title: "a", route: "/x" }]))], o: { ...REPO }, shots: {} });
  await run("no sources", { files: [], o: {}, shots: {} });
  await run("scenarios without out", { files: [], o: { scenarios: "<tmp>/s" }, shots: {} });
  await run("an install without an interface", { files: [["s/a.json", one[1]]], o: { scenarios: "<tmp>/s", out: "<tmp>/out", web: "<tmp>/web" }, shots: {} });
  await run("a broken state", { files: [...built, one, [`${out}/state.json`, "{"], [`${out}/project/canvas.json`, "[1]"]], o: { ...REPO }, shots: {} });
  return cases;
}

// ---------------------------------------------------------------------------------------------------------------------
// The finders and the Design page

async function findCases(): Promise<Json[]> {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-r158-find-"));
  try {
    await mkdir(join(tmp, "has", SCENARIO_DIR), { recursive: true });
    await mkdir(join(tmp, "עברית", SCENARIO_DIR), { recursive: true });
    const unmask = (s: string) => s.replace("<tmp>", slash(tmp));
    const mask = (s: string | undefined) => (s === undefined ? null : s.startsWith(HERE) ? slash(`<here>${s.slice(HERE.length)}`) : slash(s).split(slash(tmp)).join("<tmp>"));
    const cases: Json[] = [];
    for (const candidates of [[], [null], ["", "<tmp>/none"], ["<tmp>/none", "<tmp>/has"], ["<tmp>/עברית", "<tmp>/has"], [null, "<tmp>/has/"]]) {
      const found = findDesignRepo(candidates.map((c) => (c === null ? undefined : unmask(c))));
      cases.push({ fn: "repo", i: { candidates, existing: ["<tmp>/has", "<tmp>/עברית", "<here>"] }, o: mask(found) });
    }
    const sources = [
      { candidates: ["/a"], existing: ["/a"], resources: "/res" },
      { candidates: [null, "", "/b/x/../c/"], existing: ["/b/c"], resources: "/res" },
      { candidates: ["/none"], existing: ["<here>"], resources: "/res" },
      { candidates: ["/none"], existing: [`/res/${BUNDLED_SCENARIOS}`], resources: "/res/" },
      { candidates: ["/none"], existing: [], resources: "/res" },
      { candidates: [], existing: [`/res/${BUNDLED_SCENARIOS}`], resources: "" },
      { candidates: [], existing: [`/res/${BUNDLED_SCENARIOS}`], resources: null },
      { candidates: ["/תיקייה"], existing: ["/תיקייה"], resources: null },
    ];
    for (const s of sources) {
      // What exists is named by the folder itself: the scenarios folder for a source folder.
      const set = new Set(s.existing.map((e) => (e.endsWith(BUNDLED_SCENARIOS) ? e : `${e === "<here>" ? slash(HERE) : e}/${SCENARIO_DIR}`)));
      const found = findDesignSources(s.candidates.map((c) => c ?? undefined), { resourcesPath: s.resources ?? undefined, dataDir: "/data", exists: (p) => set.has(slash(p).replace(/^[A-Za-z]:/, "")) || set.has(slash(p)) });
      const o = found ? { ...(found.repo ? { repo: mask(found.repo) } : {}), scenarios: mask(found.scenarios), out: mask(found.out), bundled: found.bundled } : null;
      cases.push({ fn: "sources", i: s, o });
    }
    return cases;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const canvas = JSON.stringify({ v: 3, extra: "נשמר", boards: { "A.dc.html": { x: 0, y: 0, w: 1200, h: 700, title: "A" }, "B.dc.html": { x: 1500, y: 0, w: 390, h: 800, title: "B" } }, order: ["A.dc.html"], notes: {}, noteOrder: [] });
const board = (changedAt: string) => ({ title: "t", group: "g", viewport: "desktop", w: 1200, h: 700, hash: "h", changedAt });

async function pageCases(): Promise<Json[]> {
  const cases: Json[] = [];
  const folder = async (files: Array<[string, string]>, act: (out: string) => Promise<unknown>, fn: string, i: Json) => {
    const tmp = await mkdtemp(join(tmpdir(), "kesher-r158-page-"));
    try {
      await put(tmp, files.map(([n, x]) => [`out/${n}`, x]));
      let result: unknown = null;
      let error: string | null = null;
      try {
        result = (await act(join(tmp, "out"))) ?? null;
      } catch (e) {
        const m = (e as Error).message;
        error = m === "bad board name" ? m : "failed";
      }
      const after = fn === "note" ? clean(await tree(tmp, "out"), tmp) : [];
      cases.push(JSON.parse(JSON.stringify({ fn, i: { files, ...i }, o: { result, error, files: after } })) as Json);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  };
  const state = (boards: Json, pending: string[] = [], base = "") => ["state.json", JSON.stringify({ boards, pending, base })] as [string, string];
  const boards = { "b.dc.html": board("2026-01-01"), "A.dc.html": board("2026-01-01"), "c.dc.html": board("2026-03-01"), "d.dc.html": board("2025-01-01") };
  const last: [string, string] = ["last.json", JSON.stringify({ at: "x", ms: 1.5, diff: { added: [], changed: [], same: [], removed: [] }, errors: ["שגיאה"] })];
  const reads: Array<Array<[string, string]>> = [
    [],
    [state({})],
    [state(boards, ["d.dc.html"], "v1"), ["BASE_VERSION", " v1 \n"], ["notes.json", JSON.stringify({ "A.dc.html": "הערה", "b.dc.html": null })], last],
    [state(boards, ["d.dc.html"], "v1"), ["BASE_VERSION", "v2"], last],
    [["state.json", "not json"], ["notes.json", "["], ["last.json", "null"]],
    [["state.json", "{}"]],
    [["state.json", "null"]],
  ];
  for (const files of reads) await folder(files, readDesignOut, "read", {});
  const notes: Array<{ name: string; text: string; files: Array<[string, string]> }> = [
    { name: "A.dc.html", text: "  הערה חדשה  ", files: [["project/canvas.json", canvas], state(boards, ["A.dc.html", "gone.dc.html"])] },
    { name: "A.dc.html", text: "   ", files: [["project/canvas.json", canvas], ["notes.json", JSON.stringify({ "A.dc.html": "old", "B.dc.html": "kept" })], ["project/A.dc.html", "x"], state(boards, ["A.dc.html"])] },
    { name: "B.dc.html", text: "א".repeat(2500), files: [] },
    { name: "Nope.dc.html", text: "x", files: [] },
    { name: "../A.dc.html", text: "x", files: [] },
    { name: "A.dc.html\n", text: "x", files: [] },
    { name: "1.dc.html", text: "x", files: [] },
    { name: "", text: "x", files: [] },
    { name: "אב.dc.html", text: "x", files: [] },
    { name: `${"a".repeat(71)}.dc.html`, text: "x", files: [] },
    { name: `${"a".repeat(72)}.dc.html`, text: "x", files: [] },
    { name: "A.dc.html", text: "x", files: [["project/canvas.json", "[]"]] },
    { name: "A.dc.html", text: "x", files: [["notes.json", "null"]] },
  ];
  for (const n of notes) await folder(n.files, (out) => setBoardNote(out, n.name, n.text), "note", { name: n.name, text: n.text });
  return cases;
}

test("design_render golden", async (t) => {
  const cases: Json[] = [
    { fn: "consts", o: [SCENARIO_DIR, OUT_DIR, BUNDLED_SCENARIOS, BOARD_NAME.source, FAKE_VAPID.length > 0], blank: png(0).toString("base64") },
    ...(await findCases()),
    ...(await renderCases(t)),
    ...(await pageCases()),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_render", cases);
  assert.deepEqual(readGolden("design_render").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
