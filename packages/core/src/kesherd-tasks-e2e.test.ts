/**
 * The task runner's switch end to end against a built kesherd (KESHERD_BIN; skipped without it): the switch on, a code
 * task runs through the app server and kesherd to a pushed branch in a temporary remote, with the relay check and the
 * progress note, then the switch off with nothing lost. The model is scripted and the remote is a folder: no network.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import type { ProviderFactory } from "@kesher/providers";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";
import { kesherdData } from "./test-utils.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

const TOKEN = "test-token-0123456789";
const MODEL = "ghostcli/claude-opus-5-5";
/** The file as the scripted model leaves it. */
const CHANGED = "export const a = 2;\n";

/** What the scripted relay was asked. */
const asked = { probes: 0, turns: 0, hanging: 0, stopped: 0 };

const factory: ProviderFactory = {
  type: "scripted-relay",
  displayName: "Scripted relay",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Scripted relay",
    location: "cloud",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: MODEL, providerId: config.id, providerModelId: "claude-opus-5-5", name: "m", category: "chat", location: "cloud" }],
    chatWithTools: async (req, signal, onText) => {
      const last = req.messages.at(-1)!;
      if (last.role === "user" && last.content === "Reply with: ok") {
        asked.probes++;
        return { text: "ok", toolCalls: [] };
      }
      asked.turns++;
      // A task that never answers, for Stop.
      if (req.messages.some((m) => typeof m.content === "string" && m.content.includes("HANG"))) {
        asked.hanging++;
        await new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
        asked.stopped++;
        throw new Error("Stopped.");
      }
      const wrote = req.messages.some((m) => m.role === "tool");
      if (!wrote && req.tools.some((x) => x.name === "edit_file")) return { text: "", toolCalls: [{ id: "e-1", name: "edit_file", arguments: { path: "apps/a.ts", old_text: "export const a = 1;\n", new_text: CHANGED } }] };
      // A short pause, so the run is seen while it is alive.
      await new Promise((r) => setTimeout(r, 1500));
      onText?.("Changed the value.");
      return { text: "Changed the value. Checked with git status.", toolCalls: [] };
    },
  }),
};

