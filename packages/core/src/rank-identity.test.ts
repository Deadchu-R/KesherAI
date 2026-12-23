import { test } from "node:test";
import assert from "node:assert/strict";
import { rank, words } from "./knowledge.js";

/** BM25 as it was before the kept lengths: every passage split into words at each search. */
function reference(passages: Array<{ text: string }>, query: string, k: number) {
  const q = [...new Set(words(query))];
  if (!q.length || !passages.length) return [];
  const docs = passages.map((p) => words(p.text));
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) if (q.includes(w)) df.set(w, (df.get(w) ?? 0) + 1);
  return passages
    .map((p, i) => {
      const d = docs[i]!;
      let score = 0;
      for (const w of q) {
        const n = df.get(w);
        const tf = d.filter((x) => x === w).length;
        if (!n || !tf) continue;
        score += (Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * tf * 2.4) / (tf + 1.4 * (0.25 + (0.75 * d.length) / avg));
      }
      if (q.length > 1 && p.text.toLowerCase().includes(query.toLowerCase().trim())) score *= 1.5;
      return { i, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, c) => c.score - a.score)
    .slice(0, k);
}

test("rank with kept passage lengths gives the same order and scores as splitting every passage", () => {
  // Words inside longer words, Hebrew prefixes, joiners at the edges, a final sigma, letters outside the BMP, a too
  // long run, one-letter words and vowel points.
  const parts = ["game", "Games", "endgame", "game-loop", "-game", "'game'", "_game_", "game's", "the", "a", "משחק", "המשחק", "והמשחק", "שהמשחק", "בית", "הבית", "מִשְׂחָק", "ΟΔΟΣ", "οδος", "𝒳game", "game𝒳", "𠮷野", "x".repeat(41) + "game", "g".repeat(40), "42", "İstanbul", "level 3", ".", ", ", "\n", "-", "'"];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const passages = Array.from({ length: 600 }, () => {
    let text = "";
    for (let n = next(40); n > 0; n--) text += parts[next(parts.length)]! + (next(6) ? " " : "");
    return { text };
  });
  const kept = passages.map((p) => ({ ...p, wordCount: words(p.text).length }));
  const queries = [...parts, "game loop", "the game", "והמשחק בית", "משחק", "οδοσ οδος", "𠮷野 game", "level 3", "istanbul", "nothing-here", "  "];
  let found = 0;
  for (const query of queries) {
    const want = reference(passages, query, 50);
    for (const input of [passages, kept]) {
      const got = rank(input, query, 50).map((h) => ({ i: input.findIndex((p) => p.text === h.text), score: h.score }));
      assert.deepEqual(got, want.map((w) => ({ i: passages.findIndex((p) => p.text === passages[w.i]!.text), score: w.score })), JSON.stringify(query));
    }
    found += want.length;
  }
  assert.ok(found > 500, "the corpus is really searched");
});
