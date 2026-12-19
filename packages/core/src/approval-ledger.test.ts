import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ledgerObserver, openApprovalLedger, rowHash } from "./approval-ledger.js";

const SHA = "a".repeat(64);

for (const backend of ["sqlite", "jsonl"] as const) {
  test(`approvals record (${backend}): answers chained by hash, newest first, with the approved file`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "led-"));
    const l = await openApprovalLedger(dir, backend === "jsonl" ? () => Promise.reject(new Error("no sqlite")) : undefined);
    assert.equal(l.backend, backend);
    const observe = ledgerObserver(l);
    observe("c1", { type: "approval_request", requestId: "r1", name: "run_command", artifact: { path: "i.exe", sha256: SHA, bytes: 3, source: "download", url: "https://dl.example/i.exe" } });
    observe("c1", { type: "approval_result", requestId: "r1", decision: "allow" });
    observe("c1", { type: "approval_request", requestId: "r2", name: "write_file" });
    observe("c1", { type: "approval_result", requestId: "r2", decision: "deny" });
    const rows = l.recent();
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.decision, "deny");
    assert.equal(rows[1]!.sha256, SHA);
    assert.equal(rows[1]!.url, "https://dl.example/i.exe");
    assert.equal(rows[0]!.prev, rows[1]!.hash);
    assert.deepEqual(l.verify(), { ok: true, rows: 2 });
    // A bad digest is not stored as one.
    assert.equal(l.append({ at: 1, conversationId: "c", requestId: "r3", tool: "t", decision: "allow", sha256: "nothex" })!.sha256, undefined);
  });
}

test("approvals record (sqlite): rows cannot be changed or removed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "led-"));
  const l = await openApprovalLedger(dir);
  l.append({ at: 1, conversationId: "c", requestId: "r", tool: "t", decision: "allow" });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "approvals.db"));
  assert.throws(() => db.exec("UPDATE approvals SET decision = 'deny'"), /append-only/);
  assert.throws(() => db.exec("DELETE FROM approvals"), /append-only/);
  db.close();
  assert.equal(l.verify().ok, true);
});

test("approvals record (jsonl): a changed row breaks the chain", async () => {
  const dir = await mkdtemp(join(tmpdir(), "led-"));
  const l = await openApprovalLedger(dir, () => Promise.reject(new Error("no sqlite")));
  l.append({ at: 1, conversationId: "c", requestId: "r1", tool: "t", decision: "deny" });
  l.append({ at: 2, conversationId: "c", requestId: "r2", tool: "t", decision: "allow" });
  const file = join(dir, "approvals.jsonl");
  await writeFile(file, (await readFile(file, "utf8")).replace('"decision":"deny"', '"decision":"allow"'));
  assert.deepEqual(l.verify(), { ok: false, rows: 2, brokenAt: 0 });
  assert.equal(rowHash({ at: 1, conversationId: "c", requestId: "r", tool: "t", decision: "allow" }, "").length, 64);
});
