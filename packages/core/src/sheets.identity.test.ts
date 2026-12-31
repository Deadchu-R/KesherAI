import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { SheetStore, sheetStoreFor, sheetTools } from "./sheets.js";

type Step = [op: string, id?: string, input?: Record<string, unknown>];

test("sheets match the Rust identity fixture", async (t) => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await mkdir(".kesher-tmp", { recursive: true });
  const dir = await mkdtemp(join(".kesher-tmp", "sheets-"));
  try {
    const store = sheetStoreFor(dir);
    const [tool] = sheetTools(store, "c1", () => "שם הצ׳אט");
    const events: [string, number][] = [];
    const cases: unknown[] = [];
    let standalone = "";
    for (const id of ["chat-c1", "chat-empty", "chat-history"]) {
      store.on(`change:${id}`, (rev: number) => events.push([id, rev]));
    }
    const steps: Step[] = [
      ["storeFor"],
      ["toolDefinition"],
      ["list"],
      ["get", "missing"],
      ["get", "../outside"],
      ["remove", "../outside"],
      ["remove", "a\\b"],
      ["create", "", { title: " ציונים ", cells: { A1: "קורס", B1: "ציון" } }],
      ["save", "standalone", { changes: { A2: "פיזיולוגיה", B2: "88", C40: "x", "../x": "y" }, rev: 0 }],
      ["save", "standalone", { changes: { A3: "z" }, rev: 0 }],
      ["save", "standalone", { changes: { C40: "" }, rev: 1 }],
      ["tool", "", { action: "set", id: "standalone", cells: { B3: "=AVERAGE(B2:B2)" } }],
      ["tool", "", { action: "read", id: "standalone" }],
      ["tool", "", { action: "read", id: "nope" }],
      ["tool", "", { action: "read", id: "../outside" }],
      ["tool", "", { action: "write", cells: { A1: "1" } }],
      ["restore", "standalone", { rev: 0 }],
      ["restore", "standalone", { rev: 99 }],
      ["create", "", { title: "ignored", convId: "c1", cells: { A99: "ignored" } }],
      ["create", "", { title: " ", convId: "empty", cells: false }],
      ["save", "chat-empty", { rev: "0", changes: {} }],
      ["save", "chat-empty", { rev: 0, title: 42, changes: [12, "wrong"], cols: "2.5", rows: false }],
      ["update", "chat-empty", { title: " ידני " }],
      ["save", "missing", { rev: 0 }],
      ["tool", "", { action: false, cells: [] }],
      ["tool", "", { action: false, cells: { A1: "x" } }],
      ["tool", "", { action: "set", cells: ["wrong address"] }],
      ["tool", "", { action: "write", title: " נוסחאות ", cells: {
        " $az$02000 ": 0, BA1: "bad", A2001: "bad", D1: "a\rb", B2: false, C2: "", A1: "שלום",
        A2: "=IF(2>1,UPPER(\"yes\"),\"no\")", B3: "=1/0", B4: "=B4", C3: "=COUNTIF(A1:A2,\"שלום\")",
        A4: "=$A$1&\"!\"", C4: "=2^3^2", D4: "=LEN(\"אב😀\")", E4: "=SUM(A1:A2)+50%",
        F4: "=1?", G4: "=0.25=25%", H4: "=CONCAT(\"a\"\"b\",\"ג\")",
      } }],
      ["tool", "", { action: null, id: 42 }],
      ["tool", "", { action: "set", id: "chat-c1", title: "ignored", cells: { a1: null, D1: "\r", B3: {}, E1: 12 } }],
      ["save", "chat-c1", { rev: 4, cols: 1e5, rows: -4, changes: { D1: "" }, title: "  " }],
      ["list"],
      ["remove", "standalone"],
      ["get", "standalone"],
      ["remove", "standalone"],
      ["list"],
      ["remove", "chat-empty"],
      ["create", "", { title: "history", convId: "history" }],
      ...Array.from({ length: 21 }, (_, rev): Step => ["update", "chat-history", { title: `v${rev + 1}`, force: true }]),
      ["restore", "chat-history", { rev: 0 }],
      ["restore", "chat-history", { rev: 1 }],
    ];
    for (const [index, [op, id = "", input = {}]] of steps.entries()) {
      const ms = start + index * 5_000 + (index >= 21 ? 60_001 : 0);
      t.mock.timers.setTime(ms);
      const actualId = id === "standalone" ? standalone : id;
      const rev = input.rev as number;
      let result: unknown;
      try {
        switch (op) {
          case "storeFor":
            result = [store === sheetStoreFor(dir), store === sheetStoreFor(join(dir, "elsewhere"))];
            break;
          case "create": {
            const sheet = await store.create(input as Parameters<SheetStore["create"]>[0]);
            if (!input.convId) {
              assert.match(sheet.id, /^[0-9a-f-]{36}$/);
              standalone = sheet.id;
              store.on(`change:${standalone}`, (revision: number) => events.push(["standalone", revision]));
            }
            result = sheet;
            break;
          }
          case "save": result = await store.save(actualId, { ...input, rev }); break;
          case "update": result = await store.update(actualId, (sheet) => { sheet.title = String(input.title); }, input.force === true); break;
          case "restore": result = await store.restore(actualId, rev); break;
          case "remove": result = await store.remove(actualId); break;
          case "get": result = await store.get(actualId); break;
          case "list": result = await store.list(); break;
          case "tool": result = await tool!.run({ ...input, id: input.id === "standalone" ? standalone : input.id }, {} as never); break;
          case "toolDefinition": result = { risk: tool!.risk, spec: tool!.spec }; break;
          default: assert.fail(op);
        }
      } catch (error) {
        if (!(error instanceof Error) || error instanceof assert.AssertionError) throw error;
        const status = (error as Error & { statusCode?: number }).statusCode;
        result = { error: error.message, ...(status === undefined ? {} : { status }) };
      }
      const normalized = result === undefined ? null : JSON.parse(
        standalone ? JSON.stringify(result).replaceAll(standalone, "standalone") : JSON.stringify(result),
      ) as unknown;
      cases.push({ op, id, input, ms, result: normalized, events: events.splice(0) });
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("sheets", cases);
    assert.deepEqual(readGolden("sheets").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
