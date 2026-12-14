import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExtensionSnapshot } from "@kesher/shared";
import { EXT_SYNC_KEY, loadExtensionSnapshot, promptsFromSnapshot, saveExtensionSnapshot, syncExtensions, type SyncStorage } from "./extension-sync-cache.js";

function store(): SyncStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const snap = (at: number, command = "summary") =>
  buildExtensionSnapshot({ extensions: [], plugins: [], commands: [{ command, title: "T", text: "Read C:\\Users\\me\\a.md" }, { command: "p:go", title: "Go", text: "$ARGUMENTS", plugin: "p", hint: "[x]" }] }, at);

test("a kept snapshot is read back checked, and never replaced by an older one", () => {
  const s = store();
  assert.equal(loadExtensionSnapshot(s), undefined);
  assert.equal(saveExtensionSnapshot(snap(10), s), true);
  assert.equal(loadExtensionSnapshot(s)?.at, 10);
  assert.equal(saveExtensionSnapshot(snap(5, "old"), s), false);
  assert.equal(loadExtensionSnapshot(s)?.commands[0]?.command, "summary");
  assert.equal(saveExtensionSnapshot({ v: 1, at: 20 }, s), false, "an invalid snapshot is not kept");
  s.data.set(EXT_SYNC_KEY, "{not json");
  assert.equal(loadExtensionSnapshot(s), undefined);
});

test("promptsFromSnapshot gives the / menu's shape without machine paths", () => {
  const list = promptsFromSnapshot(snap(1));
  assert.deepEqual(list, [
    { id: "saved:summary", command: "summary", title: "T", text: "Read <path>" },
    { id: "plugin:p:go", command: "p:go", title: "Go", text: "$ARGUMENTS", plugin: "p", hint: "[x]" },
  ]);
  assert.deepEqual(promptsFromSnapshot(undefined), []);
});

test("syncExtensions reads once per visit, keeps the PC's copy, and falls back to the kept one offline", async () => {
  const s = store();
  let reads = 0;
  const first = await syncExtensions(async () => (reads++, snap(30)), s, true);
  assert.equal(first?.at, 30);
  await syncExtensions(async () => (reads++, snap(40)), s);
  assert.equal(reads, 1, "once per visit");
  const offline = await syncExtensions(() => Promise.reject(new Error("PC unreachable")), s, true);
  assert.equal(offline?.at, 30);
});
