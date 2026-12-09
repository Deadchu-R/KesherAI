import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_WATCHES, SAVED_COPY, SAVED_KEY, connectSaved, forgetWatch, loadWatches, rememberWatch, seenText, type AttemptResult, type KeyValue } from "./wear-saved";

const memory = (): KeyValue & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
};
const DAY = 86_400_000;

test("a watch is remembered, found again by address or name, and forgotten", () => {
  const s = memory();
  rememberWatch(s, { name: "Pixel Watch", address: "192.168.1.50:41235", now: 1000 });
  assert.deepEqual(loadWatches(s).map((w) => [w.id, w.name, w.address, w.lastSeen]), [["w1", "Pixel Watch", "192.168.1.50:41235", 1000]]);
  // Same address: one entry, newer time. Same name at a new address: still one entry, new address.
  rememberWatch(s, { name: "Pixel Watch", address: "192.168.1.50:41235", now: 2000 });
  rememberWatch(s, { name: "Pixel Watch", address: " 192.168.1.77:40000. ", now: 3000 });
  const list = loadWatches(s);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.address, "192.168.1.77:40000");
  assert.equal(list[0]?.lastSeen, 3000);
  // A second watch (more than one is supported); the newest comes first.
  rememberWatch(s, { name: "Galaxy Watch", address: "192.168.1.60:5555", now: 4000 });
  assert.deepEqual(loadWatches(s).map((w) => w.name), ["Galaxy Watch", "Pixel Watch"]);
  assert.deepEqual(forgetWatch(s, "w1").map((w) => w.name), ["Galaxy Watch"]);
});

test("only private addresses are stored, malformed storage is ignored, the list is capped", () => {
  const s = memory();
  assert.deepEqual(rememberWatch(s, { name: "x", address: "8.8.8.8:5555", now: 1 }), []);
  assert.equal(s.map.has(SAVED_KEY), false);
  s.map.set(SAVED_KEY, "not json");
  assert.deepEqual(loadWatches(s), []);
  s.map.set(SAVED_KEY, JSON.stringify([{ id: "a", name: "ok", address: "10.0.0.2:5555", lastSeen: 1 }, { id: "a", name: "dup", address: "10.0.0.3:5555" }, { id: "b", name: "evil", address: "1.2.3.4:5555" }, null, 5]));
  assert.deepEqual(loadWatches(s).map((w) => w.name), ["ok"]);
  const t = memory();
  for (let i = 0; i < MAX_WATCHES + 2; i++) rememberWatch(t, { name: `W${i}`, address: `192.168.1.${10 + i}:5555`, now: i });
  const kept = loadWatches(t);
  assert.equal(kept.length, MAX_WATCHES);
  assert.equal(kept[0]?.name, `W${MAX_WATCHES + 1}`);
});

/** A scripted watch: answers each address from a table and records what was tried. */
function deps(answers: Record<string, AttemptResult>, found?: string) {
  const tried: string[] = [];
  const searched: Array<readonly string[]> = [];
  return {
    tried, searched,
    attempt: async (a: string) => { tried.push(a); return answers[a] ?? { ok: false, problem: "UNREACHABLE" }; },
    rediscover: async (t: readonly string[]) => { searched.push(t); return found; },
  };
}

test("the saved address works: nothing is searched", async () => {
  const d = deps({ "10.0.0.2:5555": { ok: true } });
  assert.deepEqual(await connectSaved("10.0.0.2:5555", d), { kind: "ok", address: "10.0.0.2:5555", changed: false });
  assert.deepEqual(d.searched, []);
});

test("the address moved: it is rediscovered and the new one is used", async () => {
  const d = deps({ "10.0.0.9:6000": { ok: true } }, "10.0.0.9:6000");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", d), { kind: "ok", address: "10.0.0.9:6000", changed: true });
  assert.deepEqual(d.tried, ["10.0.0.2:5555", "10.0.0.9:6000"]);
  assert.deepEqual(d.searched, [["10.0.0.2:5555"]]);
});

test("a dropped connection also searches; nothing found or the same address asks by hand", async () => {
  const dropped = deps({ "10.0.0.2:5555": { ok: false, problem: "DROPPED" } });
  assert.deepEqual(await connectSaved("10.0.0.2:5555", dropped), { kind: "manual" });
  const same = deps({}, "10.0.0.2:5555");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", same), { kind: "manual" });
  assert.deepEqual(same.tried, ["10.0.0.2:5555"]);
  const outside = deps({}, "8.8.8.8:5555");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", outside), { kind: "manual" });
  const dead = deps({}, "10.0.0.9:6000");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", dead), { kind: "manual" });
});

test("pairing is asked again only when the watch does not know the phone", async () => {
  assert.deepEqual(await connectSaved("10.0.0.2:5555", deps({ "10.0.0.2:5555": { ok: false, problem: "NOT_PAIRED" } })), { kind: "repair" });
  const second = deps({ "10.0.0.9:6000": { ok: false, problem: "NOT_PAIRED" } }, "10.0.0.9:6000");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", second), { kind: "repair" });
  // A declined "Allow" prompt or a full watch is shown as it is, with no search and no new pairing.
  const nope = deps({ "10.0.0.2:5555": { ok: false, problem: "NO_SPACE" } }, "10.0.0.9:6000");
  assert.deepEqual(await connectSaved("10.0.0.2:5555", nope), { kind: "failed", problem: "NO_SPACE" });
  assert.deepEqual(nope.searched, []);
  assert.deepEqual(await connectSaved("10.0.0.2:5555", deps({ "10.0.0.2:5555": { ok: false, problem: "AUTH_DENIED" } })), { kind: "failed", problem: "AUTH_DENIED" });
});

test("last seen reads in both languages; every card text has Hebrew and English", () => {
  const now = 10 * DAY;
  assert.equal(seenText(now - 1000, now, false), "Seen today");
  assert.equal(seenText(now - DAY, now, false), "Seen yesterday");
  assert.equal(seenText(now - 3 * DAY, now, true), "נראה לפני 3 ימים");
  assert.equal(seenText(0, now, false), "Not seen yet");
  for (const [k, w] of Object.entries(SAVED_COPY)) {
    assert.ok(w[0].trim() && w[1].trim(), k);
    assert.match(w[0], /[֐-׿]/, k);
  }
});
