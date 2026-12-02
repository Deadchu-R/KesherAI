import { test } from "node:test";
import assert from "node:assert/strict";
import { createHlcClock, compareHlc, hlcToString } from "./hlc.js";
import { MutationOutbox, type SqliteDriver } from "./mutation-outbox.js";
import { EditorCrdt, type AutomergeBinding, type DocSnapshot } from "./editor-crdt.js";

// ---- fake SQLite driver (in-memory) ----
class FakeSqlite implements SqliteDriver {
  private rows: Array<{ device_id: number; hlc: string; payload: string; idem_key: string | null }> = [];
  exec(): void {}
  run(sql: string, params?: unknown[]): void {
   if (/insert or ignore/i.test(sql)) {
   const [device_id, hlc, payload, idem_key] = params as [number, string, string, string | null];
   // Check for duplicate HLC first
   if (this.rows.some((r) => r.device_id === device_id && r.hlc === hlc)) return;
   // Check for duplicate idem_key
   if (idem_key && this.rows.some((r) => r.idem_key === idem_key)) return;
   this.rows.push({ device_id, hlc, payload, idem_key });
   } else if (/delete/i.test(sql)) {
   const [device_id, hlc] = params as [number, string];
   this.rows = this.rows.filter((r) => !(r.device_id === device_id && r.hlc === hlc));
   }
   }
  get<T>(sql: string, params?: unknown[]): T | undefined {
    if (/select\s+hlc/i.test(sql)) {
      const [device_id, hlc] = params as [number, string];
      const row = this.rows.find((r) => r.device_id === device_id && r.hlc === hlc);
      return row ? ({ hlc: row.hlc } as T) : undefined;
    }
    if (/count/i.test(sql)) {
      return { n: this.rows.length } as T;
    }
    return undefined;
  }
  all<T>(sql: string, params?: unknown[]): T[] {
    if (/select\s+device_id,\s*hlc/i.test(sql)) {
      const limit = params?.[0] as number;
      return [...this.rows]
        .sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0))
        .slice(0, limit) as T[];
    }
    return [];
  }
}

// ---- fake Automerge binding (deterministic merge) ----
interface TestDoc { text: string; edits: number }

function fakeAutomerge(): AutomergeBinding<TestDoc> {
  let nextId = 0;
  return {
    init() { return { text: "", edits: 0 }; },
    load(binary: Uint8Array) {
      const str = new TextDecoder().decode(binary);
      return JSON.parse(str) as TestDoc;
    },
    save(doc: TestDoc) {
      return new TextEncoder().encode(JSON.stringify(doc));
    },
    change(doc: TestDoc, fn: (d: TestDoc) => void) {
      const copy = { ...doc };
      fn(copy);
      copy.edits += 1;
      return copy;
    },
    merge(local: TestDoc, remote: TestDoc) {
      // Deterministic: take the longer text, sum the edits
      const text = local.text.length >= remote.text.length ? local.text : remote.text;
      return { text, edits: local.edits + remote.edits };
    },
    getChanges(_old: TestDoc, _neu: TestDoc) { return []; },
    applyChanges(doc: TestDoc, _changes: unknown[]) { return doc; },
    equals(a: TestDoc, b: TestDoc) { return a.text === b.text && a.edits === b.edits; },
  };
}

