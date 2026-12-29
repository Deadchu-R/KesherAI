/** The fixture of the Rust port of design-hub.ts (apps/kesherd/crates/kesher-core/tests/design_hub.rs). Made-up data only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import {
  FAKE_VAPID, HUB_DEVICE_ID, HUB_ORIGIN_JS, HUB_PUBLIC, HUB_PUBLIC_ORIGIN, HUB_PUSH_JS, HUB_SEED_JS, PC_OPT_IN,
  hubAgentState, hubOwnerState, hubPlan, hubPublicDir, hubStaticFile, hubTasks, startHubServer,
} from "./design-hub.js";
import { parseScenarioFile, type HubSeed } from "./design-scenarios.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The made-up site's files; each one's text is `body of <name>`. */
const FILES = ["index.html", "connect.html", "__blank", "js/a.js", "sub/index.html", "app.css", "manifest.webmanifest", "data.json", "icon.png", "IMG.PNG", "noext", ".js", "עברית.txt", "two..dots.js"];

const PATHS = [
  "/", "/connect", "/__blank", "/index.html", "/index.html/", "/js/a.js", "/js//a.js", "/js/./a.js", "/js/../index.html", "/sub/../js/a.js", "/sub/index.html", "/sub", "/sub/", "/js", "/missing.js",
  "", "index.html", ".", "..", "/.", "/..", "//index.html", "/connect/", "/Connect", "/.js", "/noext", "/two..dots.js", "/a\\b", "/a%5Cb", "/x%00", "/%E0%A4%A", "/%", "/%zz", "/%C3", "/%ED%A0%80", "/%2F", "/js%2Fa.js",
  "/%D7%A2%D7%91%D7%A8%D7%99%D7%AA.txt", "/עברית.txt", "/../hub-secret.txt", "/%2e%2e/hub-secret.txt", "/%2E%2E%2Fhub-secret.txt", "/js/../../hub-secret.txt", "/../site-other/x.js", "/../site/index.html", "/C:/index.html", "/index.html%3Fq",
];

const SERVED = [
  "/", "/connect", "/__blank", "/__blank?x=1", "/__blank/", "/js/a.js?v=2&w=?", "/app.css", "/manifest.webmanifest", "/data.json", "/icon.png", "/IMG.PNG", "/noext", "/.js", "/index.html", "/two..dots.js",
  "/%D7%A2%D7%91%D7%A8%D7%99%D7%AA.txt", "/missing", "/api/state", "/js", "/%E0%A4%A", "/..%2Fhub-secret.txt", "/../hub-secret.txt", "/?q=1",
];

function ask(base: string, path: string): Promise<Record<string, unknown>> {
  const at = new URL(base);
  return new Promise((ok, fail) => {
    get({ host: at.hostname, port: at.port, path, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => ok({ status: res.statusCode, type: res.headers["content-type"] ?? null, cache: res.headers["cache-control"] ?? null, body }));
    }).on("error", fail);
  });
}

/** Cases that need files: the lookup and the server, on a made-up site in a temporary folder. */
async function siteCases(): Promise<unknown[]> {
  const top = await mkdtemp(join(tmpdir(), "hub-identity-"));
  const root = join(top, "site");
  try {
    for (const name of FILES) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), `body of ${name}`);
    }
    await mkdir(join(top, "site-other"));
    await writeFile(join(top, "site-other", "x.js"), "outside");
    await writeFile(join(top, "hub-secret.txt"), "secret");
    const cases: unknown[] = [{ fn: "site", i: FILES, o: null }];
    for (const suffix of ["", "/", "/js/..", "/./", "/js"]) {
      for (const path of suffix ? ["/", "/a.js", "/index.html", "/js/a.js", "/../index.html"] : PATHS) {
        const file = hubStaticFile(root + suffix, path);
        cases.push({ fn: "static", i: { suffix, path }, o: file === undefined ? null : relative(root, file).split(sep).join("/") });
      }
    }
    const server = await startHubServer(root);
    try {
      cases.push({ fn: "start", i: null, o: server.base.replace(/\d+$/, "PORT") });
      for (const path of SERVED) cases.push({ fn: "serve", i: path, o: await ask(server.base, path) });
    } finally {
      server.close();
    }
    return cases;
  } finally {
    await rm(top, { recursive: true, force: true });
  }
}

const seedOf = (hub: object): HubSeed => parseScenarioFile(JSON.stringify({ group: "האב", target: "hub", boards: [{ id: "H", title: "t", route: "#tasks", hub }] }), "hub.json")[0]!.hub!;
/** A seed taken as it is, past the schema (wrong types inside its records and rows). */
const raw = (hub: Record<string, unknown>): HubSeed => ({ pcs: [], tasks: [], agents: [], boards: [], quotas: [], claudeWork: [], taskChat: [], ...hub }) as unknown as HubSeed;

