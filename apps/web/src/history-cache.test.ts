import assert from "node:assert/strict";
import test from "node:test";
import { memoryHistoryCache, overCap, planChanges, searchCached, syncHistory, type HistoryChange, type HistoryChangesPage } from "./history-cache";

const at = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00.000Z`;
const write = (seq: number, id: string, text = id, day = 1): HistoryChange => ({ seq, kind: "chat", id, item: { kind: "chat", id, title: id.toUpperCase(), updatedAt: at(day), text } });
const gone = (seq: number, id: string): HistoryChange => ({ seq, kind: "chat", id, deleted: true });

/** A fake PC: its whole change log, served in pages of `size` after a cursor; every request is recorded. */
function fakePc(log: HistoryChange[], size = 2) {
  const asked: number[] = [];
  const fetchPage = async (since: number): Promise<HistoryChangesPage> => {
    asked.push(since);
    const after = log.filter((c) => c.seq > since);
    const changes = after.slice(0, size);
    return { changes, next: changes.at(-1)?.seq ?? since, more: after.length > size, last: log.at(-1)?.seq ?? 0 };
  };
  return { asked, fetchPage };
}

test("planChanges turns writes into rows and tombstones into removals; the later change of an item wins", () => {
  const plan = planChanges([write(1, "a", "one"), write(2, "b"), gone(3, "b"), write(4, "a", "two")]);
  assert.deepEqual(plan.del, ["chat/b"]);
  assert.equal(plan.put.length, 1);
  assert.equal(plan.put[0]!.key, "chat/a");
  assert.equal(plan.put[0]!.text, "two");
  assert.equal(plan.put[0]!.seq, 4);
  assert.equal(plan.put[0]!.size, "A".length + "two".length);
});

test("overCap drops the oldest beyond the row count or the size", () => {
  const heads = [
    { key: "old", updatedAt: at(1), size: 10 },
    { key: "new", updatedAt: at(3), size: 10 },
    { key: "mid", updatedAt: at(2), size: 10 },
  ];
  assert.deepEqual(overCap(heads, 2, 1000), ["old"]);
  assert.deepEqual(overCap(heads, 10, 25), ["old"]);
  assert.deepEqual(overCap(heads, 10, 1000), []);
});

test("syncHistory pulls every page the first time, then only the changes after its cursor", async () => {
  const store = memoryHistoryCache();
  const log = [write(1, "a"), write(2, "b"), write(3, "c")];
  const pc = fakePc(log);
  const first = await syncHistory(store, pc.fetchPage, () => 1000);
  assert.deepEqual(pc.asked, [0, 2]);
  assert.deepEqual([...store.rows.keys()].sort(), ["chat/a", "chat/b", "chat/c"]);
  assert.equal(first.cursor, 3);
  assert.deepEqual(await store.getMeta(), { cursor: 3, syncedAt: 1000 });

  // Nothing new: one small request, nothing written.
  const quiet = await syncHistory(store, pc.fetchPage, () => 2000);
  assert.equal(quiet.put + quiet.removed, 0);
  assert.deepEqual(pc.asked.slice(2), [3]);

  // A rewrite and a deletion travel as deltas only.
  log.push(write(4, "a", "changed"), gone(5, "b"));
  const delta = await syncHistory(store, pc.fetchPage, () => 3000);
  assert.deepEqual(pc.asked.slice(3), [3]);
  assert.equal(delta.put, 1);
  assert.equal(delta.removed, 1);
  assert.equal(store.rows.get("chat/a")?.text, "changed");
  assert.equal(store.rows.has("chat/b"), false);
  assert.equal((await store.getMeta())?.cursor, 5);
});

test("a sync cut halfway goes on from the last page it saved", async () => {
  const store = memoryHistoryCache();
  const pc = fakePc([write(1, "a"), write(2, "b"), write(3, "c"), write(4, "d")]);
  let calls = 0;
  const flaky = (since: number) => (++calls === 2 ? Promise.reject(new Error("offline")) : pc.fetchPage(since));
  await assert.rejects(syncHistory(store, flaky));
  assert.equal((await store.getMeta())?.cursor, 2);
  assert.equal((await store.getMeta())?.syncedAt, undefined);
  await syncHistory(store, pc.fetchPage);
  assert.deepEqual(pc.asked, [0, 2]);
  assert.equal(store.rows.size, 4);
});

test("a cursor past the PC's newest change (another or a recreated history) starts the copy again", async () => {
  const store = memoryHistoryCache();
  await store.write(planChanges([write(40, "stale")]).put, []);
  await store.setMeta({ cursor: 40 });
  const pc = fakePc([write(1, "a")]);
  await syncHistory(store, pc.fetchPage);
  assert.deepEqual(pc.asked, [40, 0]);
  assert.deepEqual([...store.rows.keys()], ["chat/a"]);
});

test("syncHistory keeps the cap: the oldest rows go", async () => {
  const store = memoryHistoryCache();
  // The three oldest by date (day 1) arrive last, after 5,000 newer ones.
  const many = Array.from({ length: 5003 }, (_, i) => write(i + 1, `c${i}`, "x", i >= 5000 ? 1 : 2));
  await syncHistory(store, fakePc(many, 500).fetchPage);
  assert.equal(store.rows.size, 5000);
  assert.equal([...store.rows.values()].some((r) => r.updatedAt === at(1)), false);
});

test("searchCached finds every word in the title or the text, newest first, with the words around the match", async () => {
  const store = memoryHistoryCache();
  await syncHistory(store, fakePc([write(1, "old", "Booking a flight to Rome", 1), write(2, "new", "rome  hotel", 3), write(3, "other", "nothing", 2)]).fetchPage);
  const hits = await searchCached(store, "ROME");
  assert.deepEqual(hits.map((h) => h.id), ["new", "old"]);
  assert.equal(hits[0]!.snippet, "rome hotel");
  assert.deepEqual((await searchCached(store, "rome flight")).map((h) => h.id), ["old"]);
  assert.deepEqual((await searchCached(store, "other")).map((h) => h.id), ["other"]);
  assert.deepEqual(await searchCached(store, "   "), []);
  assert.equal((await searchCached(store, "rome", 1)).length, 1);
});