async function until(check: () => Promise<boolean> | boolean, what: () => string | Promise<string>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() >= end) assert.fail(`timed out: ${await what()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

const sh = async (cwd: string, ...args: string[]): Promise<string> => (await promisify(execFile)("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

/** A project whose remote is a bare folder, with the inbox's branch on it. */
async function project(t: TestContext): Promise<{ root: string; origin: string; repo: string }> {
  const root = await mkdtemp(join(tmpdir(), "kesher-tasks-e2e-"));
  t.after(() => rmRetry(root));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "-q", "--bare", "-b", "main", origin);
  await sh(root, "clone", "-q", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  await sh(repo, "config", "core.autocrlf", "false");
  for (const [k, v] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) await sh(repo, "config", k!, v!);
  await mkdir(join(repo, "apps"), { recursive: true });
  await writeFile(join(repo, "apps", "a.ts"), "export const a = 1;\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  return { root, origin, repo };
}

type Task = Record<string, unknown> & { id: string; status: string; branch?: string; note?: string };

test("the task runner end to end: on, a code task to its pushed branch, relay check and progress note, off, nothing lost", { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const p = await project(t);
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-e2e-data-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false } }));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // The machine's free space is not this test's subject: a temp folder that is not there reads as unknown, so kesherd's
  // system-drive guard (20 GB) does not hold the run. The 10 GB work-drive limit still applies.
  const env = { ...process.env, TMPDIR: join(dataDir, "no-temp"), TMP: join(dataDir, "no-temp"), TEMP: join(dataDir, "no-temp"), KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir, [p.repo, p.root])) };
  let child: ReturnType<typeof spawn> | undefined;
  let kesherdSaid = "";
  const stop = async () => {
    const c = child;
    child = undefined;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((done) => c.once("exit", done));
    c.kill("SIGKILL");
    await gone;
  };
  const run = async () => {
    if (child) return;
    child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--task-engine"], { env, stdio: ["ignore", "pipe", "pipe"] });
    for (const out of [child.stdout!, child.stderr!]) out.on("data", (d: Buffer) => (kesherdSaid = (kesherdSaid + d.toString()).slice(-4000)));
    await until(() => fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), () => `kesherd to start: ${kesherdSaid}`);
  };
  const link = { target: async () => ({ url, token: TOKEN }), stop: () => void stop() };
  /** The phone's live progress notes. */
  const notes: Array<{ title: string; body: string; stopTask?: string }> = [];
  const start = async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: link });
    server.services.registry.registerFactory(factory);
    await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "ghostcli", type: "scripted-relay", apiKey: "made-up-key" } });
    server.services.notifier.phone = async (n) => {
      if (n.progress !== undefined) notes.push(n);
    };
    return server;
  };
  let server = await start();
  t.after(async () => {
    await server.close();
    await stop();
    await rmRetry(dataDir);
  });
  const call = async (method: "GET" | "POST" | "PUT", path: string, payload?: Record<string, unknown>) => {
    const r = await server.app.inject({ method, url: path, ...(payload ? { payload } : {}) });
    assert.ok(r.statusCode < 300, `${method} ${path}: ${r.statusCode} ${r.body}`);
    return r.json() as Record<string, unknown>;
  };
  const restart = async () => {
    await server.close();
    server = await start();
  };
  const state = async () => (await call("GET", "/api/task-inbox?full=1")) as { tasks: Task[]; relay?: { health?: { ok?: boolean } } };
  const file = join(dataDir, "task-inbox.json");
  const queue = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown> & { tasks: Task[]; relayHealth?: { ok?: boolean }; relayLog?: unknown[] };
  const holder = async () => {
    const newest = (await readdir(dataDir)).flatMap((n) => /^task-inbox\.json\.engine\.(\d+)$/.exec(n)?.[1] ?? []).map(Number).sort((x, y) => x - y).at(-1);
    return newest === undefined ? undefined : readFile(join(dataDir, `task-inbox.json.engine.${newest}`), "utf8").then((text) => (JSON.parse(text) as { owner: string }).owner, () => undefined);
  };
  const says = async () => {
    const s = (await state().catch((e: Error) => ({ error: e.message }))) as Record<string, unknown>;
    return `${JSON.stringify({ tasks: s.tasks, ghostcli: (s.ghostcli as { ready?: boolean; note?: string } | undefined)?.note, relay: s.relay, error: s.error, asks: s.asks, paused: s.paused, holds: s.holds, busy: s.busy })}\nqueue ${(await readFile(file, "utf8").catch(() => "")).slice(0, 2500)}\nprobes ${asked.probes}, turns ${asked.turns}\nkesherd: ${kesherdSaid}`;
  };

  const sweep = async (id: string): Promise<string> => {
    const one = async (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: Record<string, unknown>) => {
      const r = await server.app.inject({ method, url: path, ...(payload ? { payload } : {}) });
      return `${method} ${path.replace(id, ":id")} ${r.statusCode}`;
    };
    const made = async (executor: string) => String((await call("POST", "/api/task-inbox/tasks", { title: `sweep ${executor}`, goal: "Sweep.", executor })).id);
    const t = `/api/task-inbox/tasks/${id}`;
    const held = await made("local");
    const out: string[] = [];
    for (const path of ["", "/search?q=clear", "/digest", "/failures?days=7", "/agent-board", "/dispatch/stats", "/dispatch/log", "/chat-code", "/work-list", "/step-rules", "/research", "/stuck-stops", "/codex/models"]) out.push(await one("GET", `/api/task-inbox${path}`));
    out.push(await one("GET", "/api/usage-log"));
    out.push(await one("GET", t));
    out.push(await one("GET", `${t}/review`));
    for (const path of ["/sync", "/sensitivity/recheck", "/claude/check", "/codex/check", "/worktree-cleanup"]) out.push(await one("POST", `/api/task-inbox${path}`, {}));
    out.push(await one("POST", "/api/usage-log/savings", {}));
    for (const path of ["queue", "unqueue", "ask", "run"]) out.push((await one("POST", `/api/task-inbox/tasks/${held}/${path}`, {})).replace(held, ":local"));
    out.push((await one("PUT", `/api/task-inbox/tasks/${held}/model`, { model: "" })).replace(held, ":local"));
    out.push((await one("PUT", `/api/task-inbox/tasks/${held}/category`, { category: "models" })).replace(held, ":local"));
    out.push((await one("PUT", `/api/task-inbox/tasks/${held}/only-this`, { on: true })).replace(held, ":local"));
    out.push((await one("PUT", `/api/task-inbox/tasks/${held}/paths`, { paths: ["apps/**"] })).replace(held, ":local"));
    out.push((await one("PUT", `/api/task-inbox/tasks/${held}/label`, { name: "n" })).replace(held, ":local"));
    out.push((await one("POST", `/api/task-inbox/tasks/${held}/reassign`, { to: "claude" })).replace(held, ":local"));
    for (const path of ["skip", "built"]) out.push((await one("POST", `/api/task-inbox/tasks/${held}/${path}`, {})).replace(held, ":local"));
    out.push(await one("POST", "/api/task-inbox/run-answer", { requestId: "0123456789abcdef", decision: "deny" }));
    out.push(await one("DELETE", "/api/task-inbox/step-rules?key=none"));
    out.push(await one("PUT", "/api/task-inbox/settings", { fetchMinutes: 5 }));
    out.push(await one("POST", "/api/task-inbox/assign/none", { to: "claude" }));
    out.push(await one("POST", "/api/task-inbox/chat-code/check", { title: "x", goal: "y" }));
    out.push(await one("POST", `${t}/answer`, { requestId: "0123456789abcdef", decision: "allow" }));
    return out.join("\n") + "\n";
  };

  // The switch on, by the card's own switch; it takes effect at the next start.
  await run();
  await call("PUT", "/api/kesherd", { enabled: true });
  await call("PUT", "/api/rust-groups/tasks", { owner: "kesherd" });
  Object.assign(server.services.config.taskInbox, {
    enabled: true,
    repo: p.repo,
    dailyCap: 10,
    notWhileGame: false,
    // The repository here has no packages to type-check.
    baseCheck: "git status",
    notWhileEditor: false,
    gpuBusyPercent: 0,
    opencode: { enabled: false },
    failover: { enabled: false },
    claude: { enabled: false },
    geminiCode: { enabled: false },
    geminiChat: { enabled: false },
    ghostcli: { enabled: true, goodHoursOnly: false, dailyCap: 10, parallel: 1, models: [] },
  });
  await server.services.saveConfig();
  await restart();
  await until(async () => (await holder()) === "kesherd", says);

  const id = String((await call("POST", "/api/task-inbox/tasks", { title: "Add a clear button", goal: "Add a clear function to apps. שלום", acceptance: "The list empties.", executor: "ghostcli", allowedPaths: ["apps/**"], check: "git status" })).id);
  await until(async () => {
    const task = (await state()).tasks.find((x) => x.id === id);
    return !!task && !["waiting", "running", "needs-approval"].includes(task.status);
  }, says, 120_000);

  const done = (await state()).tasks.find((x) => x.id === id)!;
  assert.ok(!["failed", "skipped"].includes(done.status), `${done.status}: ${done.note}`);
  assert.equal(await sh(p.origin, "show", `${done.branch}:apps/a.ts`), CHANGED.trim());
  assert.ok(asked.probes > 0, "the relay was checked");
  assert.equal((await queue()).relayHealth?.ok, true);
  assert.equal((await state()).relay?.health?.ok, true);
  assert.ok(notes.some((n) => n.stopTask === id), "a progress note was sent to the phone");

  // The page's review of the pushed work, and its approval.
  const review = await call("GET", `/api/task-inbox/tasks/${id}/review`);
  assert.match(JSON.stringify(review), /apps\/a\.ts/);
  await call("POST", `/api/task-inbox/tasks/${id}/review/approve`, {});

  // Stop on a run that the app does for the engine ends the app's chat turn too.
  const hung = String((await call("POST", "/api/task-inbox/tasks", { title: "Never ends", goal: "HANG", executor: "ghostcli", allowedPaths: ["apps/**"] })).id);
  await until(async () => asked.hanging > 0, says);
  assert.equal((await call("POST", `/api/task-inbox/tasks/${hung}/stop`)).stopped, true);
  await until(async () => asked.stopped > 0 && (await state()).tasks.find((x) => x.id === hung)!.status !== "running", says);

  const sweptOn = await sweep(id);

  // Off by the card's own switch.
  const before = await queue();
  const listedBefore = (await state()).tasks.map((x) => `${x.id} ${x.status} ${x.branch}`).sort();
  await call("PUT", "/api/rust-groups/tasks", { owner: "app" });
  await restart();
  await until(async () => (await holder()) === "app", says);
  await until(async () => (await state()).tasks.length === before.tasks.length, says);
  assert.deepEqual((await state()).tasks.map((x) => `${x.id} ${x.status} ${x.branch}`).sort(), listedBefore);
  const added = String((await call("POST", "/api/task-inbox/tasks", { title: "after", goal: "Later.", executor: "claude" })).id);
  assert.notEqual(added, id);
  const after = await queue();
  for (const task of before.tasks) {
    const other = after.tasks.find((x) => x.id === task.id)!;
    for (const [key, value] of Object.entries(task)) if (key !== "updatedAt") assert.deepEqual(other[key], value, `${task.id}.${key}`);
  }
  for (const key of Object.keys(before)) assert.ok(key in after, `the file keeps ${key}`);
  // Each of the page's routes answers with the same status on both runners.
  assert.equal(sweptOn, await sweep(id));
});
