import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { KESHER_TASK_STATES, openKesherSpecStore, type KesherSpecStore } from "./kesher-spec-store.js";

type Step = readonly [op: string, ...args: unknown[]];

const existing = { id: "א", kind: "spec", title: "כותרת", state: "draft", taskId: "", meta: { z: 1, a: ["עברית", null] } };
const change = { id: "b", kind: "change", title: "שינוי", state: "queued" };
const edge = { fromId: "א", toId: "b", kind: "blocks", extra: true };
const token = { id: "tok", taskId: "task", prompt: "לאשר?", requester: "בדיקה" };
const steps: Step[] = [
  ["kind"], ["get", ""], ["list"], ["edgesOf", ""], ["inputTokens"],
  ["preflight", {}],
  ["preflight", null], ["preflight", 42],
  ["preflight", { id: 42, kind: ["שגוי", null, 3], title: false, state: {}, taskId: null }],
  ["preflight", { ...existing, id: "", title: "", state: "bogus" }],
  ["preflight", existing], ["circularMeta"],
  ["upsert", { ...existing, title: "" }], ["get", "א"],
  ["at", 100], ["upsert", existing], ["upsert", change],
  ["list"], ["list", "change"], ["list", ""], ["list", null], ["list", "שגוי"], ["get", "א"],
  ["at", 200],
  ...KESHER_TASK_STATES.map((state): Step => ["setState", "א", state]),
  ["setState", "א", "שגוי"], ["setState", "missing", "done"],
  ["get", "א"], ["addEdge", edge], ["addEdge", edge],
  ["addEdge", { ...edge, fromId: "missing" }], ["addEdge", { ...edge, toId: "missing" }],
  ["edgesOf", "b"], ["edgesOf", "א"],
  ["addInputToken", token], ["addInputToken", { ...token, id: "early", createdAt: 0 }],
  ["inputTokens"], ["inputTokens", ""], ["inputTokens", "task"],
  ["at", 300], ["resolveInputToken", "tok"], ["resolveInputToken", "missing"],
  ["at", 400], ["resolveInputToken", "tok"],
  ["addInputToken", { ...token, taskId: "another", prompt: "עוד", createdAt: 2, resolvedAt: 5 }],
  ["inputTokens"], ["inputTokens", "task"], ["inputTokens", "another"],
  ["reopen", true], ["kind"], ["get", "א"], ["edgesOf", "b"], ["inputTokens", "task"],
  ["removeEdge", "א", "b", "missing"], ["edgesOf", "b"],
  ["removeEdge", "א", "b", "blocks"], ["edgesOf", "א"],
  ["upsert", { ...existing, taskId: undefined, state: "done", meta: null }],
  ["get", "א"], ["list"],
];

async function run(store: KesherSpecStore, [op, arg, second, third]: Step): Promise<unknown> {
  switch (op) {
    case "kind": return store.kind;
    case "preflight": return store.preflight(arg as Parameters<KesherSpecStore["preflight"]>[0]);
    case "circularMeta": {
      const meta: { self?: unknown } = {};
      meta.self = meta;
      return store.preflight({ ...existing, kind: "spec", state: "draft", meta });
    }
    case "upsert": return store.upsert(arg as Parameters<KesherSpecStore["upsert"]>[0]);
    case "get": return store.get(arg as string);
    case "list": return store.list(arg as Parameters<KesherSpecStore["list"]>[0]);
    case "setState": return store.setState(arg as string, second as Parameters<KesherSpecStore["setState"]>[1]);
    case "addEdge": return store.addEdge(arg as Parameters<KesherSpecStore["addEdge"]>[0]);
    case "removeEdge": return store.removeEdge(arg as string, second as string, third as string);
    case "edgesOf": return store.edgesOf(arg as string);
    case "addInputToken": return store.addInputToken(arg as Parameters<KesherSpecStore["addInputToken"]>[0]);
    case "resolveInputToken": return store.resolveInputToken(arg as string);
    case "inputTokens": return store.inputTokens(arg as string | undefined);
    default: throw new Error(`Unknown operation: ${op}`);
  }
}

test("kesher_spec_store golden", async (context) => {
  const clock = context.mock.method(Date, "now", () => 0);
  const root = join(process.cwd(), ".kesher-tmp");
  await mkdir(root, { recursive: true });
  const cases: unknown[] = [{ states: KESHER_TASK_STATES }];
  for (const scenario of [
    { sqlite: false, seed: null, steps: [...steps, ["disk"]] as Step[] },
    { sqlite: true, seed: null, steps: [...steps, ["seedJson"], ["reopen", true], ["get", "א"]] as Step[] },
    {
      sqlite: true,
      seed: '{"extra":"עברית","records":[{"id":"legacy","title":"ישן","2":"ב","1":"א","title":"חדש"}]}',
      steps: [["kind"], ["get", "legacy"], ["upsert", existing], ["disk"]] as Step[],
    },
    { sqlite: false, seed: "", steps: [] },
    { sqlite: false, seed: "{", steps: [] },
    { sqlite: false, seed: "42", steps: [["kind"], ["inputTokens"], ["upsert", change], ["disk"]] as Step[] },
    { sqlite: false, seed: '{"records":{},"edges":null,"tokens":false}', steps: [
      ["get", ""], ["list"], ["upsert", existing], ["edgesOf", ""], ["inputTokens"],
    ] as Step[] },
  ]) {
    const dir = await mkdtemp(join(root, "spec-store-"));
    const file = join(dir, "kesher-specs.json");
    let store: KesherSpecStore | undefined;
    let now = 0;
    clock.mock.mockImplementation(() => now);
    const open = (sqlite: boolean) => openKesherSpecStore(dir, () =>
      sqlite ? import("node:sqlite") : Promise.reject(new Error("SQLite unavailable")),
    );
    try {
      if (scenario.seed !== null) await writeFile(file, scenario.seed);
      const out: unknown[] = [];
      let openError: string | null = null;
      try {
        store = await open(scenario.sqlite);
      } catch (err) {
        openError = (err as Error).message;
      }
      for (const step of scenario.steps) {
        assert.ok(store);
        try {
          let value: unknown;
          switch (step[0]) {
            case "at":
              now = step[1] as number;
              break;
            case "reopen":
              store.close();
              store = await open(step[1] === true);
              value = store.kind;
              break;
            case "disk":
              value = await readFile(file, "utf8");
              break;
            case "seedJson":
              await writeFile(file, "{}");
              break;
            default:
              value = await run(store, step);
          }
          out.push({ value: value ?? null });
        } catch (err) {
          out.push({ error: (err as Error).message });
        }
      }
      cases.push({ ...scenario, openError, out });
    } finally {
      store?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("kesher_spec_store", cases);
  assert.deepEqual(readGolden("kesher_spec_store").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
