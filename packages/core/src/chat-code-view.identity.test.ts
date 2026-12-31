import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { AssetStore } from "./assets.js";
import { buildChatCodeView, CHAT_CODE_ROWS, CODE_AGENT_LETTERS, checkChatCodeFields, validChatPath } from "./chat-code-view.js";
import { isButtonTool, quickActionNames, quickActionProblem, quickTool, type QuickServices } from "./chat-quick-actions.js";

const NOW = 1_000_000_000_000;
const WEEK = 7 * 86_400_000;
const ID = "01234567-1234-1234-1234-0123456789ab";
const MADE = "11111111-2222-3333-4444-555555555555";
const png = Buffer.from([1, 2, 3]);

const task = (over: Record<string, unknown> = {}) => ({
  id: "waiting", title: "עדכון תווית", goal: "Change the label.", executor: "auto", kind: "code",
  risk: "low", base: "origin/main", allowedPaths: ["src/ui/title.ts"], forbiddenPaths: [],
  check: "", maxMinutes: 20, maxFiles: 1, status: "waiting", runBy: "claude", addedAt: NOW - 1000, ...over,
}) as InboxTaskView;

const view = (tasks: InboxTaskView[], over: Partial<Parameters<typeof buildChatCodeView>[0]> = {}) => ({
  tasks, seen: {}, on: true, used: 2, dailyCap: 60, now: NOW, ...over,
});

const pictureTool = async (input: {
  name: string; available: boolean; ready: boolean; mime?: string; args: Record<string, unknown>;
}) => {
  const calls: unknown[] = [];
  const assets = {
    async get(id: string) {
      calls.push(["get", id]);
      if (id === ID && input.mime) return { asset: { id, mimeType: input.mime }, data: png };
      return undefined;
    },
    async save(bytes: Buffer, mimeType: string, options: unknown) {
      calls.push(["save", [...bytes], mimeType, options]);
      return { id: MADE };
    },
  } as unknown as AssetStore;
  const signal = new AbortController().signal;
  const services: QuickServices = input.available ? {
    upscale: async (data, passedSignal) => {
      assert.equal(passedSignal, signal);
      calls.push(["upscale", [...data]]);
      return Buffer.concat([data, data]);
    },
    upscaleReady: async () => input.ready,
    removeBackground: async (data) => {
      calls.push(["remove", [...data]]);
      return Buffer.from([4, 5, 6]);
    },
    removeBackgroundReady: () => input.ready,
  } : {};
  const tool = quickTool(input.name, assets, services);
  if (!tool) return null;
  const declaration = { risk: tool.risk, spec: tool.spec };
  const ctx = {
    signal,
    recordChange: () => undefined,
    jobProgress: ({ phase }: { phase: string }) => calls.push(["progress", phase]),
  };
  try {
    const result = await tool.run(input.args, ctx);
    return { ...declaration, result, calls };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { ...declaration, error: error.message, calls };
  }
};

