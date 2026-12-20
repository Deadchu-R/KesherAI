import { test } from "node:test";
import assert from "node:assert/strict";
import { classDocsMarkdown, planStorePage, scanClasses } from "./store-page-packager.js";

test("planStorePage spreads screenshots and caps the teaser at 30 s", () => {
  const p = planStorePage(120, "Maze");
  assert.equal(p.screenshotTimes.length, 6);
  assert.ok(p.screenshotTimes[0] > 0 && p.screenshotTimes[5] < 120);
  assert.deepEqual(p.teaser, { start: 48, length: 30 });
  assert.match(p.copyPrompts.he, /Maze/);
  assert.match(p.copyPrompts.en, /Maze/);
});

test("planStorePage handles a short or bad duration", () => {
  assert.deepEqual(planStorePage(10, "x").teaser, { start: 0, length: 10 });
  assert.equal(planStorePage(NaN, "").teaser.length, 0);
});

test("scanClasses finds C# and C++ classes with methods", () => {
  const cs = "public class Player : Actor\n{\n  public void Jump() { if (x) { y(); } }\n  private int Score() => 1;\n}";
  const [c] = scanClasses(cs);
  assert.equal(c.name, "Player");
  assert.equal(c.base, "Actor");
  assert.deepEqual(c.methods, ["Jump", "Score"]);
  const cpp = "class MYGAME_API AEnemy : public AActor {\n  void Tick(float dt);\n};";
  assert.equal(scanClasses(cpp)[0].name, "AEnemy");
  assert.equal(scanClasses(cpp)[0].base, "AActor");
});

test("classDocsMarkdown writes Mermaid and localized headings", () => {
  const classes = [{ name: "Player", base: "Actor", methods: ["Jump"] }];
  const en = classDocsMarkdown(classes, "en");
  assert.match(en, /classDiagram/);
  assert.match(en, /Actor <\|-- Player/);
  assert.match(classDocsMarkdown(classes, "he"), /מסמכי מחלקות/);
  assert.match(classDocsMarkdown([], "he"), /לא נמצאו/);
});
