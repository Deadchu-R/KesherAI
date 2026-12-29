/** The "one list" report and drafts: kesherd's answers equal the app's (port/one_list.rs). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { workListLines } from "@kesher/shared";
import type { TaskInbox } from "./inbox-runner.js";
import type { KesherdServices } from "./kesherd-port.js";
import { draftsFromKesherd, reportFromKesherd } from "./kesherd-one-list.js";
import { oneListTasksOf } from "./one-list-inputs.js";
import { oneListRoutes } from "./routes/one-list.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A list with the shapes the reader treats apart. */
const HARD = [
  "# Work list",
  "- ⬜ before any section: cat 3 – כלים בצ'אט: tools in the chat",
  "## 10 – **ביצועים** ##",
  "- ✅ 25.12 done and dusted. Second sentence",
  "- ⬜ 26.12.2026 cat 0a2 – אוטונומיה · run alone for a whole night",
  "  continued on the next line with `code`, *stars* (*more*) and a [link](http://x)",
  "",
  "  - a sub line <br> with ~~old~~ __bold__ text",
  "\t- a tabbed sub line",
  "- ⬜️ cat 16 - redesign, the home page again!",
  "- ⬜ cat 12: needs a Mac to be built",
  "- ⬜ cat 12: CHECKED ON THE PC already, nothing else",
  "- ⬜ cat 12: already r-20261220-7 on the board",
  "- ⬜ twin item of the same start, long enough to be cut at sixty characters: one",
  "- ⬜ twin item of the same start, long enough to be cut at sixty characters: two",
  "- 🟨 partly built thing that waits for a check",
  "- 🔨 being done by someone right now",
  "- 👤 for the owner only",
  "- ⏸️ paused for later",
  "* ⬜ cat 9 – phone & hub: a star bullet item",
  "12) ⬜ Cat 7 — a numbered bullet item here",
  "```",
  "- ⬜ cat 1 – inside a fence, never read",
  "```",
  `- ⬜ cat 2: ${"a very long sentence that goes on ".repeat(12)}`,
  `- ⬜ cat 2: ${"טקסט ארוך מאוד ".repeat(200)}`,
  "###   ",
  "- ⬜ cat 4: under an empty heading, live view",
  "## Backlog 12 – models",
  "- ⬜ a backlog item with no cat of its own",
  "## 11b other",
  "- ⬜ an item in a section whose number goes on",
  "- ⬜ cat 3 – odd-word rest of the name here",
  "- ⬜ cat 3.5 is a version, not a category",
].join("\r\n");

/** Tasks that point at items in every way, and some that point at none. */
function boardFor(list: string) {
  const items = workListLines(list, { partial: true });
  const statuses = ["queued", "running", "done", "waiting", "held", "skipped"];
  const base = (n: number) => ({ id: `r-20261226-${n}`, title: `task ${n}`, goal: "do it", status: statuses[n % statuses.length]!, category: undefined as string | undefined, note: undefined as string | undefined });
  return Array.from({ length: 300 }, (_, n) => {
    const item = items[(n * 7) % Math.max(1, items.length)];
    const t = base(n);
    if (n % 5 === 0 && item) t.goal = `WORK_LIST item: ${item.id} (docs)`;
    if (n % 5 === 1 && item) t.note = `x${item.id}-and more\nsee w-short`;
    if (n % 5 === 2 && item) t.title = `10 – ביצועים:  ${item.title.toUpperCase()}`;
    if (n % 5 === 3) t.title = ["0a – a", "Cat. 16: b", "17-c", "3D viewer", "cat 0a2 — d", "11 – e", "2 bugs"][n % 7]!;
    if (n % 11 === 0) t.category = ["5", "0b", "engines", "nonsense"][n % 4];
    return t;
  });
}

test("one list: kesherd's report and drafts equal the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-one-list "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [])) }, stdio: "ignore" });
  const here = Fastify();
  const moved = Fastify();
  t.after(async () => {
    await stopChild(child);
    await here.close();
    await moved.close();
    await rm(dir, { recursive: true, force: true });
  });
  const s = { paths: { root: dir }, config: { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } } } as unknown as KesherdServices;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => delete process.env.KESHERD_TOKEN);
  for (let i = 0; i < 100 && (await draftsFromKesherd(s, "", [])) === undefined; i++) await new Promise((r) => setTimeout(r, 50));

  let list = HARD;
  let tasks = boardFor(list);
  const inbox = { workList: async () => list, list: async () => tasks } as unknown as TaskInbox;
  await oneListRoutes(here, inbox);
  await oneListRoutes(moved, inbox, s);
  const same = async (name: string) => {
    for (const url of ["/api/task-inbox/one-list", "/api/task-inbox/one-list/drafts"]) {
      assert.equal((await moved.inject({ url })).body, (await here.inject({ url })).body, `${name} ${url}`);
    }
    // Not the fallback: kesherd itself answered both.
    assert.ok(await reportFromKesherd(s, list, oneListTasksOf(await inbox.list())), name);
    assert.ok(await draftsFromKesherd(s, list, await inbox.list()), name);
  };
  await same("hard");
  tasks = [];
  await same("no tasks");

  // The repository's own list, with a full board.
  list = await readFile(new URL("../../../docs/WORK_LIST.md", import.meta.url), "utf8").catch(() => HARD);
  tasks = boardFor(list);
  await same("the real list");

  // A list over kesherd's body limit is the app's to work out.
  list = `${HARD}\n${"x".repeat(1024 * 1024)}`;
  assert.equal(await draftsFromKesherd(s, list, []), undefined);
  assert.equal((await moved.inject({ url: "/api/task-inbox/one-list/drafts" })).body, (await here.inject({ url: "/api/task-inbox/one-list/drafts" })).body);
});
