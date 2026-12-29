import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { RUN_STEP_TEXT_MAX, runStepsOf, type AgentEvent, type Conversation } from "@kesher/shared";
import { askRunSteps, CLOSED_CHAT_MIN_BYTES } from "./kesherd-closed-chat.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { runStepsReader } from "./runs.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** kesherd of the app whose data folder is `app`, reading `roots`; answers a path for requests that name `data`. */
async function kesherd(t: TestContext, app: string, roots: string[], data: string) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, roots)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return (path: string, headers?: Record<string, string>) => askKesherdRoute(path, data, { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } }, headers);
}

const todo = (...items: unknown[]) => ({ type: "todo", items });
const step = (state: string, title: string, activeForm?: string) => ({ id: "1", state, title, ...(activeForm === undefined ? {} : { activeForm }) });
const CHATS: Record<string, unknown[]> = {
  newest: [todo(step("pending", "old")), todo(step("done", "a"), step("in_progress", "b", " doing b \u00a0"), step("in_progress", "c")), { type: "todo" }],
  title: [todo(step("in_progress", "שלום", ""))],
  long: [todo(step("in_progress", "x".repeat(RUN_STEP_TEXT_MAX + 20)))],
  blank: [todo(step("in_progress", "  "))],
  finished: [todo(step("done", "a"))],
  cleared: [todo(step("done", "a")), todo()],
  none: [{ type: "user", text: "hi" }],
};

test("kesherd counts a closed run's steps as the app does", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "kesherd run steps "));
  t.after(() => removeAfterKesherd(data));
  const folder = join(data, "library", "conversations");
  await mkdir(folder, { recursive: true });
  const ask = await kesherd(t, data, [join(data, "library")], data);
  for (const [id, events] of Object.entries(CHATS)) {
    for (const packed of [false, true]) {
      const text = JSON.stringify({ id, events });
      await writeFile(join(folder, `${id}.json`), packed ? gzipSync(text) : text);
      const steps = runStepsOf(events as AgentEvent[]);
      assert.equal(await ask(`/api/runs/${id}/steps`), JSON.stringify(steps ? { steps } : {}), id);
    }
  }
  // Left to the app: a cut through a character, an item the app would throw on, no file.
  await writeFile(join(folder, "split.json"), JSON.stringify({ events: [todo(step("in_progress", `${"a".repeat(RUN_STEP_TEXT_MAX - 1)}😀`))] }));
  await writeFile(join(folder, "shape.json"), JSON.stringify({ events: [todo(null)] }));
  for (const id of ["split", "shape", "missing"]) assert.equal(await ask(`/api/runs/${id}/steps`), undefined, id);
});

test("the app asks for a big closed run's steps only when kesherd is on, and reads the chat itself otherwise", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "kesherd run steps "));
  t.after(() => removeAfterKesherd(library));
  await mkdir(join(library, "conversations"), { recursive: true });
  await writeFile(join(library, "conversations", "big.json"), Buffer.alloc(CLOSED_CHAT_MIN_BYTES));
  const services = (enabled: boolean) => ({ config: { kesherd: { enabled } }, paths: { library } }) as Parameters<typeof askRunSteps>[1];
  assert.equal(await askRunSteps("big", services(false), async () => "{}"), undefined);
  assert.equal(await askRunSteps("big", services(true), async () => "not json"), undefined);

  let reads = 0;
  const own = { getConversation: async () => (reads++, { events: CHATS.finished } as unknown as Conversation) };
  const moved = (answer: string | undefined) => runStepsReader(own, undefined, (id) => askRunSteps(id, services(true), async () => answer));
  assert.deepEqual(await moved('{"steps":{"done":2,"total":3}}')("big", "1"), { done: 2, total: 3 });
  assert.equal(await moved("{}")("big", "1"), undefined);
  assert.equal(reads, 0);
  assert.deepEqual(await moved(undefined)("big", "1"), { done: 1, total: 1 });
  assert.equal(reads, 1);
});
