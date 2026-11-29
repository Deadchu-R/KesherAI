import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_INSTANCE, InstanceStore, MAX_AGENT_TABS, TabBook, USER_TAB_MESSAGE, instancePartition, isGoogleSignIn, mayAttachDebugger } from "./pane-tabs.js";

test("tabs: the user's tabs come to the front, the model's open in the background", () => {
  const b = new TabBook();
  const u1 = b.add("user", DEFAULT_INSTANCE).tab;
  assert.equal(b.active, u1.id);
  const a1 = b.add("agent", DEFAULT_INSTANCE).tab;
  assert.equal(b.active, u1.id, "a model's tab never takes the front");
  assert.equal(b.agentCurrent, a1.id);
  const u2 = b.add("user", "0a1b2c3d").tab;
  assert.equal(b.active, u2.id);
  b.select(u1.id);
  assert.equal(b.active, u1.id);
  b.remove(u1.id);
  assert.equal(b.active, u2.id, "the front goes to the user's neighbouring tab, not the model's");
  assert.throws(() => b.select(99));
});

test("tabs: the model's commands never reach the user's tab (the tab driven from the phone)", () => {
  const b = new TabBook();
  assert.equal(b.agentTarget(), undefined, "no tab of its own yet: the caller opens one in the background");
  const user = b.add("user", DEFAULT_INSTANCE).tab;
  assert.throws(() => b.agentTarget(user.id), (e: Error) => e.message === USER_TAB_MESSAGE);
  assert.equal(b.agentTarget(), undefined, "the user's tab in front is not the model's default");
  const mine = b.add("agent", DEFAULT_INSTANCE).tab;
  assert.equal(b.agentTarget(), mine.id);
  assert.equal(b.agentTarget(mine.id), mine.id);
  // The user looks at the model's tab: it stays the model's; the user's own tab stays the phone's.
  b.select(mine.id);
  assert.equal(b.userTab(), user.id);
  b.remove(mine.id);
  assert.equal(b.agentTarget(), undefined);
});

test("tabs: the model keeps its last tabs only; the user's tab of an instance", () => {
  const b = new TabBook();
  const first = b.add("agent", DEFAULT_INSTANCE).tab;
  for (let i = 1; i < MAX_AGENT_TABS; i++) assert.deepEqual(b.add("agent", DEFAULT_INSTANCE).evicted, []);
  assert.deepEqual(b.add("agent", DEFAULT_INSTANCE).evicted, [first.id]);
  const work = b.add("user", "0a1b2c3d").tab;
  b.add("user", DEFAULT_INSTANCE);
  assert.equal(b.userTab("0a1b2c3d"), work.id);
  assert.equal(b.userTab("ffffffff"), undefined);
  b.add("user", DEFAULT_INSTANCE, true);
  assert.notEqual(b.userTab(), b.active, "a private tab is not the phone's tab");
  assert.deepEqual(b.inInstance("0a1b2c3d"), [work.id]);
});

test("instances: no file keeps the existing profile as the default instance", () => {
  const s = InstanceStore.load(undefined);
  assert.deepEqual(s.list().map((x) => x.id), [DEFAULT_INSTANCE]);
  assert.equal(instancePartition(DEFAULT_INSTANCE), "persist:kesher-browser", "the sign-ins made before instances stay");
  assert.equal(s.usedBy("model"), DEFAULT_INSTANCE);
  assert.equal(s.usedBy("reader"), DEFAULT_INSTANCE);
  assert.equal(s.googleCompat, true);
  // A broken file falls back the same way.
  assert.deepEqual(InstanceStore.load({ list: "x", model: 3 }).list().map((x) => x.id), [DEFAULT_INSTANCE]);
});

test("instances: add, rename, delete (wipe) and the model's and reader's instance", () => {
  const s = InstanceStore.load(undefined);
  let n = 0;
  const work = s.add("  Work ", undefined, () => ["bad", "0a1b2c3d"][n++]!);
  assert.equal(work.id, "0a1b2c3d", "a bad id is never used");
  assert.equal(work.name, "Work");
  assert.notEqual(work.color, s.list()[0]!.color, "the next unused colour");
  assert.equal(instancePartition(work.id), "persist:kesher-browser-0a1b2c3d");
  assert.throws(() => s.add(" ", undefined, () => "11111111"));
  s.rename(work.id, { name: "עבודה", color: "#e5484d" });
  assert.deepEqual(s.list()[1], { id: work.id, name: "עבודה", color: "#e5484d" });
  s.rename(work.id, { color: "javascript:alert(1)" });
  assert.equal(s.list()[1]!.color, "#e5484d", "only the offered colours");
  s.use("model", work.id);
  s.use("reader", work.id);
  assert.throws(() => s.use("model", "ffffffff"));
  // Saved and read back.
  const again = InstanceStore.load(JSON.parse(JSON.stringify(s.toJSON())));
  assert.equal(again.usedBy("reader"), work.id);
  assert.equal(again.remove(work.id), "persist:kesher-browser-0a1b2c3d", "its partition, for the caller to wipe");
  assert.equal(again.usedBy("model"), DEFAULT_INSTANCE);
  assert.equal(again.usedBy("reader"), DEFAULT_INSTANCE);
  assert.throws(() => again.remove(DEFAULT_INSTANCE));
});

test("debugger: never on the user's tabs, never on Google's sign-in pages", () => {
  assert.equal(mayAttachDebugger("user", "https://example.com/"), false);
  assert.equal(mayAttachDebugger("agent", "https://example.com/"), true);
  assert.equal(mayAttachDebugger("agent", "https://accounts.google.com/v3/signin/identifier"), false);
  assert.equal(isGoogleSignIn("https://accounts.google.com.evil.example/"), false);
  assert.equal(isGoogleSignIn("http://accounts.google.com/"), false);
});
