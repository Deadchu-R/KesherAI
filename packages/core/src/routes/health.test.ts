import { test } from "node:test";
import assert from "node:assert/strict";
import type { KesherServices } from "../services.js";
import { runningNow } from "./health.js";

test("running now: moving downloads, running tasks' titles (5 at most, trimmed) and self-work", async () => {
  const s = {
    downloads: { list: () => [{ status: "downloading" }, { status: "verifying" }, { status: "paused" }, { status: "done" }] },
    taskInbox: { list: async () => [...Array.from({ length: 7 }, (_, i) => ({ status: "running", title: `Task ${i} ${"x".repeat(100)}` })), { status: "waiting", title: "Not yet" }] },
    selfWork: { current: { status: "running" } },
  } as unknown as Pick<KesherServices, "downloads" | "taskInbox" | "selfWork">;
  const r = await runningNow(s);
  assert.equal(r.downloads, 2);
  assert.equal(r.tasks.length, 5);
  assert.ok(r.tasks.every((t) => t.length <= 80 && t.startsWith("Task ")));
  assert.equal(r.selfWork, true);
  const none = await runningNow({ downloads: { list: () => [] } } as unknown as Pick<KesherServices, "downloads" | "taskInbox" | "selfWork">);
  assert.deepEqual(none, { downloads: 0, tasks: [], selfWork: false });
});
