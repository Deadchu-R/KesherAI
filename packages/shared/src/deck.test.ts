import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSlide, describeDeck } from "./deck.js";

test("cleanSlide keeps a valid id and layout and cleans the slide text", () => {
  assert.deepEqual(cleanSlide({
    id: "summary-1",
    layout: "two",
    title: "  Summary  ",
    bullets: [" First ", " ", 12, "Second\r\nline"],
    more: [" Next "],
    image: " https://example.test/slide.png ",
    notes: " Say this aloud ",
  }, "fallback"), {
    id: "summary-1",
    layout: "two",
    title: "Summary",
    bullets: ["First", "Second\nline"],
    more: ["Next"],
    image: "https://example.test/slide.png",
    notes: "Say this aloud",
  });
});

test("cleanSlide defaults missing fields and discards malformed values", () => {
  const empty = { id: "fallback", layout: "bullets", title: "", bullets: [] };
  assert.deepEqual(cleanSlide(undefined, "fallback"), empty);
  assert.deepEqual(cleanSlide({
    id: "invalid/id",
    layout: "unknown",
    title: 123,
    bullets: "a single string",
    more: [" ", null],
    image: "data:image/svg+xml;base64,AAAA",
    notes: "\r\n ",
  }, "fallback"), empty);
  assert.equal(cleanSlide({ image: "data:image/png;base64,AAAA" }, "fallback").image, "data:image/png;base64,AAAA");
});

test("cleanSlide caps text and both lists and accepts ids up to 40 characters", () => {
  const id = "a".repeat(40);
  const bullet = "b".repeat(400);
  const bullets = [`${bullet}!`, ...Array.from({ length: 12 }, (_, i) => `Point ${i + 2}`)];
  const slide = cleanSlide({
    id,
    title: "t".repeat(201),
    bullets,
    more: bullets,
    notes: "n".repeat(4001),
  }, "fallback");

  assert.equal(slide.id, id);
  assert.equal(cleanSlide({ id: `${id}a` }, "fallback").id, "fallback");
  assert.equal(slide.title, "t".repeat(200));
  const expected = [bullet, ...Array.from({ length: 11 }, (_, i) => `Point ${i + 2}`)];
  assert.deepEqual(slide.bullets, expected);
  assert.deepEqual(slide.more, expected);
  assert.equal(slide.notes, "n".repeat(4000));
});

test("describeDeck numbers slides and includes their bullets, secondary text and notes", () => {
  assert.equal(describeDeck({
    title: "Overview",
    theme: "ocean",
    slides: [
      { id: "start", layout: "title", title: "Introduction", bullets: [] },
      { id: "plan", layout: "two", title: "Plan", bullets: ["One", "Two"], more: ["Three", "Four"], notes: "Discuss timing" },
    ],
  }), [
    'Deck "Overview" (theme ocean), 2 slides:',
    "1. [start] title: Introduction",
    "2. [plan] two: Plan",
    "   - One",
    "   - Two",
    "   (more) Three | Four",
    "   notes: Discuss timing",
  ].join("\n"));
});

test("describeDeck handles an empty deck and caps notes at 200 characters", () => {
  assert.equal(describeDeck({ title: "", theme: "paper", slides: [] }), 'Deck "" (theme paper), 0 slides:');

  const notes = "n".repeat(200);
  assert.equal(describeDeck({
    title: 'A "quoted" title',
    theme: "night",
    slides: [{ id: "blank", layout: "quote", title: "", bullets: [], more: [], notes: `${notes}!` }],
  }), `Deck "A "quoted" title" (theme night), 1 slides:\n1. [blank] quote: \n   notes: ${notes}`);
});