const NOW = Date.parse("2026-11-21T09:00:00Z");
const pc = { id: "pc1", name: "המחשב" };
const row = (more: Record<string, unknown>): Record<string, unknown> => ({ id: "a-b_1", kind: "local", name: "Local", ...more });

const FULL = {
  signedIn: true,
  owner: { paused: true, connections: [{ id: "c1", name: "Claude" }], "2": "two", extra: "עוד" },
  setup: { allowedEmail: true, googleClientId: false },
  device: { name: "הטלפון" },
  pcs: [pc, { id: "pc2", name: "PC", online: false, kind: "claude-chat", away: { update: "1.2.3" } }],
  tasks: [{ title: "משימה", status: "running" }, {}, { taskId: "mine", createdAt: 5, history: [] }, { createdAt: "yesterday", status: 7, history: "no", to: "pc1", "7": "x" }],
  agents: [{ pc: "pc1", runId: "in-1", state: { title: "בדיקה", state: "done" }, events: [{ type: "cancelled" }, { type: "cancelled", seq: 9, t: 1 }, {}] }, { pc: "pc2", runId: "r_2" }],
  boards: [{ pc: "pc1", items: [{ text: "א" }, { status: "done", id: "z" }, { priority: 1, at: 3 }] }, { pc: "pc2", items: [{ status: "done" }], doneTotal: 12 }, { pc: "pc2" }, { pc: "pc1", doneTotal: 0, items: [{ status: "done" }] }],
  quotas: [{ pc: "pc1", items: [row({ state: "low", group: "chat", bars: [{ label: "  5h \n window ", left: 1.5, used: 2.9, limit: 0, resetAt: 100.5, pace: 3, outAt: -1 }] })] }],
  claudeWork: [{ pc: "pc1", sessions: [{ title: "שיחה" }], running: [] }, { pc: "pc2" }],
  taskChat: [{ role: "user", text: "שלום" }, { id: "own", at: 1 }, {}],
  push: true,
};

const QUOTA_ROWS: unknown[][] = [
  [],
  [null, 5, "x", [], {}, row({ id: "bad id" }), row({ id: "" }), row({ id: "x".repeat(65) }), row({ id: 3 }), row({ id: "עברית" }), row({ name: " \t " }), row({ name: 4 }), row({ kind: "other" }), row({ kind: 1 })],
  [row({ id: "x".repeat(64), name: `  שם\u00a0ארוך \n ${"מ".repeat(80)}`, state: "full", group: "other", bars: "none" })],
  [row({ bars: [null, 1, {}, { label: "" }, { label: 5 }, { label: "ל".repeat(50), left: -2, used: -1, limit: 10, pace: 0, outAt: 9 }, { label: "a", left: "1", used: "2", pace: -1, resetAt: 0 }, { label: "b", left: 0.25, pace: 0.5 }, ...Array.from({ length: 6 }, (_, n) => ({ label: `n${n}` }))] })],
  [row({ today: { runs: 3.7, done: 1, partial: -1, failed: "2", rateLimited: 0 }, total: { runs: 9, since: 0 } }), row({ today: { done: 1 }, total: { runs: 1, since: 55.5 } }), row({ today: [], total: "all" })],
  [row({ tokensToday: 0, cacheReadToday: 12.9, week: { tokens: 0, cacheRead: 0 }, until: 0, batchTokens: 0, batchSavedUsd: 0.00005, lastRateLimitAt: 7, readAt: 8, stale: "yes", offWhy: "other", model: " \n " }), row({ week: { cacheRead: 4 }, until: 3, batchSavedUsd: 2e12, stale: true, offWhy: "signed-out", model: " gemini  pro ", avgMinutes: 0.25 }), row({ avgMinutes: 20000, batchSavedUsd: -1 }), row({ avgMinutes: -1, week: "x" })],
  [row({ sources: [null, { kind: "tasks", label: "משימות", tokens: 5.5, share: 2 }, { kind: "remote", label: "r", share: -1 }, { kind: "bootkeh", label: "b", share: "1" }, { kind: "x", label: "y" }, { kind: "chat" }] }), row({ sources: [] }), row({ sources: Array.from({ length: 12 }, () => ({ kind: "chat", label: "c", share: 0.5 })) })],
  [row({ byTask: { tasks: 4, done: 2.5, successPct: 101, successPctAll: 100 }, todayByTask: { tasks: 0, successPct: 50.9, successPctAll: 60 } }), row({ byTask: { done: 1 }, todayByTask: 3 })],
  [row({ health: { ok: true, model: "m", ms: 0, at: 5 } }), row({ health: { ok: "true", ms: 3.5, at: 5 } }), row({ health: { ok: true, ms: 3, at: 0 } }), row({ health: { at: 4 } }), row({ health: [] })],
  [row({ movedTo: [{ name: " a  b ", tasks: 2 }, { name: "", tasks: 2 }, { name: "c", tasks: 0 }, null, { name: "d", tasks: 0.5 }] }), row({ movedTo: [] }), row({ movedTo: Array.from({ length: 9 }, (_, n) => ({ name: `n${n}`, tasks: n })) })],
  Array.from({ length: 30 }, (_, n) => (n % 3 ? row({ id: `q${n}` }) : null)),
];