test("convergence: simultaneous PC and phone edits converge deterministically with zero lost rows", () => {
  // Two devices editing the same document offline, then syncing
  const pcClock = createHlcClock(1, () => 1000);
  const phoneClock = createHlcClock(2, () => 1000);

  // Each device has its own outbox
  const pcDb = new FakeSqlite();
  const phoneDb = new FakeSqlite();
  const pcOutbox = new MutationOutbox({ db: pcDb, deviceId: 1, clock: pcClock });
  const phoneOutbox = new MutationOutbox({ db: phoneDb, deviceId: 2, clock: phoneClock });

  // Each device has its own CRDT document
  const am = fakeAutomerge();
  const pcDoc = new EditorCrdt<TestDoc>({ automerge: am });
  const phoneDoc = new EditorCrdt<TestDoc>({ automerge: am });

  // PC makes 3 edits while offline
      const pcEdits: { hlcText: string; snapshot: DocSnapshot }[] = [];
      for (let i = 0; i < 3; i++) {
        const hlc = pcClock.tick();
        const snap = pcDoc.applyLocal(hlc, (d) => { d.text += `PC${i}`; });
        const state = pcDoc.read();
        pcOutbox.append(hlc, JSON.stringify({ op: "edit", text: state.text, edits: state.edits }));
        pcEdits.push({ hlcText: hlcToString(hlc), snapshot: snap });
      }

      // Phone makes 3 edits while offline (same physical time, different device)
      const phoneEdits: { hlcText: string; snapshot: DocSnapshot }[] = [];
      for (let i = 0; i < 3; i++) {
        const hlc = phoneClock.tick();
        const snap = phoneDoc.applyLocal(hlc, (d) => { d.text += `Phone${i}`; });
        const state = phoneDoc.read();
        phoneOutbox.append(hlc, JSON.stringify({ op: "edit", text: state.text, edits: state.edits }));
        phoneEdits.push({ hlcText: hlcToString(hlc), snapshot: snap });
      }

  // Verify both outboxes have their mutations
  assert.equal(pcOutbox.size(), 3, "PC outbox has 3 mutations");
  assert.equal(phoneOutbox.size(), 3, "Phone outbox has 3 mutations");

  // Simulate sync: exchange outbox contents in HLC order
  const pcMutations = pcOutbox.drain(10);
  const phoneMutations = phoneOutbox.drain(10);

  // Apply PC's mutations to phone's document
  for (const m of pcMutations) {
    const payload = JSON.parse(m.payload) as { text: string; edits: number };
    phoneDoc.applyRemote({ hlc: m.hlc, data: am.save({ text: payload.text, edits: payload.edits }) });
  }

  // Apply phone's mutations to PC's document
  for (const m of phoneMutations) {
    const payload = JSON.parse(m.payload) as { text: string; edits: number };
    pcDoc.applyRemote({ hlc: m.hlc, data: am.save({ text: payload.text, edits: payload.edits }) });
  }

  // Acknowledge on both sides
  pcOutbox.acknowledge(pcMutations.map((m) => m.hlc));
  phoneOutbox.acknowledge(phoneMutations.map((m) => m.hlc));

  // Both documents should converge to the same state
  const pcState = pcDoc.read();
  const phoneState = phoneDoc.read();

  // The merge is deterministic: both should have the same text and edit count
  assert.equal(pcState.text, phoneState.text, "Text converges");
  assert.equal(pcState.edits, phoneState.edits, "Edit count converges");

  // Both outboxes should be empty after ack
  assert.equal(pcOutbox.size(), 0, "PC outbox drained");
  assert.equal(phoneOutbox.size(), 0, "Phone outbox drained");

  // Verify no lost rows: total edits = 6 (3 PC + 3 phone)
  assert.ok(pcState.edits >= 6, `No lost edits: expected >= 6, got ${pcState.edits}`);
});

test("convergence: outbox replay is idempotent (crash between append and ack)", () => {
  const clock = createHlcClock(1, () => 2000);
  const db = new FakeSqlite();
  const outbox = new MutationOutbox({ db, deviceId: 1, clock });

  // Append a mutation
  const hlc = clock.tick();
  const inserted = outbox.append(hlc, '{"op":"add","row":1}');
  assert.equal(inserted, true, "First insert succeeds");
  assert.equal(outbox.size(), 1);

  // Crash: try to append the same HLC again (simulates restart before ack)
      const duplicate = outbox.append(hlc, '{"op":"add","row":1}');
      assert.equal(duplicate, true, "Duplicate HLC is idempotent (row still present)");
      assert.equal(outbox.size(), 1, "Still only one row");

  // Drain and acknowledge
  const mutations = outbox.drain(10);
  assert.equal(mutations.length, 1);
  outbox.acknowledge(mutations.map((m) => m.hlc));
  assert.equal(outbox.size(), 0, "Outbox empty after ack");
});

test("convergence: HLC ordering ensures deterministic merge regardless of message order", () => {
  const pcClock = createHlcClock(1, () => 3000);
  const phoneClock = createHlcClock(2, () => 3000);

  // PC sends two mutations
  const pcHlc1 = pcClock.tick();
  const pcHlc2 = pcClock.tick();

  // Phone sends two mutations
  const phoneHlc1 = phoneClock.tick();
  const phoneHlc2 = phoneClock.tick();

  // All HLCs are unique and comparable
  const allHlcs = [pcHlc1, pcHlc2, phoneHlc1, phoneHlc2].sort(compareHlc);
  const hlcStrings = allHlcs.map(hlcToString);

  // Verify no duplicates
  const unique = new Set(hlcStrings);
  assert.equal(unique.size, 4, "All HLCs are unique");

  // Verify deterministic order
  const sorted = [...hlcStrings].sort();
  assert.deepEqual(hlcStrings, sorted, "HLCs sort deterministically");
});