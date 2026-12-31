import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { openMiniAppStore, type MiniAppStore } from "./mini-app-store.js";

const manifest = (name: string, id = "notes") => ({ schema: 1, id, name, permission: "sandboxed" });
const full = {
  ...manifest("  פתקים 📝  "),
  description: "  תיאור  ",
  permission: "network",
  autostart: true,
  hotkey: "Ctrl+Alt+Shift+Meta+F24",
  pages: [{ entry: "pages/בית.html", title: " בית ", id: "main_page" }],
  tools: [{ description: " כלי ", permission: "files", name: "open_page" }],
  artifacts: [{ sha256: "a".repeat(64), version: 1, path: "תיקייה/a", id: "asset" }],
};

type Step =
  | ["create" | "newVersion", unknown]
  | ["get" | "versions" | "remove", string]
  | ["rollback", string, unknown]
  | ["list" | "snapshot"]
  | ["open", boolean]
  | ["seed", string];

const lifecycle: Step[] = [
  ["list"], ["get", ""], ["versions", ""], ["remove", "../outside"],
  ["create", manifest("Zulu", "zz")], ["create", manifest("Alpha", "aa")],
  ["list"], ["remove", "zz"], ["remove", "aa"],
  ["create", {}], ["create", null], ["create", []], ["create", { schema: 1, id: "x" }],
  ["create", full], ["create", manifest("Again")], ["get", "notes"],
  ["create", manifest("Timer", "timer")], ["list"],
  ["newVersion", manifest("missing", "nope")], ["newVersion", "עברית"],
  ["newVersion", manifest("v2")], ["newVersion", manifest("v3")], ["list"],
  ["rollback", "notes", 1], ["get", "notes"], ["versions", "notes"],
  ["newVersion", manifest("v4")], ["versions", "notes"],
  ["rollback", "notes", 9], ["rollback", "notes", 0], ["rollback", "notes", 1.25],
  ["rollback", "notes", 9007199254740992], ["rollback", "notes", "1"],
  ["rollback", "notes", null], ["rollback", "nope", 1],
  ["open", false], ["get", "notes"], ["remove", "notes"], ["get", "notes"],
  ["versions", "notes"], ["remove", "notes"], ["create", manifest("Reinstalled")], ["list"],
];

const invalid: Step[] = [
  ["create", { ...full, z: 0, "10": 0, "2": 0, schema: "1", id: "עברית", name: " ",
    description: false, permission: true, autostart: 0, hotkey: "Shift+Ctrl+A",
    pages: null, tools: {}, artifacts: "בדיקה" }],
  ["create", { ...full,
    pages: [null, { id: "P", title: false, entry: "../index", extra: true },
      { id: "same", title: "א", entry: "C:root" }, { id: "same", title: "ב", entry: "dir\\file" }],
    tools: [false, { name: "0", description: "", permission: 1, extra: true },
      { name: "same", description: "כלי", permission: "system" },
      { name: "same", description: "כלי", permission: "network" }],
    artifacts: [[], { id: "X", path: "/abs", version: "1", sha256: "A".repeat(64), extra: 1 },
      { id: "same", path: "a//b", version: 0 }, { id: "same", path: "a/./b", version: 1.5 }] }],
  ["create", { ...full, name: "😀".repeat(41), description: "א".repeat(501), hotkey: "Alt+F25",
    pages: Array.from({ length: 21 }, (_, i) => ({ id: `p${i}`, title: "א", entry: "x" })),
    tools: Array.from({ length: 51 }, (_, i) => ({ name: `t${i}`, description: "א", permission: "files" })),
    artifacts: Array.from({ length: 101 }, (_, i) => ({ id: `a${i}`, path: "x", version: 1 })) }],
  ["create", { ...manifest("Blank description", "clean"), description: "\uFEFF ", hotkey: "Alt+Space" }],
  ["create", { ...manifest("Anchors"), id: "app\n", hotkey: "Ctrl+Enter\n" }],
  ["list"],
];

async function run(s: MiniAppStore, step: Step, file: string): Promise<unknown> {
  switch (step[0]) {
    case "create":
    case "newVersion": return s[step[0]](step[1]);
    case "get":
    case "versions":
    case "remove": return s[step[0]](step[1]) ?? null;
    case "rollback": return s.rollback(step[1], step[2] as number);
    case "list": return s.list();
    case "seed": await writeFile(file, step[1], "utf8"); return null;
    case "snapshot": return readFile(file, "utf8");
    case "open": return null;
  }
}

test("mini-app store matches the Rust golden", async (t) => {
  let now = 100;
  t.mock.method(Date, "now", () => now);
  const scratch = join(process.cwd(), ".kesher-tmp");
  await mkdir(scratch, { recursive: true });
  const cases = [];
  const scenarios: Array<[boolean, Step[]]> = [
    [false, lifecycle],
    [true, [...invalid, ...lifecycle, ["snapshot"]]],
    [true, [
      ["create", manifest("Before restart")], ["newVersion", manifest("After restart")],
      ["open", false], ["get", "notes"], ["snapshot"],
      ["seed", '{"apps":false}'], ["create", manifest("Timer", "timer")], ["list"], ["snapshot"],
      ["seed", '{"apps":[null]}'], ["create", manifest("Timer", "timer")], ["list"], ["snapshot"],
      ["seed", '{"apps":[{"id":"notes","currentVersion":1,"versions":[{"version":1,"manifest":{"name":"עברית"}}]}]}'],
      ["get", "notes"], ["versions", "notes"], ["rollback", "notes", 1], ["snapshot"],
      ["seed", '{"apps":[{"id":"notes","versions":{}}]}'],
      ["get", "notes"], ["versions", "notes"], ["rollback", "notes", 1], ["snapshot"],
      ["seed", ""], ["list"], ["snapshot"],
      ["seed", "{ broken"], ["create", manifest("Timer", "timer")], ["list"], ["snapshot"],
      ["seed", '{"apps":[],}'], ["list"],
      ["seed", '{"apps":[1 2]}'], ["list"],
      ["seed", '{"apps":[tru]}'], ["list"],
      ["seed", '{"apps":[1e]}'], ["list"],
      ["seed", '{"apps":["עברית\\u30XX"]}'], ["list"],
      ["seed", '{"apps":[]} trailing'], ["list"],
    ]],
  ];
  for (const [forceJson, steps] of scenarios) {
    const dir = await mkdtemp(join(scratch, "mini-app-store-"));
    const file = join(dir, "mini-apps.json");
    let store: MiniAppStore | undefined;
    const results = [];
    try {
      store = await openMiniAppStore(dir, { forceJson });
      for (const [i, step] of steps.entries()) {
        now = 100 + Math.floor(i / 2);
        try {
          if (step[0] === "open") {
            store.close();
            store = await openMiniAppStore(dir, { forceJson: step[1] });
          }
          results.push({ ok: await run(store, step, file) });
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          results.push({ error: error.message });
        }
      }
    } finally {
      store?.close();
      await rm(dir, { recursive: true, force: true });
    }
    cases.push({ forceJson, steps, results });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("mini_app_store", cases);
  assert.deepEqual(readGolden("mini_app_store").map((value: unknown) => JSON.stringify(value)),
    cases.map((value) => JSON.stringify(value)));
});
