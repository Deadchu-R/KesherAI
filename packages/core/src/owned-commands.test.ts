import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedCommands } from "./owned-commands.js";

const TOKEN = "test-token-0123456789";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "owned commands "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake kesherd port: every request gets `answer` and is recorded. */
function fakeKesherd(answer: () => Response) {
  const calls: { method: string; body: string }[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    calls.push({ method: String(init?.method), body: String(init?.body ?? "") });
    return answer();
  };
  const options: KesherdPortOptions = { enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch };
  return { calls, options };
}

/** The app's own change: read the list, add one line, write it back. */
async function appAdds(store: OwnedCommands, line: string) {
  return store.locked(async () => {
    const before = (await store.text()) ?? "";
    await writeFile(store.file, `${before}${line}\n`, "utf8");
    return line;
  });
}

test("owned commands: with kesherd off the app makes the change and writes the file", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "data", "list.txt");
  const store = new OwnedCommands(file, "/store/list", () => undefined);

  const answer = await store.one(async () => {
    assert.equal(await store.send({ op: "add", text: "a" }), undefined);
    return appAdds(store, "a");
  });

  assert.equal(answer, "a");
  assert.equal(await readFile(file, "utf8"), "a\n");
});

test("owned commands: with kesherd answering its result is used and the app does not write", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "data", "list.txt");
  const { calls, options } = fakeKesherd(() => new Response('{"id":"k1"}', { status: 200 }));
  const store = new OwnedCommands(file, "/store/list", () => options);

  const result = await store.one(async () => {
    const sent = await store.send({ op: "add", text: "b" });
    if (sent !== undefined) return sent;
    return appAdds(store, "b");
  });

  assert.deepEqual(result, { id: "k1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { op: "add", text: "b" });
  await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
});

test("owned commands: a change bigger than 1 MB is made by the app, not sent to kesherd", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "data", "list.txt");
  const { calls, options } = fakeKesherd(() => new Response('{"id":"k2"}', { status: 200 }));
  const store = new OwnedCommands(file, "/store/list", () => options);
  const big = { op: "add", text: "x".repeat(1_000_001) };

  const sent = await store.one(() => store.send(big));
  assert.equal(sent, undefined);
  assert.equal(calls.length, 0);

  await store.one(() => appAdds(store, "big"));
  assert.equal(await readFile(file, "utf8"), "big\n");
});

test("owned commands: two changes at once both land, because the lock is held while reading and writing", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "data", "list.txt");
  const store = new OwnedCommands(file, "/store/list", () => undefined);

  await Promise.all([
    store.one(() => appAdds(store, "first")),
    store.one(() => appAdds(store, "second")),
    store.one(() => appAdds(store, "third")),
  ]);

  const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean).sort();
  assert.deepEqual(lines, ["first", "second", "third"]);
});

test("owned commands: a missing file and a missing folder are created", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "new", "deep", "list.txt");
  const store = new OwnedCommands(file, "/store/list", () => undefined);

  assert.equal(await store.text(), undefined);
  await appAdds(store, "made");
  assert.equal(await readFile(file, "utf8"), "made\n");
});
