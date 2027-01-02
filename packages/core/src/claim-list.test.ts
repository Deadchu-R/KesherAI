import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ClaimList, claimItem, partIdOf, sameWork } from "./claim-list.js";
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
  await winner.finish("A2", "open");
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
  assert.equal((await seen.entries()).find((e) => e.item === ID)?.state, "built");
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
  assert.match((await inbox.task(ID)).note ?? "", /Part c-20261227-01 is being built .* by cloud-1/);
});

test("one part id for the real title forms; other titles name no part", () => {
  for (const title of ["13-F4-quads: quad remesh", "13-f4-quads", "13 F4: auto-key", "13 – F4: x", "13 – עורכים: F4 – x", "[Inbox c-1] 13 F4: x", "Inbox r-20270101-01: 13 F4: 3D cursor (library)", "cat 13 - F4"]) {
    const want = title.startsWith("13-F4-") ? "13-F4-quads" : "13-F4";
    assert.equal(partIdOf(title), title === "13-f4-quads" ? undefined : want, title);
  }
  assert.equal(partIdOf("0a-U3.1: x"), "0a-U3.1");
  for (const title of ["13 – עורכים: ניסוי RainGen", "8 S3 upload", "F4: x", "13 F4 without an end mark", "Add a button"]) assert.equal(partIdOf(title), undefined, title);
  assert.ok(sameWork("13-F4", "13-F4-quads") && sameWork("13-f4-quads", "13-F4"));
  assert.ok(!sameWork("13-F4-quads", "13-F4-cursor") && !sameWork("13-F4", "13-F40") && !sameWork("c-20261227-1", "c-20261227-1-x"));
});

test("a built part stays taken after the lease, with its branch, until it is released", async (t) => {
  const { repo, other } = await project(t);
  const cloud = list(other, "cloud-1");
  await cloud.claim("13-F4-quads", { branch: "wip/quads" });
  await cloud.finish("13-F4-quads", "built");
  const month = list(repo, "pc-1", () => Date.now() + 30 * 86_400_000);
  for (const item of ["13-F4-quads", "13-F4"]) assert.deepEqual(await month.claim(item), { ok: false, by: "cloud-1", item: "13-F4-quads", state: "built", branch: "wip/quads" });
  assert.deepEqual(await month.claim("13-F4-cursor"), { ok: true });
  assert.deepEqual(await month.finish("13-F4-quads", "merged"), { ok: true });
  assert.equal((await cloud.claim("13-F4-quads")).ok, false, "merged is taken for its builder too");
});

test("KesherAI refuses to add or start a part that is held or built, in both languages, and creates claims/", async (t) => {
  const { root, repo, other } = await project(t);
  const { coder, runs } = fakeCoder();
  const inbox = inboxFor(repo, root, coder).inbox;
  await inbox.sync();
  const cloud = list(other, "cloud-1");
  // No claims/ yet: the part's own claim makes it.
  const first = await inbox.add({ title: "13 F4: auto-key", goal: "Add it.", executor: "opencode" });
  await inbox.pumpOpencode();
  await inbox.idle();
  await inbox.sync();
  await cloud.fetch();
  const record = (await cloud.entries()).find((e) => e.item === "13-F4");
  assert.equal(record?.state, "built");
  assert.equal(record?.task, first.id);
  assert.ok(record?.branch, "the branch is recorded");
  assert.deepEqual((await cloud.claim("13-F4-quads")).ok, false);
  await assert.rejects(inbox.add({ title: "13 – F4: quads", goal: "Again." }), /החלק 13-F4 כבר נבנה.*Part 13-F4 is already built \(not merged yet\) on branch ocgo\//);
  // Held by a cloud session: refused at add, and a task added before it does not start.
  const queued = await inbox.add({ title: "13 F5: x", goal: "Add it.", executor: "opencode", held: true });
  await cloud.claim("13-F5", { branch: "claude/f5" });
  await inbox.sync();
  await assert.rejects(inbox.add({ title: "13-F5: x", goal: "Again." }), /Part 13-F5 is being built on branch claude\/f5 by cloud-1/);
  const before = runs.length;
  await inbox.release(queued.id);
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs.length, before);
  assert.match((await inbox.task(queued.id)).note ?? "", /החלק 13-F5 נמצא בעבודה בענף claude\/f5/);
  // Research about a part builds nothing and is not refused.
  await inbox.add({ title: "13 F4: research", goal: "Research only, no code.", kind: "research" });
});