test("R47 chat code view and quick actions match the Rust golden fixture", async () => {
  const cases: { fn: string; in: unknown; out: unknown }[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
  add("CODE_AGENT_LETTERS", null, CODE_AGENT_LETTERS);
  add("CHAT_CODE_ROWS", null, CHAT_CODE_ROWS);

  const gemini = { runBy: "gemini-chat", chat: { tries: 0, was: "claude" } };
  const checks = [{ name: "lint", ok: true, note: "" }, { name: "tests", ok: false, note: "" }];
  for (const input of [
    view([], { on: false, blocked: "המכסה נוצלה" }),
    view([
      task(),
      task({ id: "high", risk: "high" }),
      task({ id: "research", kind: "research", ...gemini }),
      task({ id: "elsewhere", base: "origin/other" }),
      task({ id: "private", goal: "טיפול בפרטיות" }),
      task({ ...gemini, id: "reserved", chat: { ...gemini.chat, agent: "F" }, branch: "gem/r-test" }),
      task({ ...gemini, id: "diff", status: "running", startedAt: NOW }),
      task({ ...gemini, id: "checks", status: "running", checks }),
      task({ ...gemini, id: "pushed", status: "done", pushed: true, endedAt: NOW - WEEK }),
      task({ ...gemini, id: "old", status: "done", pushed: true, endedAt: NOW - WEEK - 1 }),
      task({ id: "untouched", status: "done", pushed: true }),
      task({ ...gemini, id: "refused", chat: { ...gemini.chat, tries: 1, reason: "נא לעדכן" } }),
      task({ ...gemini, id: "failed", status: "partial", title: "א".repeat(201), note: "ב".repeat(301) }),
    ], { seen: {
      F: { event: "leased", at: NOW - 5, id: "reserved-r2", until: NOW + 100 },
      E: { event: "idle", at: NOW - 10 },
      A: { event: "idle", at: 0 },
      Z: { event: "idle", at: NOW },
    } }),
    view(Array.from({ length: 42 }, (_, i) => task({
      id: "row-" + i, addedAt: NOW + (i % 3),
    }))),
  ]) add("buildChatCodeView", input, buildChatCodeView(input));

  for (const path of [
    "a/b.ts", "apps/web/**", "a_b-c@1+2.ts", "", "..", "a/../b", "/a", "C:/a", "a b",
    ".git/config", "a/.GIT/config", "a//b", "a/./b", "a/", "a\\b", "~/x", "עברית.ts", "x\n",
    "x".repeat(120), "x".repeat(121),
  ]) add("validChatPath", path, validChatPath(path));

  const fields = { title: "תווית", goal: "עדכון", check: "pnpm -s typecheck", paths: ["src/ui/title.ts"], maxFiles: 2, risk: "low" };
  for (const over of [
    {}, { risk: "high" }, { maxFiles: 9 }, { paths: [] }, { paths: ["../x"] },
    { paths: ["/outside"] }, { paths: ["apps/hub/src/mcp.ts"] }, { paths: ["packages/core/src/auth.ts"] },
    { title: " \uFEFF" }, { goal: "" }, { check: "echo \x60x\x60" }, { check: "echo\u0085x" },
    { goal: "Update the connector text" }, { goal: "טיפול בפרטיות" }, { paths: ["עברית.ts"] },
  ]) {
    const input = { ...fields, ...over };
    add("checkChatCodeFields", input, checkChatCodeFields(input));
  }

  for (const name of ["upscale_image", "remove_background", "generate_image", ""]) {
    add("isButtonTool", name, isButtonTool(name));
  }
  const sessionTools = ["read_file", "transcribe_audio", "generate_image", "make_pbr_texture", "unity_create_pbr_material", "unity_import_sprite", "generate_image"];
  for (const [upscale, removeBackground, list] of [
    [false, false, sessionTools], [true, true, []], [false, true, sessionTools], [true, false, sessionTools],
  ] as const) {
    const input = { list, upscale, removeBackground };
    const services: QuickServices = {};
    if (upscale) services.upscale = async (b) => b;
    if (removeBackground) services.removeBackground = async (b) => b;
    add("quickActionNames", input, quickActionNames(list, services));
  }

  const maps = { albedo: ID, normal: ID };
  for (const [name, args] of [
    ["run_command", null], ["generate_image", []], ["generate_image", null], ["generate_image", 3],
    ["generate_image", { prompt: "a cat" }], ["generate_image", { prompt: "שלום" }],
    ["generate_image", { prompt: "א".repeat(7987) }], ["generate_image", { prompt: "א".repeat(7988) }],
    ["generate_image", { prompt: "😀".repeat(4000) }], ["generate_image", { prompt: "\uFEFF " }],
    ["generate_image", { prompt: 3 }], ["make_pbr_texture", { prompt: "metal", count: 4 }],
    ["make_pbr_texture", { prompt: " " }], ["transcribe_audio", {}],
    ["upscale_image", { asset: ID }], ["upscale_image", { asset: "../picture" }],
    ["remove_background", { asset: ID.toUpperCase() }], ["remove_background", { asset: ID + "\n" }],
    ["unity_import_sprite", { file: ID }], ["unity_import_sprite", { file: "C:/picture.png" }],
    ["unity_create_pbr_material", { maps, apply_to: ["selection"] }],
    ["unity_create_pbr_material", { maps }], ["unity_create_pbr_material", { maps: {} }],
    ["unity_create_pbr_material", { maps: [ID] }], ["unity_create_pbr_material", { maps: { albedo: 2 } }],
    ["unity_create_pbr_material", { maps, apply_to: ["object"] }],
    ["unity_create_pbr_material", { maps, apply_to: null }],
  ] as const) add("quickActionProblem", { name, args }, quickActionProblem(name, args) ?? null);

  for (const input of [
    { name: "unknown", available: true, ready: true, args: {} },
    { name: "remove_background", available: false, ready: false, args: {} },
    { name: "upscale_image", available: true, ready: false, args: {} },
    { name: "remove_background", available: true, ready: false, args: {} },
    { name: "upscale_image", available: true, ready: true, args: { asset: ID } },
    { name: "remove_background", available: true, ready: true, mime: "text/plain", args: { asset: ID } },
    { name: "upscale_image", available: true, ready: true, mime: "image/jpeg", args: { asset: ID } },
    { name: "upscale_image", available: true, ready: true, mime: "image/png", args: { asset: ID } },
    { name: "remove_background", available: true, ready: true, mime: "image/jpeg", args: { asset: ID } },
    { name: "remove_background", available: true, ready: true, mime: "image/png", args: { asset: [1, "א"] } },
  ]) add("quickTool", input, await pictureTool(input));

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_code_view", cases);
  assert.deepEqual(readGolden("chat_code_view").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
