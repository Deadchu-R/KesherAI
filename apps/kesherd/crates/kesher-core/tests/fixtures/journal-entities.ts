/** Golden cases for journal_entities.rs (R303): addEntities, listEntities, editEntity, setAction and openActions of
 * packages/core/src/journal.ts. Made-up data only; the ids are made up too, and the clock is a fixed number.
 * Regenerate: `node --conditions=source --import tsx apps/kesherd/crates/kesher-core/tests/fixtures/journal-entities.ts`. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeGolden } from "../../../../../../tools/identity/golden.mjs";

const { Journal } = await import("../../../../../../packages/core/src/journal.js");

type Obj = Record<string, unknown>;
const cases: Obj[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out === undefined ? null : JSON.parse(JSON.stringify(out)) });

const T = 1_767_000_000_000; // a fixed time, in ms
const DAY = "2027-01-01";
const DAY2 = "2026-12-31";
const DAY3 = "2026-12-30";

// A fresh journal in a temp folder. The ids addEntities mints are randomUUIDs, so each case records the ids it
// made and the Rust test hands the same ids in through its own counter.
async function fresh() {
  const dir = await mkdtemp(join(tmpdir(), "journal-entities-"));
  return { dir, journal: new Journal(dir, () => undefined) };
}

async function seedEntities(dir: string, entities: unknown[]) {
  await writeFile(join(dir, "entities.json"), JSON.stringify(entities, null, 2));
}

async function readEntities(dir: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, "entities.json"), "utf8").catch(() => "[]"));
}

async function seedInsights(dir: string, day: string, insights: unknown) {
  await mkdir(join(dir, day), { recursive: true });
  await writeFile(join(dir, day, "insights.json"), JSON.stringify(insights, null, 2));
}

async function readInsights(dir: string, day: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, day, "insights.json"), "utf8").catch(() => "null"));
}

// addEntities is private; the cases call it through the prototype so the real code runs. It assumes `name` is a
// string, so a wrong type throws; the case records the throw as its output.
const proto = Object.getPrototypeOf(new Journal("", () => undefined));
const addEntities = async (journal: InstanceType<typeof Journal>, day: string, found: unknown[], t: number) => {
  try {
    await proto.addEntities.call(journal, day, found, t);
    return null;
  } catch (e) {
    return `threw: ${(e as Error).message}`;
  }
};

const entity = (over: Obj = {}): Obj => ({ id: "id-1", name: "Dana", kind: "person", aliases: [], days: [DAY], lastSeen: T, ...over });

// --- addEntities: new names, kinds, notes, cuts, wrong types, empty, Hebrew ---
{
  const { dir, journal } = await fresh();
  await journal.load();
  const found = [
    { name: "Dana", kind: "person", note: "Met at the office." },
    { name: "  Dana  ", kind: "project" }, // same name, trimmed: gains the day only
    { name: "dana", kind: "company" }, // same name, any case
    { name: "KesherAI", kind: "project" },
    { name: "Acme", kind: "company" },
    { name: "Acme", kind: "company", note: "A note for Acme." },
    { name: "דנה", kind: "person", note: "הערה בעברית" },
    { name: "דנה", kind: "person" }, // same Hebrew name
    { name: "😀😀", kind: "concept" },
    { name: "😀😀", kind: "concept", note: "emoji note" },
    { name: "NoKind" },
    { name: "BadKind", kind: "animal" },
    { name: "EmptyKind", kind: "" },
    { name: "NumKind", kind: 5 },
    { name: "NoNote", kind: "person", note: "" },
    { name: "LongName" + "x".repeat(100), kind: "person" },
    { name: "LongNote", kind: "person", note: "n".repeat(700) },
    { name: "  ", kind: "person" }, // trims to empty: still added
  ];
  await addEntities(journal, DAY, found, T);
  const out = await readEntities(dir);
  const ids = (out as Obj[]).map((e) => e.id);
  add("add", { day: DAY, t: T, found, ids }, out);
  await rm(dir, { recursive: true, force: true });
}

// --- addEntities: a wrong type throws before anything is written ---
{
  const { dir, journal } = await fresh();
  await journal.load();
  const found = [{ name: 5, kind: "person" }];
  const threw = await addEntities(journal, DAY, found, T);
  add("add", { day: DAY, t: T, found, ids: [] }, threw);
  await rm(dir, { recursive: true, force: true });
}
{
  const { dir, journal } = await fresh();
  await seedEntities(dir, [
    entity({ id: "id-1", name: "Dana", aliases: ["D. Levi"], days: [DAY2], lastSeen: T - 1000 }),
    entity({ id: "id-2", name: "Acme", kind: "company", days: [DAY2], lastSeen: T - 2000 }),
  ]);
  await journal.load();
  const found = [
    { name: "d. levi", kind: "person", note: "Alias hit." },
    { name: "DANA", kind: "person" },
    { name: "Acme", kind: "company", note: "Acme again." },
    ...Array.from({ length: 35 }, (_, i) => ({ name: `New${i}`, kind: "concept" })),
  ];
  await addEntities(journal, DAY, found, T);
  const out = await readEntities(dir);
  // Only the ids addEntities minted: the seeded ones are already in the list.
  const ids = (out as Obj[]).map((e) => e.id).filter((id) => id !== "id-1" && id !== "id-2");
  add("add", { day: DAY, t: T, found, ids }, out);
  await rm(dir, { recursive: true, force: true });
}

// --- listEntities: most recent first, stable on ties, empty ---
{
  const { dir, journal } = await fresh();
  const entities = [
    entity({ id: "id-1", name: "Old", lastSeen: T - 3000 }),
    entity({ id: "id-2", name: "New", lastSeen: T }),
    entity({ id: "id-3", name: "Mid", lastSeen: T - 1000 }),
    entity({ id: "id-4", name: "TieA", lastSeen: T - 1000 }),
    entity({ id: "id-5", name: "TieB", lastSeen: T - 1000 }),
  ];
  await seedEntities(dir, entities);
  await journal.load();
  add("list", { entities }, await journal.listEntities());
  await rm(dir, { recursive: true, force: true });
}
{
  const { dir, journal } = await fresh();
  await journal.load();
  add("list", { entities: [] }, await journal.listEntities());
  await rm(dir, { recursive: true, force: true });
}

// --- editEntity: rename, kind, hide, parent, merge, missing id, wrong types ---
{
  const { dir, journal } = await fresh();
  const base = [
    entity({ id: "id-1", name: "Dana", aliases: ["D. Levi"], days: [DAY2], lastSeen: T - 1000 }),
    entity({ id: "id-2", name: "Acme", kind: "company", days: [DAY2, DAY3], lastSeen: T - 2000 }),
    entity({ id: "id-3", name: "Dana Levi", kind: "person", aliases: ["DL"], days: [DAY3], lastSeen: T - 500 }),
    entity({ id: "id-4", name: "Child", parent: "id-3", days: [DAY3], lastSeen: T - 400 }),
  ];
  await seedEntities(dir, base);
  await journal.load();
  add("edit", { id: "id-1", patch: { name: "  Dana L.  ", kind: "company", hidden: true, parent: "id-2" } }, await journal.editEntity("id-1", { name: "  Dana L.  ", kind: "company", hidden: true, parent: "id-2" }));
  add("edit", { id: "id-1", patch: { name: "x".repeat(100) } }, await journal.editEntity("id-1", { name: "x".repeat(100) }));
  add("edit", { id: "id-1", patch: { name: "   " } }, await journal.editEntity("id-1", { name: "   " }));
  add("edit", { id: "id-1", patch: { kind: "" } }, await journal.editEntity("id-1", { kind: "" }));
  add("edit", { id: "id-1", patch: { hidden: "yes" } }, await journal.editEntity("id-1", { hidden: "yes" as never }));
  add("edit", { id: "id-1", patch: { parent: null } }, await journal.editEntity("id-1", { parent: null }));
  add("edit", { id: "id-1", patch: { parent: "id-1" } }, await journal.editEntity("id-1", { parent: "id-1" }));
  add("edit", { id: "id-1", patch: { parent: "" } }, await journal.editEntity("id-1", { parent: "" }));
  add("edit", { id: "id-1", patch: { merge: ["id-3", "id-3", "id-9", "id-1"] } }, await journal.editEntity("id-1", { merge: ["id-3", "id-3", "id-9", "id-1"] }));
  add("edit", { id: "id-9", patch: { name: "Nope" } }, await journal.editEntity("id-9", { name: "Nope" }));
  add("edit", { id: "id-1", patch: {} }, await journal.editEntity("id-1", {}));
  add("edit", { id: "id-1", patch: { name: "דנה לוי", kind: "person", hidden: false } }, await journal.editEntity("id-1", { name: "דנה לוי", kind: "person", hidden: false }));
  await rm(dir, { recursive: true, force: true });
}

// --- setAction: mark done, dismissed, open again; missing id; no actions ---
{
  const { dir, journal } = await fresh();
  await journal.load();
  const insights = { observations: [], actions: [
    { id: "a-1", t: T, text: "Call Dana", state: "open" },
    { id: "a-2", t: T - 1000, text: "Send the file", who: "Dana", state: "open" },
    { id: "a-3", t: T - 2000, text: "Book the room", state: "done" },
  ], summarizedTo: T };
  await seedInsights(dir, DAY, insights);
  add("setAction", { day: DAY, id: "a-1", state: "done" }, await journal.setAction(DAY, "a-1", "done"));
  add("setAction", { day: DAY, id: "a-2", state: "dismissed" }, await journal.setAction(DAY, "a-2", "dismissed"));
  add("setAction", { day: DAY, id: "a-3", state: "open" }, await journal.setAction(DAY, "a-3", "open"));
  add("setAction", { day: DAY, id: "a-9", state: "done" }, await journal.setAction(DAY, "a-9", "done"));
  add("setAction", { day: DAY2, id: "a-1", state: "done" }, await journal.setAction(DAY2, "a-1", "done"));
  await rm(dir, { recursive: true, force: true });
}

// --- openActions: last 30 days, newest first, only open, day attached ---
{
  const { dir, journal } = await fresh();
  await journal.load();
  const mk = (day: string, actions: unknown[]) => ({ observations: [], actions, summarizedTo: T });
  await seedInsights(dir, DAY, mk(DAY, [
    { id: "a-1", t: T, text: "Newest", state: "open" },
    { id: "a-2", t: T - 1000, text: "Done one", state: "done" },
    { id: "a-3", t: T - 2000, text: "Dismissed one", state: "dismissed" },
    { id: "a-4", t: T - 3000, text: "Older open", state: "open" },
  ]));
  await seedInsights(dir, DAY2, mk(DAY2, [
    { id: "a-5", t: T - 4000, text: "Yesterday open", state: "open" },
    { id: "a-6", t: T - 5000, text: "Yesterday done", state: "done" },
  ]));
  await seedInsights(dir, DAY3, mk(DAY3, [
    { id: "a-7", t: T - 6000, text: "Oldest open", state: "open" },
  ]));
  add("open", { days: [DAY, DAY2, DAY3] }, await journal.openActions());
  await rm(dir, { recursive: true, force: true });
}

writeGolden("journal-entities", cases);
