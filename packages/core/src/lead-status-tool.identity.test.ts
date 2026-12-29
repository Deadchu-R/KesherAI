/** The cases lead_status_tool.rs replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { leadStatusTools } from "./lead-status-tool.js";

const NOW = 2_000_000_000;
const HOUR = 3_600_000;
const t = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, title: `Task <b>${id}</b>`, status, runBy: "codex", executor: "auto", ...over });

async function cases(): Promise<unknown[]> {
  const plan = [{ content: "a", status: "completed" }, { content: "b", status: "done" }, { content: "c", status: "pending" }];
  const board = [
    t("w1", "waiting", { queued: 2 }), t("w2", "queued", { queued: 1 }), t("w3", "waiting", { runBy: "opencode" }), t("w4", "waiting", { runBy: "ghostcli" }), t("w5", "queued", { runBy: "ghostcli", queued: 0 }), t("w6", "queued", { runBy: undefined }),
    t("r1", "running", { plan }), t("r2", "running", { plan: [] }), t("r3", "running", { plan: [{ content: "a", status: "done" }], title: "x".repeat(200) }),
    t("f1", "failed", { endedAt: NOW - HOUR }), t("f2", "failed"), t("n1", "needs-approval"), t("p1", "partial", { endedAt: NOW }), t("a1", "waiting", { runAsk: { x: 1 } }), t("a2", "deferred-quota", { runAsk: true }), t("a3", "done", { runAsk: true }),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => t(`d${i}`, "done", { endedAt: NOW - i * HOUR, runBy: i % 2 ? "codex" : "claude" })),
    t("old", "done", { endedAt: NOW - 25 * HOUR }), t("future", "done", { endedAt: NOW + 1 }), t("ent", "queued", { title: "<script>x</script> כותרת &amp; עוד", queued: 3 }),
  ];
  const out: unknown[] = [];
  const list: Array<[unknown[] | null, number | null]> = [[board, 3], [board, 0], [[], 0], [[], 2], [null, null], [[t("x", "running")], null]];
  for (const [tasks, approvals] of list) {
    const tool = leadStatusTools({
      now: () => NOW,
      tasks: async () => { if (!tasks) throw new Error("no"); return tasks as InboxTaskView[]; },
      approvals: async () => { if (approvals === null) throw new Error("no"); return approvals; },
    })[0]!;
    out.push({ tasks: tasks ? (JSON.parse(JSON.stringify(tasks)) as unknown) : null, approvals, now: NOW, spec: tool.spec, value: await tool.run({}, {} as never) });
  }
  return out;
}

test("lead status Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("lead_status_tool", c);
  assert.deepEqual(readGolden("lead_status_tool").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
