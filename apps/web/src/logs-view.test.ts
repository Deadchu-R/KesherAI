import { test } from "node:test";
import assert from "node:assert/strict";
import { traceText, ago,defaultLogSource, ignoredSurging, topPatterns, fileRefs, linkedSource, logQuery, mergedQuery, matchesIncludeExclude, patternFromLine, sizeText, surgeText, surgingFirst, trendPath } from "./logs-view";

test("surgingFirst: ignored-but-surging patterns on top by rate, the rest in their order", () => {
  const list = [{ id: "a" }, { id: "b", surging: true, surgeRatio: 3.2 }, { id: "c" }, { id: "d", surging: true, surgeRatio: 7 }];
  assert.deepEqual(surgingFirst(list).map((p) => p.id), ["d", "b", "a", "c"]);
  assert.deepEqual(surgingFirst([]), []);
});

test("surgeText: tabular one-decimal ratio in both languages, nothing without a ratio", () => {
  assert.equal(surgeText(3.4, false), "x3.4 vs before");
  assert.equal(surgeText(12, true), "פי 12.0 מקודם");
  assert.equal(surgeText(undefined, false), "");
});

test("logQuery: only what is set; all four levels is no filter; the range becomes since", () => {
  assert.equal(logQuery("kesher-main", {}), "source=kesher-main");
  assert.equal(logQuery("s", { q: " a b ", regex: true, levels: ["error"], cat: "LogTemp", range: "1h" }, 10_000_000, { context: 2 }), "source=s&q=a+b&regex=1&levels=error&cats=LogTemp&since=6400000&context=2");
  assert.equal(logQuery("s", { levels: ["error", "warning", "info", "debug"], regex: true }), "source=s");
});

test("trendPath draws one bar per non-empty bucket, scaled to the largest", () => {
  assert.equal(trendPath([]), "");
  assert.equal(trendPath([0, 0]), "");
  const d = trendPath([1, 0, 2], 30, 10);
  assert.equal(d.match(/M/g)!.length, 2);
  assert.match(d, /^M0\.5 10v-5h9v5zM20\.5 10v-10h9v10z$/);
});

test("ago, sizeText and links to a source", () => {
  assert.equal(ago(undefined, false), "—");
  assert.equal(ago(0, false, 30_000), "just now");
  assert.equal(ago(0, true, 5 * 60_000), "לפני 5 דק'");
  assert.equal(ago(0, false, 3 * 3_600_000), "3 h ago");
  assert.equal(sizeText(2048), "2 KB");
  assert.equal(sizeText(5.5 * 1024 ** 2), "5.5 MB");
  const list = [{ id: "kesher-main", name: "KesherAI log", group: "kesher" }, { id: "unreal-ab", name: "Unreal · Shooter", group: "unreal" }];
  assert.equal(linkedSource("#/logs?source=kesher-main", list), "kesher-main");
  assert.equal(linkedSource("#/logs?unreal=Shooter", list), "unreal-ab");
  assert.equal(linkedSource("#/logs?source=gone", list), undefined);
      assert.equal(linkedSource("#/logs", list), undefined);
    });

    test("traceText: opid first, one line per merged line", () => {
      assert.equal(traceText("op1", [{ source: "kesher", entry: { n: 1, level: "error", msg: "boom" } }]), "opid op1\nkesher ERROR boom");
    });

    test("patternFromLine replaces numbers, ids, times and IPs with *", () => {
      assert.equal(patternFromLine("User 12345 logged in from 10.0.0.1"), "User * logged in from *");
      assert.equal(patternFromLine("Request a1b2c3d4-e5f6-7890-abcd-ef1234567890 took 42ms"), "Request * took *ms");
      assert.equal(patternFromLine("Saved at 2026-11-29T10:15:30Z ok"), "Saved at * ok");
      assert.equal(patternFromLine("hex abc123def value"), "hex * value");
    });

    test("matchesIncludeExclude applies include (any) then exclude (any)", () => {
      assert.equal(matchesIncludeExclude("hello world"), true);
      assert.equal(matchesIncludeExclude("hello world", ["hello"]), true);
      assert.equal(matchesIncludeExclude("hello world", ["goodbye"]), false);
      assert.equal(matchesIncludeExclude("hello world", [], ["world"]), false);
      assert.equal(matchesIncludeExclude("hello world", ["hello"], ["world"]), false);
      assert.equal(matchesIncludeExclude("user * logged in", ["user * logged in"]), true);
      assert.equal(matchesIncludeExclude("USER 123 LOGGED IN", ["user * logged in"]), true);
    });

test("fileRefs: compiler and stack-trace references become parts; the text stays whole", () => {
  const cs = fileRefs("Assets/Scripts/Player.cs(12,5): error CS1002: ; expected");
  assert.deepEqual(cs[0], { text: "Assets/Scripts/Player.cs(12,5)", file: "Assets/Scripts/Player.cs", line: 12 });
  assert.equal(cs.map((p) => p.text).join(""), "Assets/Scripts/Player.cs(12,5): error CS1002: ; expected");
  const win = fileRefs("at D:\\proj\\Source\\Weapon.cpp:88:3 in Fire");
  assert.deepEqual(win[1], { text: "D:\\proj\\Source\\Weapon.cpp:88:3", file: "D:\\proj\\Source\\Weapon.cpp", line: 88 });
  assert.equal(fileRefs("UnityEngine.Debug:Log (object) (at Assets/A.cs:7)").filter((p) => "file" in p).length, 1);
  // No line, no link; a plain message is one part.
  assert.deepEqual(fileRefs("see Player.cs for details"), [{ text: "see Player.cs for details" }]);
  assert.deepEqual(fileRefs(""), [{ text: "" }]);
});

test("mergedQuery: the sources joined, the same filters as one log, at most five", () => {
  const q = new URLSearchParams(mergedQuery(["a", "b", "c", "d", "e", "f"], { q: "boom", levels: ["error"], range: "all" }, 0, { limit: 300 }));
  assert.equal(q.get("sources"), "a,b,c,d,e");
  assert.equal(q.get("source"), null);
  assert.equal(q.get("q"), "boom");
  assert.equal(q.get("levels"), "error");
  assert.equal(q.get("limit"), "300");
});

test("ignoredSurging keeps only ignored patterns that surge, fastest first", () => {
  const list = [{ id: "a", label: "ignore" as const }, { id: "b", label: "ignore" as const, surging: true, surgeRatio: 3 }, { id: "c", surging: true, surgeRatio: 9 }, { id: "d", label: "ignore" as const, surging: true, surgeRatio: 5 }];
  assert.deepEqual(ignoredSurging(list).map((p) => p.id), ["d", "b"]);
});

test("topPatterns skips ignored ones, orders by count and caps the list", () => {
  const list = [{ id: "a", count: 2 }, { id: "b", count: 9, label: "ignore" as const }, { id: "c", count: 7 }, { id: "d", count: 4 }];
  assert.deepEqual(topPatterns(list, 2).map((p) => p.id), ["c", "d"]);
  assert.deepEqual(topPatterns(list, 0), []);
});

test("defaultLogSource prefers KesherAI's own log, then the first, then nothing", () => {
  assert.equal(defaultLogSource([{ id: "u", group: "unreal" }, { id: "k", group: "kesher" }]), "k");
  assert.equal(defaultLogSource([{ id: "u", group: "unreal" }]), "u");
  assert.equal(defaultLogSource([]), "");
});
