import assert from "node:assert/strict";
import { test } from "node:test";
import { moeDownloadState, type MoeJob } from "./moe-tune-text";

const r = { repo: "a/b", filePattern: "Q3/", parts: 2, sizeGb: 2 };
const job = (path: string, status: string, gb: number): MoeJob => ({ status, received: gb * 1024 ** 3, hub: { repo: "a/b", path } });

test("MoE download state: all files of the quant together; other files, failed and cancelled ones do not count", () => {
  assert.deepEqual(moeDownloadState(r, [job("other.gguf", "done", 1), job("Q3/1.gguf", "cancelled", 1)]), { state: "none" });
  assert.deepEqual(moeDownloadState(r, [job("Q3/1.gguf", "done", 1), job("Q3/2.gguf", "active", 0.5)]), { state: "busy", percent: 75 });
  assert.deepEqual(moeDownloadState(r, [job("Q3/1.gguf", "done", 1), job("Q3/2.gguf", "done", 1)]), { state: "done" });
});
