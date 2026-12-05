import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FolderBook, HANDOFF_MAX_CHARS, HandoffManager } from "./handoff.js";

const tmp = () => mkdtemp(join(tmpdir(), "kesher-handoff-"));

test("the handoff keeps the newest exchanges inside the size budget, oldest first", async () => {
  const dir = await tmp();
  const h = new HandoffManager(join(dir, "h.json"));
  assert.equal(await h.render("/p"), "");
  for (let i = 0; i < 40; i++) await h.record("/p", `question ${i} ${"x".repeat(400)}`, `answer ${i}`);
  const text = await h.render("/p");
  assert.ok(text.length <= HANDOFF_MAX_CHARS);
  assert.ok(text.includes("question 39"));
  assert.ok(!text.includes("question 0 "));
  assert.ok(text.indexOf("question 38") < text.indexOf("question 39"));
  assert.ok((await readFile(join(dir, "h.json"), "utf8")).length < 12 * 600);
});

test("queued writes never lose a message; folders are limited to 8 and cleared on request", async () => {
  const dir = await tmp();
  let t = 0;
  const h = new HandoffManager(join(dir, "h.json"), () => ++t);
  await Promise.all([h.record("/a", "one", "1"), h.record("/a", "two", "2")]);
  const text = await h.render("/a");
  assert.ok(text.includes("one") && text.includes("two"));
  for (let i = 0; i < 10; i++) await h.record(`/f${i}`, "q", "a");
  assert.equal(await h.render("/a"), "");
  await h.clear("/f9");
  assert.equal(await h.render("/f9"), "");
});

test("a damaged file is just an empty handoff", async () => {
  const dir = await tmp();
  await writeFile(join(dir, "h.json"), "{broken");
  const h = new HandoffManager(join(dir, "h.json"));
  assert.equal(await h.render("/p"), "");
  await h.record("/p", "q", "a");
  assert.ok((await h.render("/p")).includes("q"));
});

test("folders: absolute, not a root or the home folder, never inside .claude, must exist, 8 at most", async () => {
  const dir = await tmp();
  const home = join(dir, "home");
  const b = new FolderBook(join(dir, "f.json"), async (p) => !p.includes("missing"), home);
  assert.equal((await b.add("rel/path")).ok, false);
  assert.equal((await b.add(home)).ok, false);
  assert.equal((await b.add(join(home, ".claude", "x"))).ok, false);
  assert.equal((await b.add(join(dir, "missing"))).ok, false);
  const ok = await b.add(join(home, "proj"));
  assert.equal(ok.ok, true);
  assert.deepEqual(await b.list(), [join(home, "proj")]);
  assert.equal(await b.allows(join(home, "proj")), true);
  assert.equal(await b.allows(join(home, "other")), false);
  await b.add(join(home, "proj"));
  assert.equal((await b.list()).length, 1);
  for (let i = 0; i < 9; i++) await b.add(join(home, `p${i}`));
  assert.equal((await b.list()).length, 8);
  await b.remove(join(home, "proj"));
  assert.equal(await b.allows(join(home, "proj")), false);
});
