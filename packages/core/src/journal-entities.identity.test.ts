/**
 * Golden cases for the Rust port of `addEntities`, `listEntities`, `editEntity`, `setAction` and `openActions` of
 * `journal.ts` (apps/kesherd/crates/kesher-core/src/journal_entities.rs). Each case carries the state it starts from.
 * The ids `addEntities` mints are random, so they are written as "new-1", "new-2", ... Made-up data only.
 * `KESHER_GOLDEN_WRITE=1` writes the fixture first; every run compares it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { Journal, type Entity } from "./journal.js";

const T = 1_767_000_000_000;
const DAY = "2027-01-01";
const DAY2 = "2026-12-31";
const DAY3 = "2026-12-30";

type Found = { name: unknown; kind?: unknown; note?: unknown };
type Patch = Parameters<Journal["editEntity"]>[1];

const entity = (id: string, name: string, over: Partial<Entity> = {}): Entity => ({ id, name, kind: "person", aliases: [], days: [DAY2], lastSeen: T, ...over });

async function journalWith(entities: Entity[], days: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "journal-entities-"));
  await writeFile(join(dir, "entities.json"), JSON.stringify(entities));
  for (const [day, insights] of Object.entries(days)) {
    await mkdir(join(dir, day), { recursive: true });
    await writeFile(join(dir, day, "insights.json"), JSON.stringify(insights));
  }
  const journal = new Journal(dir, () => undefined);
  await journal.load();
  return { dir, journal };
}

const saved = async (dir: string) => JSON.parse(await readFile(join(dir, "entities.json"), "utf8")) as Entity[];

test("journal entities identity cases", async () => {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

  const addCase = async (entities: Entity[], found: Found[]) => {
    const { dir, journal } = await journalWith(entities);
    let out: unknown;
    try {
      await (journal as unknown as { addEntities(day: string, found: Found[], t: number): Promise<void> }).addEntities(DAY, found, T);
      const known = new Set(entities.map((e) => e.id));
      let minted = 0;
      out = (await saved(dir)).map((e) => (known.has(e.id) ? e : { ...e, id: `new-${++minted}` }));
    } catch {
      out = { threw: true };
    }
    add("add", { entities, found, day: DAY, t: T }, out);
    await rm(dir, { recursive: true, force: true });
  };

  await addCase([], []);
  await addCase([], [
    { name: "Dana", kind: "person", note: "Met at the office." },
    { name: "  Dana  ", kind: "project" },
    { name: "dana", kind: "company" },
    { name: "Acme", kind: "company" },
    { name: "Acme", kind: "company", note: "A note for Acme." },
    { name: "דנה", kind: "person", note: "הערה בעברית" },
    { name: "דנה" },
    { name: "😀😀", kind: "concept", note: "emoji note" },
    { name: "BadKind", kind: "animal" },
    { name: "EmptyKind", kind: "" },
    { name: "NoNote", kind: "person", note: "" },
    { name: "LongName" + "x".repeat(100), kind: "person" },
    { name: "LongNote", kind: "person", note: "נ".repeat(700) },
    { name: "  ", kind: "person" },
  ]);
  await addCase([], [{ name: 5, kind: "person" }]);
  await addCase(
    [entity("id-1", "Dana", { aliases: ["D. Levi"], lastSeen: T - 1000 }), entity("id-2", "Acme", { kind: "company", summary: "Old", lastSeen: T - 2000 })],
    [{ name: "d. levi", note: "Alias hit." }, { name: "DANA" }, { name: "Acme", note: "Acme again." }, ...Array.from({ length: 35 }, (_, i) => ({ name: `New${i}` }))],
  );

  for (const entities of [
    [],
    [entity("id-1", "Old", { lastSeen: T - 3000 }), entity("id-2", "New"), entity("id-3", "Mid", { lastSeen: T - 1000 }), entity("id-4", "TieA", { lastSeen: T - 1000 }), entity("id-5", "TieB", { lastSeen: T - 1000 })],
  ]) {
    const { dir, journal } = await journalWith(entities);
    add("list", { entities }, await journal.listEntities());
    await rm(dir, { recursive: true, force: true });
  }

  const base = [
    entity("id-1", "Dana", { aliases: ["D. Levi"], lastSeen: T - 1000 }),
    entity("id-2", "Acme", { kind: "company", days: [DAY2, DAY3], lastSeen: T - 2000, parent: "id-3" }),
    entity("id-3", "Dana Levi", { aliases: ["DL", "D. Levi"], days: [DAY3, DAY2], lastSeen: T - 500 }),
    entity("id-4", "Child", { parent: "id-3", hidden: true, days: [DAY3], lastSeen: T - 400 }),
  ];
  const edits: Array<[string, Patch]> = [
    ["id-1", { name: "  Dana L.  ", kind: "company", hidden: true, parent: "id-2" }],
    ["id-1", { name: "x".repeat(100) }],
    ["id-1", { name: "   " }],
    ["id-1", { kind: "" as never }],
    ["id-1", { hidden: "yes" as never }],
    ["id-2", { parent: null }],
    ["id-1", { parent: "id-1" }],
    ["id-2", { parent: "" }],
    ["id-1", { merge: ["id-3", "id-3", "id-9", "id-1"] }],
    ["id-2", { merge: ["id-3"] }],
    ["id-9", { name: "Nope" }],
    ["id-1", {}],
    ["id-1", { name: "דנה לוי", kind: "person", hidden: false }],
  ];
  for (const [id, patch] of edits) {
    const { dir, journal } = await journalWith(base);
    const e = await journal.editEntity(id, patch);
    add("edit", { entities: base, id, patch }, { entity: e ?? null, entities: e ? await saved(dir) : base });
    await rm(dir, { recursive: true, force: true });
  }

  const insights = {
    observations: [],
    actions: [
      { id: "a-1", t: T, text: "Call Dana", state: "open" },
      { id: "a-2", t: T - 1000, text: "לשלוח את הקובץ", who: "Dana", state: "open" },
      { id: "a-3", t: T - 2000, text: "Book the room", state: "done" },
    ],
    summarizedTo: T,
  };
  for (const [id, state] of [["a-1", "done"], ["a-2", "dismissed"], ["a-3", "open"], ["a-9", "done"]] as const) {
    const { dir, journal } = await journalWith([], { [DAY]: insights });
    add("setAction", { insights, id, state }, await journal.setAction(DAY, id, state));
    await rm(dir, { recursive: true, force: true });
  }

  // openActions: only open ones, newest first, the day attached, and at most the last 30 days.
  const one = (id: string, t: number, state = "open", over: object = {}) => ({ observations: [], actions: [{ id, t, text: id, state, ...over }], summarizedTo: T });
  const many: Record<string, unknown> = { [DAY]: insights, [DAY2]: one("y", T - 500, "open", { day: "wrong" }), [DAY3]: one("z", T, "done") };
  for (let i = 1; i <= 30; i++) many[`2026-11-${String(i).padStart(2, "0")}`] = one(`n-${i}`, T - 10_000 + i);
  for (const days of [{}, many]) {
    const { dir, journal } = await journalWith([], days);
    add("open", { days: await journal.days(), insights: days }, await journal.openActions());
    await rm(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("journal_entities", cases);
  } else {
    assert.deepEqual(readGolden("journal_entities"), JSON.parse(JSON.stringify(cases)));
  }
});
