import { test } from "node:test";
import assert from "node:assert/strict";
import { conceptMap, factCards, graphLayout, nextSteps, splitSentences, termKind, termMiniCards, timeline } from "./study-aids";

const terms = [
  { term: "לב", en: "Heart", explain: "x" },
  { term: "עורק", explain: "y" },
  { term: "כליה", explain: "z" },
  { term: "נשכח", explain: "never mentioned" },
];
const text = "[00:05] הלב שואב דם אל העורק הראשי. העורק מוביל דם לכליה. The Heart pumps blood. הכליה מסננת.";

test("sentences lose transcript marks and tiny pieces", () => {
  const s = splitSentences(text);
  assert.equal(s.length, 4);
  assert.ok(!s[0]!.includes("[00:05]"));
});

test("concept map links terms that share a sentence and skips unmentioned terms", () => {
  const map = conceptMap(terms, text);
  assert.ok(!map.some((n) => n.term === "נשכח"));
  const heart = map.find((n) => n.term === "לב")!;
  assert.deepEqual(heart.links.map((l) => l.term), ["עורק"]);
  assert.equal(heart.mentions, 2);
});

test("timeline sorts by year and ignores numbers that are not years", () => {
  const t = timeline("In 1998 the drug was approved. In 1901 it was found. It has 12345 parts and 2.5 mg. הבדיקה בשנת 2015 נוספה.");
  assert.deepEqual(t.map((i) => i.year), [1901, 1998, 2015]);
});

test("fact cards find formulas and definitions", () => {
  const cards = factCards("Ohm: V = I * R holds here. Bradycardia is defined as a pulse under 60. הלחץ הוא כוח ליחידת שטח. A plain remark about nothing.");
  assert.equal(cards[0]!.kind, "formula");
  assert.equal(cards.filter((c) => c.kind === "definition").length, 2);
  assert.equal(cards.length, 3);
});

test("next steps point at the first open step", () => {
  assert.equal(nextSteps({}).next, "summarize");
  const r = nextSteps({ summary: "s", terms, notes: "n", audio: "a", cardCount: 0 });
  assert.equal(r.next, "cards");
  assert.equal(r.steps.find((x) => x.id === "summarize")!.done, true);
});

test("graph layout puts every term inside the square and lists each link once", () => {
  const map = conceptMap(terms, text);
  const g = graphLayout(map, 600);
  assert.equal(g.nodes.length, map.length);
  for (const n of g.nodes) assert.ok(n.x >= 0 && n.x <= 600 && n.y >= 0 && n.y <= 600);
  assert.equal(g.nodes[0]!.y < 300, true, "the first term sits at the top");
  const keys = g.edges.map((e) => `${e.a}-${e.b}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(g.edges.every((e) => e.a < e.b && e.weight >= 1));
  assert.deepEqual(graphLayout([], 600), { nodes: [], edges: [] });
});

test("mini cards give an example sentence, and none for a term the text never uses", () => {
  const cards = termMiniCards(terms, text);
  assert.equal(cards.length, 4);
  assert.ok(cards[0]!.example!.includes("לב"));
  assert.equal(cards[0]!.mentions, 2);
  const lost = cards.find((c) => c.term === "נשכח")!;
  assert.equal(lost.example, undefined);
  assert.equal(lost.mentions, 0);
});

test("term kind: equation, year, process words, else definition", () => {
  assert.equal(termKind("F = m * a", ""), "formula");
  assert.equal(termKind("נמצא בשנת 1998", ""), "date");
  assert.equal(termKind("A cycle with three stages", ""), "process");
  assert.equal(termKind("איבר שואב דם", ""), "definition");
  assert.equal(termKind("x", "The rate = k * c in 1901"), "formula");
});
