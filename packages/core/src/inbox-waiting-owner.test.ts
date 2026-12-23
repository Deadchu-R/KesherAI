import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { TASK, fakeCoder, inboxFor, setup } from "./inbox-test-kit.js";
import { buildDesignQueue } from "./design-queue.js";

/** A task that waits for the owner (needs-approval, or an unanswered Run ask) never blocks the next runnable one. */

type Priv = {
  saved: { tasks: Array<{ id: string; status: string; runBy: string; runAsk?: unknown }> };
  pickNext: (pred: (t: { id: string; runBy: string; status: string }) => boolean) => { id: string } | undefined;
  cannotRun: (t: unknown) => unknown;
};

for (const ex of ["opencode", "claude"] as const) {
  test(`${ex} line: a needs-approval task at the head does not block the next waiting one`, async () => {
    const { root, repo } = await setup({ "c-20261222-01": TASK("c-20261222-01", ex, "size: S\n"), "c-20261222-02": TASK("c-20261222-02", ex, "size: S\n") });
    const { coder } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder);
    try {
      await inbox.sync();
      const p = inbox as unknown as Priv;
      p.saved.tasks.find((x) => x.id === "c-20261222-01")!.status = "needs-approval";
      const next = p.pickNext((x) => x.runBy === ex && (x.status === "waiting" || x.status === "deferred-quota"));
      assert.equal(next?.id, "c-20261222-02");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("antigravity: a task waiting for a Run tap does not count as running", async () => {
  const { root, repo } = await setup({ "c-20261222-03": TASK("c-20261222-03", "antigravity", "size: S\n"), "c-20261222-04": TASK("c-20261222-04", "antigravity", "size: S\n") });
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.sync();
    const p = inbox as unknown as Priv;
    const first = p.saved.tasks.find((x) => x.id === "c-20261222-03")!;
    first.runAsk = { requestId: "r", at: Date.now(), until: Date.now() + 60_000, left: 3 };
    const second = p.saved.tasks.find((x) => x.id === "c-20261222-04")!;
    const no = p.cannotRun(second) as { msg: string } | undefined;
    assert.doesNotMatch(no?.msg ?? "", /running|another task/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("design queue: proposals waiting for a decision do not hold back the next design", () => {
  const mk = (id: string) => ({ id, title: `design ${id}`, goal: `Design the screen "S ${id}"`, kind: "design", status: "queued" });
  const proposals = ["t1", "t2"].map((id, i) => ({ id: `d-20261222-00000${i}`, taskId: id, title: id, screen: id, kind: "new", state: "new" }));
  const q = buildDesignQueue({ tasks: [mk("t1"), mk("t2"), mk("t3")], proposals } as Parameters<typeof buildDesignQueue>[0]);
  assert.deepEqual(q.designs.map((d) => d.id), ["t3"]);
});
