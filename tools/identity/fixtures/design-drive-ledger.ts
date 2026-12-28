/** Golden cases for design_drive_ledger.rs (SD5.4): design-drive-ledger.ts. Made-up data only. */
import { allPaths, cleanLedger, INDEX_FILE, LEDGER_KEEP, ledgerView, newLedger, pendingPaths, pruneLedgers, type DriveLedger } from "../../../packages/core/src/design-drive-ledger.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [LEDGER_KEEP, INDEX_FILE]);
const plan = [{ folder: "one", files: ["board.html", "a.png"] }, { folder: "שתיים", files: ["board.html"] }, { folder: "empty", files: [] }];
add("new", { batchId: "b1", at: "2027-01-01T00:00:00.000Z", plan }, newLedger("b1", "2027-01-01T00:00:00.000Z", plan));

const link = "https://drive.google.com/file/d/made-up/view?usp=1&x=%20";
const file = (size: unknown = 5) => ({ id: "f-1", link, size });
const good = {
  batchId: "batch:1.a", at: "2027-01-01T00:00:00.000Z and much more text after the date", plan, batchFolder: "root-1",
  folders: { one: "d1", "שתיים": "bad id", empty: "d3", other: "d4" },
  files: { "index.json": file(), "one/board.html": file(-1), "one/a.png": file("5"), "other/x": file(), "שתיים/board.html": { id: "f", link: "https://example.test/x" } },
  errors: { "one/a.png": "e".repeat(250), "שתיים/board.html": "", "empty/none": "x", "index.json": "old" },
};
const raws: unknown[] = [
  null, 5, "x", [], {},
  { batchId: "b", at: 1, plan: [] }, { batchId: "bad id", at: "a", plan: [] }, { batchId: "b".repeat(201), at: "a", plan: [] }, { batchId: "b", at: "a", plan: {} },
  { batchId: "b", at: "a", plan: [] },
  { batchId: "b", at: "a", plan: [null, { folder: "ok", files: ["f"] }] },
  good,
  { ...good, files: [], folders: "x", errors: null, batchFolder: "no good" },
  { batchId: "b", at: "a", plan: [5, "x", {}, { folder: "", files: [] }, { folder: "x".repeat(301), files: [] }, { folder: "a\0", files: [] }, { folder: "ok", files: "no" }, { folder: "ok", files: [1, "", "f".repeat(300), "g".repeat(301), ...Array.from({ length: 60 }, (_, i) => `n${i}`)] }] },
  { batchId: "b", at: "a", plan: Array.from({ length: 45 }, (_, i) => ({ folder: `d${i}`, files: Array.from({ length: 50 }, (_, j) => `${j}`) })) },
  { batchId: "b", at: "a", plan: [{ folder: "z", files: ["f"] }, { folder: "10", files: ["f"] }, { folder: "2", files: ["f"] }], folders: { z: "1", 10: "2", 2: "3" } },
  { batchId: "b", at: "a", plan: [{ folder: "d", files: ["f"] }], files: { "d/f": { id: "i", link: `https://drive.google.com/${"a".repeat(301)}`, size: 1 } } },
  { batchId: "b", at: "a", plan: [{ folder: "d", files: ["f"] }], files: { "d/f": { id: "i", link: "https://drive.google.com/é", size: 1 }, "index.json": null } },
];
for (const raw of raws) {
  const clean = cleanLedger(raw);
  add("clean", { raw }, clean ? { ledger: clean, paths: allPaths(clean), pending: pendingPaths(clean), view: ledgerView(clean) } : null);
}

const many = (ids: string[]) => ids.map((id, i) => newLedger(id, `2027-01-${String(1 + ((i * 7) % 13)).padStart(2, "0")}T00:00:00.000Z`, []));
for (const ledgers of [[], many(["a", "b"]), many(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]), many(["z", "30", "4", "y"])]) {
  const all = Object.fromEntries(ledgers.map((l) => [l.batchId, l])) as Record<string, DriveLedger>;
  const kept = pruneLedgers(all);
  add("prune", Object.values(all), Object.values(kept));
}
writeGolden("design-drive-ledger", cases);
