import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiBatches } from "./gemini-batch.js";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");

/** The design queue's input as the identity cases carry it (tasks, proposals, boards). */
function sourceOf(c: { tasks?: unknown[]; proposals?: unknown[]; boards?: unknown[] }) {
  return { tasks: c.tasks ?? [], proposals: c.proposals ?? [], boards: c.boards };
}

/** The entries `GeminiBatches.entries` collects, as the Rust port sees them. */
async function entriesOf(c: {
  tasks?: unknown[];
  proposals?: unknown[];
  boards?: unknown[];
  research?: { items: unknown[]; context: string; rule: string } | null;
  codes?: unknown[];
}) {
  const batches = new GeminiBatches({
    source: async () => sourceOf(c) as never,
    research: c.research ? async () => c.research as never : undefined,
    code: async () => ({ codes: (c.codes ?? []) as never }),
    leaks: () => false,
    load: async () => ({ marks: {} }) as never,
    save: async () => {},
    now: () => NOW,
  } as never);
  const { entries } = await (batches as unknown as { entries(): Promise<{ entries: unknown[] }> }).entries();
  return entries.map((e) => {
    const item = (e as { item: { kind: string; id: string; title: string; prompt: string } }).item;
    const out: Record<string, unknown> = {
      kind: item.kind,
      id: item.id,
      title: item.title,
      prompt: item.prompt,
      category: (e as { category: string }).category,
    };
    const sentAt = (e as { sentAt?: string }).sentAt;
    if (sentAt !== undefined) out.sentAt = sentAt;
    return out;
  });
}

test("gemini batch entries: Rust identity fixture", async () => {
  const task = (over: Record<string, unknown> = {}) => ({
    id: "t1", title: "Design the screen \"Home\"", goal: "make it nice", kind: "design", status: "waiting", ...over,
  });
  const proposal = (over: Record<string, unknown> = {}) => ({
    id: "p1", title: "Home", screen: "Home", kind: "new", state: "changes", note: "fix the header", ...over,
  });
  const researchItem = (over: Record<string, unknown> = {}) => ({
    id: 1, title: "Research topic", category: "study", deep: false, prompt: "research prompt", ...over,
  });
  const cases: unknown[] = [];
  const add = async (name: string, c: Parameters<typeof entriesOf>[0]) => {
    cases.push({ name, ...c, result: await entriesOf(c) });
  };

  // Empty: no sources at all.
  await add("empty", {});
  // Wrong type: a research item with a string id and a non-boolean deep flag.
  await add("wrong-type", { research: { items: [researchItem({ id: "7", deep: "yes" })], context: "ctx", rule: "rule" } });
  // Hebrew: a Hebrew design task, a Hebrew research item and a Hebrew code item.
  await add("hebrew", {
    tasks: [task({ id: "h1", title: "עיצוב: מסך הבית", goal: "עשה מסך יפה", kind: "design", status: "waiting" })],
    research: { items: [researchItem({ id: 3, title: "מחקר על עיצוב", category: "study", prompt: "חפש דוגמאות" })], context: "הקשר", rule: "כלל" },
    codes: [{ id: "c1", title: "קוד", prompt: "תיקן את הבאג" }],
  });
  // Zero: a research item sent at the epoch, and a code item with an empty prompt.
  await add("zero", {
    research: { items: [researchItem({ id: 0, sentAt: 0 })], context: "ctx", rule: "rule" },
    codes: [{ id: "c0", title: "empty", prompt: "" }],
  });
  // Very large: many research items, a deep one, and more codes than the list holds.
  const many = Array.from({ length: 70 }, (_, i) => researchItem({ id: i + 1, title: `Topic ${i + 1}`, prompt: `prompt ${i + 1}` }));
  await add("large", {
    research: { items: [...many, researchItem({ id: 999, deep: true, title: "Deep topic", prompt: "deep prompt" })], context: "ctx", rule: "rule" },
    codes: Array.from({ length: 70 }, (_, i) => ({ id: `code-${i}`, title: `Code ${i}`, prompt: `code prompt ${i}` })),
  });
  // Designs: a sent-back proposal (rev-) and a waiting design task, with a board.
  await add("designs", {
    tasks: [task({ id: "d1", title: "Design the screen \"Settings\"", goal: "settings screen", kind: "design", status: "waiting" })],
    proposals: [proposal({ id: "p9", title: "Settings", screen: "Settings", state: "changes", note: "make it clearer" })],
    boards: [{ title: "Settings", images: [{ viewport: "desktop", url: "https://deadchu-r.github.io/KesherAI/design/settings.png" }] }],
  });
  // Research: normal and deep, one sent, one not.
  await add("research", {
    research: {
      items: [
        researchItem({ id: 5, title: "Normal", prompt: "normal prompt" }),
        researchItem({ id: 6, deep: true, title: "Deep", prompt: "deep prompt", sentAt: NOW - 3600_000 }),
        researchItem({ id: 7, title: "Sent", prompt: "sent prompt", sentAt: NOW }),
      ],
      context: "ctx", rule: "rule",
    },
  });
  // Code: an -r2 id whose base task has a category, and one without.
  await add("code", {
    tasks: [task({ id: "base1", title: "Fix the bug", kind: "code", status: "waiting", category: "engines" })],
    codes: [
      { id: "base1-r2", title: "Fix the bug again", prompt: "fix it" },
      { id: "other", title: "Other", prompt: "other prompt" },
    ],
  });
  // A design task whose category comes from its title number.
  await add("category", {
    tasks: [task({ id: "n1", title: "16 – Redesign the home", kind: "design", status: "waiting" })],
  });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_entries", cases);
  assert.equal(JSON.stringify(readGolden("gemini_batch_entries")), JSON.stringify(cases));
});
