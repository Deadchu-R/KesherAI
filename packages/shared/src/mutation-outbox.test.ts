import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareHlc, createHlcClock } from "./hlc.js";
import { MutationOutbox, type SqliteDriver } from "./mutation-outbox.js";

/**
 * Minimal in-memory stub that implements {@link SqliteDriver} just enough for the outbox. It supports the three
 * statements the outbox issues (CREATE TABLE/INDEX, INSERT OR IGNORE, SELECT, DELETE) without pulling in a real
 * SQLite binding, so this test runs everywhere node:test does.
 */
function makeStub(): SqliteDriver {
 const rows: Array<{ device_id: number; hlc: string; payload: string; idem_key: string | null }> = [];
 const created = new Set<string>();
 return {
 exec(sql: string) {
 // CREATE statements are no-ops beyond recording that they ran once.
 for (const line of sql.split(";")) {
 const t = line.trim();
 if (!t) continue;
 if (/^create/i.test(t)) created.add(t);
 }
 },
 run(sql: string, params?: unknown[]) {
 const s = sql.trim();
 if (/^insert\s+or\s+ignore/i.test(s)) {
 const [device_id, hlc, payload, idem_key] = params as [number, string, string, string | null];
 if (rows.some((r) => r.device_id === device_id && r.hlc === hlc)) return;
 if (idem_key != null && rows.some((r) => r.idem_key === idem_key)) return;
 rows.push({ device_id, hlc, payload, idem_key });
 return;
 }
 if (/^delete/i.test(s)) {
 const [device_id, hlc] = params as [number, string];
 const idx = rows.findIndex((r) => r.device_id === device_id && r.hlc === hlc);
 if (idx >= 0) rows.splice(idx, 1);
 return;
 }
 throw new Error(`stub: unsupported run: ${sql}`);
 },
 get<T>(sql: string, params?: unknown[]): T | undefined {
 const s = sql.trim();
 if (/select\s+hlc\s+from/i.test(s)) {
 const [device_id, hlc] = params as [number, string];
 const row = rows.find((r) => r.device_id === device_id && r.hlc === hlc);
 return row ? ({ hlc: row.hlc } as T) : undefined;
 }
 if (/select\s+count\(\*\)/i.test(s)) {
 return { n: rows.length } as T;
 }
 throw new Error(`stub: unsupported get: ${sql}`);
 },
 all<T>(sql: string, params?: unknown[]): T[] {
     if (/select\s+device_id,\s*hlc,\s*payload,\s*idem_key/i.test(sql)) {
       const limit = (params as [number])?.[0] ?? rows.length;
       return [...rows]
         .sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0))
         .slice(0, limit) as T[];
     }
     throw new Error(`stub: unsupported all: ${sql}`);
   },
 };
}

describe("mutation-outbox", () => {
 test("append is idempotent on HLC and on idemKey", () => {
 const clock = createHlcClock(7);
 const ob = new MutationOutbox({ db: makeStub(), deviceId: 7 });
 const h = clock.now();
 assert.equal(ob.append(h, '{"op":"add"}'), true);
 assert.equal(ob.size(), 1);
 assert.equal(ob.append(h, '{"op":"add"}'), false, "same HLC is a duplicate");
 assert.equal(ob.size(), 1);

 const h2 = clock.now();
 assert.equal(ob.append(h2, '{"op":"x"}', "idem-A"), true);
 assert.equal(ob.append(clock.now(), '{"op":"y"}', "idem-A"), false, "same idemKey is a duplicate");
 assert.equal(ob.size(), 2);
 });

 test("drain returns rows in deterministic HLC order and respects the limit", () => {
 const clock = createHlcClock(3);
 const ob = new MutationOutbox({ db: makeStub(), deviceId: 3 });
 const hs = [clock.now(), clock.now(), clock.now(), clock.now()];
 for (let i = 0; i < hs.length; i++) ob.append(hs[i]!, `{"i":${i}}`);
 const first = ob.drain(2);
 assert.equal(first.length, 2);
 assert.equal(first[0]!.hlc.phys, hs[0]!.phys);
 assert.equal(first[1]!.hlc.counter, hs[1]!.counter);
 const rest = ob.drain(10);
 assert.equal(rest.length, 4);
 });

 test("acknowledge removes only the given rows", () => {
 const clock = createHlcClock(5);
 const ob = new MutationOutbox({ db: makeStub(), deviceId: 5 });
 const a = clock.now();
 const b = clock.now();
 const c = clock.now();
 ob.append(a, "{}");
 ob.append(b, "{}");
 ob.append(c, "{}");
 assert.equal(ob.size(), 3);
 assert.equal(ob.acknowledge([a, c]), 2);
 assert.equal(ob.size(), 1);
 const left = ob.drain(10);
 assert.equal(left.length, 1);
 assert.equal(left[0]!.hlc.counter, b.counter);
 });

 test("refuses to append a foreign HLC", () => {
     const ob = new MutationOutbox({ db: makeStub(), deviceId: 1 });
     const foreign = { phys: 1, counter: 0, deviceId: 2 };
     assert.throws(() => ob.append(foreign, "{}"), /foreign HLC/);
   });

   test("append() without an HLC uses tick() for automatic monotonic timestamps", () => {
     const clock = createHlcClock(4);
     const ob = new MutationOutbox({ db: makeStub(), deviceId: 4, clock });
     assert.equal(ob.append('{"a":1}'), true);
     assert.equal(ob.append('{"a":2}'), true);
     assert.equal(ob.append('{"a":3}'), true);
     const rows = ob.drain(10);
     assert.equal(rows.length, 3);
     assert.ok(compareHlc(rows[0]!.hlc, rows[1]!.hlc) < 0, "first < second");
     assert.ok(compareHlc(rows[1]!.hlc, rows[2]!.hlc) < 0, "second < third");
     assert.equal(rows[0]!.payload, '{"a":1}');
     assert.equal(rows[1]!.payload, '{"a":2}');
     assert.equal(rows[2]!.payload, '{"a":3}');
   });

   test("append() without an HLC and without a clock throws", () => {
     const ob = new MutationOutbox({ db: makeStub(), deviceId: 6 });
     assert.throws(() => ob.append("{}" as never), /requires a clock/);
   });
 });