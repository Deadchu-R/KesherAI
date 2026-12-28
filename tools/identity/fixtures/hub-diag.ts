/** Golden cases for hub_diag.rs (DH4.2): hub-diag.ts. Made-up data only. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeDiagEntries, newestDiagLine, parseHubDiag, saveHubDiag, type HubDiagEntry, type HubDiagSnapshot } from "../../../packages/core/src/hub-diag.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const at = (n: number) => `2026-11-22T10:${String(n % 60).padStart(2, "0")}:00.000Z`;
const e = (n: number, more: object = {}) => ({ at: at(n), kind: "error", where: "api", ...more }) as HubDiagEntry;
const full = e(5, { method: "POST", path: "/api/ticket", status: 500, code: "hub-internal", message: "boom", stack: ["a", "b"], ms: 12.5, count: 2, extra: "א" });
const bare = [e(1), e(2, { method: null, path: null, status: null, code: "", message: "" }), e(3, { status: 0, code: 0, message: false }), e(4, { message: "x".repeat(500), path: "/p" }), e(6, { method: ["G", null], path: { a: 1 }, status: true, code: 7 })];

for (const data of [null, 0, "x", [], {}, { entries: {} }, { entries: [] }, { now: 5, startedAt: "s", total: "9", entries: [full, null, 1, [], {}, { at: at(1) }, { where: "w" }, { at: 1, where: "w" }, e(2)] }, { now: "n", startedAt: null, total: 41.5, entries: [e(1)] }]) add("parse", data, parseHubDiag(data));

const lists: HubDiagEntry[][] = [[], [full], ...bare.map((b) => [b]), [full, ...bare]];
for (const list of lists) add("line", list, newestDiagLine(list));

const many = Array.from({ length: 230 }, (_, i) => e(i % 60, { message: `m${i}` }));
const merges: [HubDiagEntry[], HubDiagEntry[]][] = [
  [[], []],
  [[full], [{ ...full, at: at(9), count: 3 }]],
  [[{ ...full, at: at(9), count: 3 }], [full]],
  [[full], [{ ...full, count: 7 }]],
  [[e(3), e(1, { where: "b" })], [e(2, { where: "c" }), e(3, { where: "d" }), e(1, { kind: "slow" })]],
  [[e(1, { method: null })], [e(2)]],
  [many, [e(0, { message: "m3" }), e(59, { message: "new" })]],
];
for (const [kept, fresh] of merges) add("merge", [kept, fresh], mergeDiagEntries(kept, fresh));

const dir = mkdtempSync(join(tmpdir(), "kesher-hub-diag-"));
const snap = (entries: HubDiagEntry[]): HubDiagSnapshot => ({ now: "hub now", startedAt: at(0), total: entries.length, entries });
const NOW = Date.parse("2026-11-22T11:00:00.250Z");
type Step = { before?: string; entries: HubDiagEntry[]; reason: string; now: number };
const sequences: Step[][] = [
  [
    { entries: [], reason: "every 10 minutes", now: NOW },
    { entries: [full], reason: "connect failed", now: NOW + 1000 },
    { entries: [full], reason: "every 10 minutes", now: NOW + 2000 },
    { entries: [{ ...full, count: 3 }], reason: "every 10 minutes", now: NOW + 3000 },
    { entries: [e(1, { where: "old" })], reason: "r", now: NOW + 4000 },
    { entries: [e(30, { stack: [], extra: {} })], reason: "סיבה", now: NOW + 5000 },
  ],
  [{ before: "not json", entries: [full], reason: "r", now: NOW }],
  [{ before: '{"entries":"abc"}', entries: [full], reason: "r", now: NOW }],
  [{ before: "null", entries: [full], reason: "r", now: NOW }],
  [{ before: '{"entries":[null]}', entries: [full], reason: "r", now: NOW }],
  [{ before: JSON.stringify({ entries: [full] }), entries: [], reason: "r", now: NOW }],
];
for (const [i, steps] of sequences.entries()) {
  const logs = join(dir, `s${i}`, "logs");
  const out = steps.map((s) => {
    if (s.before !== undefined) {
      saveHubDiag(logs, snap([]), "seed", NOW);
      writeFileSync(join(logs, "hub-diag.json"), s.before);
    }
    const line = saveHubDiag(logs, snap(s.entries), s.reason, s.now) ?? null;
    const read = (name: string) => (existsSync(join(logs, name)) ? readFileSync(join(logs, name), "utf8") : null);
    return { line, file: read("hub-diag.json"), log: read("main.log") };
  });
  add("save", steps, out);
}
rmSync(dir, { recursive: true, force: true });

writeGolden("hub-diag", cases);