/** Cases that need no files. */
function pureCases(): unknown[] {
  const cases: unknown[] = [];
  const constants = { HUB_PUBLIC, FAKE_VAPID, PC_OPT_IN, HUB_DEVICE_ID, HUB_SEED_JS, HUB_PUSH_JS, HUB_PUBLIC_ORIGIN, HUB_ORIGIN_JS };
  for (const [name, value] of Object.entries(constants)) cases.push({ fn: "constant", i: name, o: value });
  for (const repo of ["/repo", "/repo/", "", ".", "..", "../x", "a//b/../c", "/", "/a/./b", "/a/../..", "a/../..", "מאגר/א"]) cases.push({ fn: "publicDir", i: repo, o: hubPublicDir(repo).split(sep).join("/") });

  const presence = [{ id: "pc1", name: "המחשב", kind: "pc", online: true }, { id: "pc2", name: "", kind: "claude-chat", online: false, publicKey: "kept?", agents: [1], "3": true }];
  for (const seed of [seedOf({}), seedOf(FULL), raw({ owner: { devices: [], agents: null, queued: "many" } }), raw({ owner: null })]) {
    for (const list of [[], presence]) cases.push({ fn: "owner", i: { seed, presence: list }, o: hubOwnerState(seed, list) });
  }
  for (const seed of [seedOf({}), seedOf(FULL), raw({ tasks: [{ createdAt: null, status: null, history: null, taskId: 1, title: ["א"] }, { createdAt: -5.5, status: "" }] })]) {
    for (const now of [NOW, 0]) cases.push({ fn: "tasks", i: { seed, now }, o: hubTasks(seed, now) });
  }
  const states: unknown[] = [undefined, null, "running", "done", "failed", "cancelled", "Done", "", "בוצע", 0, true, {}, [], ["done"], [["failed"]], ["done", "done"], [null]];
  for (const state of states) {
    const s = state === undefined ? {} : { state };
    cases.push({ fn: "agent", i: { s, runId: "r1", now: NOW }, o: hubAgentState(s, "r1", NOW) });
  }
  const over = { runId: "other", title: "כותרת", step: 3, endedAt: 1, fileNames: ["א.ts"], "1": 2, state: "done" };
  cases.push({ fn: "agent", i: { s: over, runId: "", now: 1.5 }, o: hubAgentState(over, "", 1.5) });

  const seeds: HubSeed[] = [
    seedOf({}),
    seedOf(FULL),
    seedOf({ agents: [{ pc: "nope", runId: "r1" }] }),
    seedOf({ pcs: [pc], boards: [{ pc: "לא" }] }),
    seedOf({ quotas: [{ pc: "nope", items: [] }] }),
    seedOf({ claudeWork: [{ pc: "" }] }),
    seedOf({ agents: [{ pc: "a", runId: "1" }], boards: [{ pc: "b" }], quotas: [{ pc: "c" }] }),
    seedOf({ boards: [{ pc: "b" }], claudeWork: [{ pc: "d" }] }),
    raw({ device: null, pcs: [pc], boards: [{ pc: "pc1", items: [{ status: "done" }], doneTotal: null }] }),
    ...QUOTA_ROWS.map((items) => raw({ pcs: [pc], quotas: [{ pc: "pc1", items }] })),
    raw({ pcs: [pc], quotas: [{ pc: "pc1", items: "none" }] }),
  ];
  const plan = (seed: HubSeed, now: number) => {
    try {
      cases.push({ fn: "plan", i: { seed, now }, o: { ok: hubPlan(seed, now), error: null } });
    } catch (e) {
      cases.push({ fn: "plan", i: { seed, now }, o: { ok: null, error: (e as Error).message } });
    }
  };
  for (const seed of seeds) plan(seed, NOW);
  for (const now of [0, 1.5, -86_400_000, 9e15]) plan(seedOf(FULL), now);
  return cases;
}

test("the design-hub fixture is what the TypeScript gives", async () => {
  const cases = [...(await siteCases()), ...pureCases()];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_hub", cases);
  assert.deepEqual(readGolden("design_hub").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
