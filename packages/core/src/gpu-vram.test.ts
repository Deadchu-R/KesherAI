import { test } from "node:test";
import assert from "node:assert/strict";
import { freeComfyVram, pollProcessVram } from "./gpu-vram.js";

test("pollProcessVram reads pid, name and MiB, and tolerates [N/A] and no driver", async () => {
  const rows = await pollProcessVram(async () => "1234, python.exe, 8120\n77, llama-server.exe, [N/A]\n");
  assert.deepEqual(rows, [
    { pid: 1234, name: "python.exe", usedMiB: 8120 },
    { pid: 77, name: "llama-server.exe", usedMiB: undefined },
  ]);
  assert.deepEqual(
    await pollProcessVram(async () => {
      throw new Error("no nvidia-smi");
    }),
    [],
  );
});

function fake(queue: unknown, ok = true) {
  const posts: string[] = [];
  const get = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(url);
      return { ok: true, json: async () => ({}) };
    }
    return { ok, json: async () => queue };
  }) as unknown as typeof fetch;
  return { get, posts };
}

test("/free is never sent while the queue runs, waits, or cannot be read", async () => {
  for (const q of [{ queue_running: [1], queue_pending: [] }, { queue_running: [], queue_pending: [1] }, {}]) {
    const f = fake(q);
    assert.equal((await freeComfyVram("http://c", f.get)).freed, false);
    assert.deepEqual(f.posts, []);
  }
  const bad = fake({ queue_running: [], queue_pending: [] }, false);
  assert.equal((await freeComfyVram("http://c", bad.get)).reason, "unreachable");
  assert.deepEqual(bad.posts, []);
});

test("/free is sent when the queue is empty", async () => {
  const f = fake({ queue_running: [], queue_pending: [] });
  assert.deepEqual(await freeComfyVram("http://c", f.get), { freed: true });
  assert.deepEqual(f.posts, ["http://c/free"]);
});
