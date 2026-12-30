import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { OFFER_MARK, browserFindTool, computerFindTool, matchSnapshot, missingText, snapshotElements } from "./vision-find-tools.js";
import type { Grounding, VisionMissing } from "./vision-service.js";

const ctx = { signal: new AbortController().signal } as Parameters<ReturnType<typeof computerFindTool>["run"]>[1];
const missing = { installId: "sample-vision", name: "מודל לדוגמה", sizeGb: 3.25, where: "sample models" };
const tree = '- heading "Shop"\n  - button "Search" [ref=e1]\n  - link "Help" [ref=e2]\n  - button [ref=e3]';
const edges = [
  '\uFEFF- button "שמור" [ref=e4]',
  '  - menu_item "Save changes" [ref=e9]',
  '  - button "Say \\"hi\\" \\\\ bye" [ref=e6] [ref=e7]',
  '  - button "" [ref=e8]',
  '  - button "Invalid ref" [ref=e١]',
  '  - כפתור "Invalid role" [ref=e10]',
  '\u0085- button "Invalid space" [ref=e11]',
  '  - button "Line\u2028separator" [ref=e12]',
  '  - button "Blocked"\r[ref=e13]',
  '  - link "Save" [ref=e14]',
  '  - link "Save" [ref=e15]\r',
].join("\n");

type Kind = "computer" | "browser";
type Path = "tree" | "vision" | "low" | "none" | "missing" | "fallback" | "off" | "crop-error" | "empty-crop" | "shot-error" | "ground-error";

/** Runs a tool with deterministic accessibility, screenshot, model and crop callbacks. */
async function runTool(kind: Kind, path: Path, input: Record<string, unknown>) {
  const calls: unknown[][] = [];
  const vision: Grounding | undefined = path === "fallback" ? undefined : {
    model: () => {
      calls.push(["model"]);
      return path === "missing" ? undefined : { id: "sample" } as NonNullable<ReturnType<Grounding["model"]>>;
    },
    missing: () => {
      calls.push(["missing"]);
      return missing;
    },
    ground: async ({ width, height, png, query, signal }) => {
      calls.push(["ground", width, height, png.toString(), query, signal === ctx.signal]);
      if (path === "ground-error") throw new Error("Vision failed.");
      if (path === "none") return { found: false, why: "No suitable control.", model: "sample", ms: 100 };
      return {
        found: true, x: width / 2, y: height / 2, model: "sample",
        ms: path === "low" ? 250 : 100,
        ...(path === "crop-error" ? {} : { confidence: path === "low" ? 0.31 : 0.9 }),
      };
    },
  };
  const shoot = (width: number, height: number) => {
    if (path === "shot-error") throw new Error("Screenshot failed.");
    return { png: Buffer.from("sample png"), width, height };
  };
  const crop = (x: number, y: number) => {
    if (path === "crop-error") throw new Error("Crop failed.");
    return Buffer.from(path === "empty-crop" ? "" : "crop " + x + "," + y);
  };
  const tool = kind === "computer" ? computerFindTool({
    gate: () => {
      calls.push(["gate"]);
      if (path === "off") throw new Error("Computer control is off.");
    },
    treeMatch: async (query, signal) => {
      calls.push(["tree", query, signal === ctx.signal]);
      if (path === "vision") throw new Error("Tree failed.");
      return path === "tree" ? { x: 10, y: 20, label: 'Button "Save"', ref: "u3" } : undefined;
    },
    shoot: async () => {
      calls.push(["shoot"]);
      return shoot(1000, 600);
    },
    around: async (x, y) => {
      calls.push(["around", x, y]);
      return crop(x, y);
    },
    record: (action, ok, note) => {
      // JSON readers may replace lone surrogates, so compare code units for split pairs.
      const logged = action.isWellFormed() ? action : action.split("").map((unit) => unit.charCodeAt(0));
      calls.push(["record", logged, ok, note ?? null]);
    },
    vision: () => (calls.push(["vision"]), vision),
  }) : browserFindTool({
    tabArg: { tabId: { type: "number" }, browser: { type: "string" } },
    vision: () => (calls.push(["vision"]), vision),
    snapshotMatch: async (args, query, signal) => {
      calls.push(["snapshot", args, query, signal === ctx.signal]);
      if (path === "crop-error") throw new Error("Snapshot failed.");
      return matchSnapshot(tree, query);
    },
    shot: async (args, signal) => {
      calls.push(["shot", args, signal === ctx.signal]);
      return shoot(800, 400);
    },
    ...(path === "vision" ? {} : {
      around: async (args: Record<string, unknown>, x: number, y: number, signal?: AbortSignal) => {
        calls.push(["around", args, x, y, signal === ctx.signal]);
        return crop(x, y);
      },
    }),
  });
  const definition = { risk: tool.risk, spec: tool.spec };
  try {
    return { definition, calls, result: await tool.run(input, ctx) };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { definition, calls, error: error.message };
  }
}

test("vision find tools identity", async () => {
  const cases: unknown[] = [];
  for (const id of ["", "sample-vision", "התקנה"]) {
    cases.push({ op: "offer", id, expected: OFFER_MARK(id) });
  }
  for (const model of [missing, { installId: "", name: "", sizeGb: 0, where: "" }] satisfies VisionMissing[]) {
    cases.push({ op: "missing", model, expected: missingText(model) });
  }
  for (const snapshot of [tree, edges, ""]) {
    cases.push({ op: "elements", tree: snapshot, expected: snapshotElements(snapshot) });
  }
  for (const [snapshot, query] of [[tree, "the search button"], [tree, "the red heart icon"], [edges, "שמור"], [edges, "Save"], [edges, "the button"], [edges, ""], ["", "Save"]] as const) {
    cases.push({ op: "match", tree: snapshot, query, expected: matchSnapshot(snapshot, query) ?? null });
  }
  const runs: [Kind, Path, Record<string, unknown>][] = [
    ["computer", "tree", { query: "  the Save button  " }],
    ["computer", "vision", { query: "the play icon" }],
    ["computer", "none", { query: "הכפתור הכחול" }],
    ["computer", "missing", { query: "the play icon" }],
    ["computer", "fallback", { query: "Save" }],
    ["computer", "off", {}],
    ["computer", "tree", { query: "\uFEFF\t " }],
    ["computer", "tree", { query: 12 }],
    ["computer", "tree", { query: "a".repeat(59) + "🪁 סוף" }],
    ["computer", "shot-error", { query: "Save" }],
    ["computer", "ground-error", { query: "Save" }],
    ["browser", "tree", { query: "Search", tabId: 4, browser: "sample" }],
    ["browser", "vision", { query: "the red heart icon" }],
    ["browser", "low", { query: "the red heart icon", tabId: 4 }],
    ["browser", "none", { query: "the red heart icon" }],
    ["browser", "missing", { query: "the red heart icon" }],
    ["browser", "crop-error", { query: [null, true, 3, "לב"] }],
    ["browser", "empty-crop", { query: { example: 1 } }],
    ["browser", "vision", { query: null }],
    ["browser", "vision", { query: { toString: 1 } }],
  ];
  for (const [kind, path, input] of runs) {
    cases.push({ op: "run", kind, path, input, expected: await runTool(kind, path, input) });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("vision_find_tools", cases);
  assert.deepEqual(readGolden("vision_find_tools").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
