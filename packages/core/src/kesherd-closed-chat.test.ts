import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import type { AgentEvent } from "@kesher/shared";
import { askClosedChat, CLOSED_CHAT_MIN_BYTES } from "./kesherd-closed-chat.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { handoffMessages, peekMessages } from "./routes/library.js";
import { watchChatMessages } from "./routes/watch-chats.js";
import { runActivity, transcriptOf } from "./runs.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** kesherd of the app whose data folder is `app`, reading `roots`; answers a path for requests that name `data`. */
async function kesherd(t: TestContext, app: string, roots: string[], data: string) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, roots)) }, stdio: "ignore" });
  t.after(() => void child.kill());
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return (path: string) => askKesherdRoute(path, data, { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } });
}

const call = (callId: string, name: string, input: Record<string, unknown>) => ({ type: "tool_call", callId, name, input });
const result = (callId: string, name: string, ok: boolean, diff?: string) => ({ type: "tool_result", callId, name, ok, output: "o", ...(diff === undefined ? {} : { diff }) });
const diff = (path: string) => `--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n-old\n+new\n+more`;

const EDITS = [
  { type: "user", text: "  שלום 😀 \u00a0 " },
  { type: "assistant", text: "" },
  { type: "assistant", text: "א".repeat(9000) },
  { type: "approval_request", requestId: "r1" },
  call("1", "edit_file", { path: "src/a.ts" }),
  result("1", "edit_file", true, diff("src/a.ts")),
  call("2", "apply", { path: null, file: "b.ts", command: "x".repeat(300) }),
  result("2", "apply", true, diff("ignored.ts")),
  call("3", "patch", { path: 7, file: "n.ts" }),
  result("3", "patch", true, diff("from/diff.ts")),
  result("9", "lost", true, "@@\n+x"),
  call("4", "edit_file", { path: "no.ts" }),
  result("4", "edit_file", false, diff("no.ts")),
  call("5", "empty", { path: "", query: "q" }),
  call("6", "run_command", {}),
  call("5", "again", { url: "https://example.com" }),
  { type: "status", status: "error", message: "failed" },
  { type: "status", status: "error" },
  { type: "status", status: "done" },
];
const CHATS: Record<string, unknown[]> = {
  edits: EDITS,
  receipt: [...EDITS, { type: "receipt", files: [{ path: "r.ts", added: 2, removed: 0 }] }],
  stale: [{ type: "receipt", files: [] }, ...EDITS],
  long: Array.from({ length: 700 }, (_, i) => ({ type: i % 2 ? "assistant" : "user", text: `line ${i} ${"y".repeat(i)}` })),
  none: [],
  code: [
    { type: "user", text: "a\n```ts\nx\n```\u00a0b ``` open \ufeff" },
    { type: "assistant", text: "``````````" },
    { type: "assistant", text: "  \n " },
    { type: "user", text: "word ".repeat(100) },
  ],
  // The handoff's room runs out: four full messages, then nothing once 200 or less is left.
  room: Array.from({ length: 6 }, (_, i) => ({ type: i % 2 ? "assistant" : "user", text: ` ${i}${"ש".repeat(i === 4 ? 3800 : 4500)} ` })),
};

test("kesherd reads a saved chat as the app does, and only where the roots allow", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "kesherd closed chat "));
  const other = await mkdtemp(join(tmpdir(), "kesherd closed chat "));
  t.after(() => Promise.all([rm(data, { recursive: true, force: true }), rm(other, { recursive: true, force: true })]));
  const folder = join(data, "library", "conversations");
  await mkdir(folder, { recursive: true });
  const put = (id: string, events: unknown[], packed = false) => {
    const text = JSON.stringify({ id, title: "t", events });
    return writeFile(join(folder, `${id}.json`), packed ? gzipSync(text) : text);
  };
  const ask = await kesherd(t, data, [join(data, "library")], data);
  for (const [id, events] of Object.entries(CHATS)) {
    for (const packed of [false, true]) {
      await put(id, events, packed);
      const e = events as AgentEvent[];
      assert.equal(await ask(`/api/runs/${id}/transcript`), JSON.stringify({ lines: transcriptOf(e), activity: runActivity(e, new Set()) }), `${id} transcript`);
      assert.equal(await ask(`/api/watch/chats/${id}`), JSON.stringify({ messages: watchChatMessages(e) }), `${id} watch`);
      assert.equal(await ask(`/api/conversations/${id}/peek`), JSON.stringify({ messages: peekMessages(e) }), `${id} peek`);
      assert.equal(await ask(`/api/conversations/${id}/handoff`), JSON.stringify({ messages: handoffMessages(e) }), `${id} handoff`);
    }
  }
  // Left to the app: a cut through a character, half a pair, a shape the app would throw on, no file, a bad id.
  await put("split", [{ type: "user", text: `${"a".repeat(3999)}😀` }]);
  await put("half", [{ type: "user", text: "\ud800" }]);
  await put("noinput", [{ type: "tool_call", callId: "1", name: "x" }]);
  for (const id of ["split", "half", "noinput", "missing", "..%2Fedits"]) assert.equal(await ask(`/api/runs/${id}/transcript`), undefined, id);

  // The request names the app's data folder: another than kesherd's own is declined, and so is its own when the roots
  // file does not name the library.
  for (const refused of [await kesherd(t, other, [join(data, "library")], data), await kesherd(t, data, [join(data, "outputs")], data)]) {
    assert.equal(await refused("/api/runs/edits/transcript"), undefined);
    assert.equal(await refused("/api/watch/chats/edits"), undefined);
    assert.equal(await refused("/api/conversations/edits/peek"), undefined);
    assert.equal(await refused("/api/conversations/edits/handoff"), undefined);
  }
});

test("kesherd is asked only about a big chat, and only while it is on", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "kesherd closed chat "));
  t.after(() => rm(library, { recursive: true, force: true }));
  await mkdir(join(library, "conversations"));
  await writeFile(join(library, "conversations", "big.json"), Buffer.alloc(CLOSED_CHAT_MIN_BYTES));
  await writeFile(join(library, "conversations", "small.json"), "{}");
  const services = (enabled: boolean) => ({ config: { kesherd: { enabled } }, paths: { library } }) as Parameters<typeof askClosedChat>[2];
  const ask = (id: string, on = true) => askClosedChat("/api/x", id, services(on), async () => "asked");
  assert.deepEqual(await Promise.all([ask("big"), ask("small"), ask("missing"), ask("../big"), ask("big", false)]), ["asked", undefined, undefined, undefined, undefined]);
});
