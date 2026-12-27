import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ClaimList, claimItem } from "./claim-list.js";
import { TASK, fakeCoder, git, inboxFor, setup, sh } from "./inbox-test-kit.js";
import { pushInboxHead } from "./task-inbox.js";
import { rmRetry } from "./test-util.js";

const ID = "c-20261227-01";
const AUTHOR = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

async function project(t: TestContext) {
  const { root, repo } = await setup({ [ID]: TASK(ID, "opencode", "size: S\n") });
  t.after(() => rmRetry(root));
  const other = join(root, "other");
  await sh(root, "clone", "--quiet", join(root, "origin.git"), other);
  return { root, repo, other };
}

const list = (repo: string, holder: string, now = Date.now) =>
  new ClaimList({ git, repo: () => repo, branch: () => "kesher-inbox", push: (wt, br) => pushInboxHead(git, wt, br), author: AUTHOR, holder, now });

test("the item is the board id that starts the title, else the task id", () => {
  assert.equal(claimItem(ID, "A2: shared list"), "a2");
  assert.equal(claimItem(ID, "Add a clear button"), ID);
});

test("two machines claiming one item at once: one gets it; it is free after release or the lease", async (t) => {
  const { repo, other } = await project(t);
  const pc = list(repo, "pc-1");
  const cloud = list(other, "cloud-1");
  const both = await Promise.all([pc.claim("A2"), cloud.claim("A2")]);
  assert.deepEqual(both.map((r) => r.ok).sort(), [false, true]);
  const [winner, loser] = both[0]!.ok ? [pc, cloud] : [cloud, pc];
  await winner.finish("A2", "released");
  assert.deepEqual(await loser.claim("A2"), { ok: true });
  const later = list(winner === pc ? repo : other, winner.holder, () => Date.now() + 7 * 3_600_000);
  assert.deepEqual(await later.claim("A2"), { ok: true });
});

test("two runners on two machines: one task runs once, and its claim ends as done", async (t) => {
  const { root, repo, other } = await project(t);
  // Turns the list on.
  await list(other, "cloud-1").claim("z1");
  const { coder, runs } = fakeCoder();
  const first = inboxFor(repo, root, coder).inbox;
  const second = inboxFor(other, join(root, "second"), coder).inbox;
  await first.sync();
  await second.sync();
  await Promise.all([first.pumpOpencode(), second.pumpOpencode()]);
  await Promise.all([first.idle(), second.idle()]);
  assert.equal(runs.length, 1);
  await first.sync();
  await second.sync();
  const seen = list(repo, "pc-x");
  await seen.fetch();
  assert.equal((await seen.entries()).find((e) => e.item === ID)?.state, "done");
});

test("an item a cloud session holds is not started and says who has it", async (t) => {
  const { root, repo, other } = await project(t);
  await list(other, "cloud-1").claim(ID);
  const { coder, runs } = fakeCoder();
  const inbox = inboxFor(repo, root, coder).inbox;
  await inbox.sync();
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs.length, 0);
  assert.match((await inbox.task(ID)).note ?? "", /taken by cloud-1/);
});
