import assert from "node:assert/strict";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { relative, sep } from "node:path";
import { test } from "node:test";
import { cleanLog, describeRun, judgeRun, runBlueprintTest, TEST_BRIDGE, type TestLine, type TestRun } from "./blueprint-test.js";
import { connectUnityAssistant } from "./unity-assistant.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const path = "/Game/BP_Door.BP_Door";
const png = "MadeUp\\saved\\kesherai\\TEST-RUN.PNG";
const picture = Buffer.from("89504e470d0a1a0a", "hex");
const url = "http://127.0.0.1:7420/mcp";
const log: TestLine[] = [
  { kind: "log", category: "LogRenderer", text: "noise" },
  ...Array.from({ length: 3 }, () => ({ kind: "log" as const, category: "LogBlueprintUserMessages", text: "[BP_Door_C_0] Hello" })),
  { kind: "error", category: "LogScript", text: "Accessed None trying to read property Door" },
];
const none: TestRun = { played: false, compile: [], log: [], seconds: 0 };
const played: TestRun = { played: true, compile: [], log: cleanLog(log), seconds: 6, placed: "BP_Door_C_0" };

async function result(run: () => unknown) {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

test("blueprint tests and Unity Assistant match the Rust fixture", async (t) => {
  const cases: unknown[] = [{ op: "version", output: TEST_BRIDGE }];
  const cleaned: Array<{ lines: unknown; max?: number }> = [
    { lines: log },
    { lines: [] },
    { lines: log, max: 2 },
    { lines: log, max: 0 },
    { lines: [
      { kind: "error", category: "LogHAL", text: "ignore" },
      { kind: "error", category: "LogTemp", text: " \uFEFF שלום\r\n\t עולם  " },
      { kind: "log", category: "LogRenderer\n", text: "kept" },
      { kind: "log", category: "test", text: "א".repeat(401) },
      { kind: "log", category: "test", text: "א".repeat(401) },
    ] },
    { lines: [{ kind: "log", category: "", text: 42 }] },
    { lines: [{ kind: ["error"], category: "LogTemp", text: "not an error" }] },
    { lines: {} },
    { lines: "" },
  ];
  for (const input of cleaned) {
    cases.push({ op: "clean", input, output: await result(() => cleanLog(input.lines as TestLine[], input.max)) });
  }
  const descriptions = [
    { run: played, path },
    { run: { ...none, reason: "compile errors", compile: ["Error: x"] }, path: "/Game/A.A" },
    { run: none, path: "" },
    { run: { ...played, placed: "", log: [] }, path: "", engine: "unity" as const },
    { run: { ...played, compile: ["הודעה"], log: [{ kind: "warning" as const, category: "", text: "שלום" }] }, path: "משחק.", engine: "unity" as const },
    { run: { ...played, log: {} as TestLine[] }, path },
    { run: { ...none, compile: "invalid" as unknown as string[] }, path },
  ];
  for (const input of descriptions) {
    cases.push({ op: "describe", input, output: await result(() => describeRun(input.run, input.path, input.engine)) });
  }

  let now = 0;
  let calls: unknown[][] = [];
  const date = t.mock.method(Date, "now", () => now);
  const timeout = t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    calls.push(["sleep", ms]);
    now += ms;
    run();
  });
  const yes = { started: true, compile: [] };
  const stop = { played: true, picture: png, placed: "BP_Door_C_0", seconds: 1, log: [
    { kind: "log", category: "LogBlueprintUserMessages", text: "Opened" },
  ] };
  const runs = [
    { bridge: "0.1.8", opts: { seconds: 1 }, start: yes, stop, file: true },
    { bridge: "0.1.7", start: yes },
    { bridge: "invalid", start: yes },
    { bridge: 8, start: yes },
    { bridge: "", disconnected: true, start: yes },
    { bridge: "", start: { started: false, compile: ["שגיאה"] } },
    { bridge: "0.1.9.extra", opts: { seconds: 100, place: false }, aborted: true, start: yes, stop: { played: false, picture: "other.png" } },
    { bridge: "0.2", opts: { seconds: "bad", place: 0 }, start: yes, stop },
    { bridge: "0.1.8", opts: { seconds: -2 }, aborted: true, start: yes, stop: { played: true, picture: png } },
    { bridge: "0.1.8", opts: { seconds: "1.5" }, start: yes, stop: { played: true, seconds: 1.5, picture: "/Saved/KesherAI/test-run.png/readme" } },
    { bridge: "0.1.8", aborted: true, start: yes, stop: { played: true, log: {} } },
    { bridge: "0.1.8", aborted: true, start: yes, stop: { played: true, picture: png + "\n" } },
    { bridge: "0.1.8", aborted: true, start: yes, failure: "status" },
    { bridge: "0.1.8", aborted: true, start: yes, failure: "play" },
    { bridge: "0.1.8", aborted: true, start: yes, failure: "play_stop" },
  ];
  const readPicture = t.mock.method(files, "readFile", async (name: string) => {
    calls.push(["picture", name]);
    if (name === png && hasPicture) return picture;
    throw new Error("missing");
  });
  let hasPicture = false;
  syncBuiltinESMExports();
  try {
    for (const input of runs) {
      now = 0;
      calls = [];
      hasPicture = input.file === true;
      const bridge = {
        get connected() {
          calls.push(["connected"]);
          return !input.disconnected;
        },
        async status() {
          calls.push(["status"]);
          if (input.failure === "status") throw new Error("example failure");
          return { editor: { bridge: input.bridge } };
        },
        async request(command: string, args: unknown, ms: number) {
          calls.push([command, args, ms]);
          if (input.failure === command) throw new Error("example failure");
          return command === "play" ? input.start : input.stop;
        },
      };
      const output = await result(async () => {
        const run = await runBlueprintTest(bridge as unknown as Parameters<typeof runBlueprintTest>[0], path, {
          ...input.opts as { seconds?: number; place?: boolean },
          signal: input.aborted ? AbortSignal.abort() : new AbortController().signal,
        });
        const { picture, ...report } = run;
        return { report, picture: picture?.toString("base64") ?? null };
      });
      cases.push({ op: "run", input: { ...input, path }, output, calls });
    }
  } finally {
    readPicture.mock.restore();
    timeout.mock.restore();
    date.mock.restore();
    syncBuiltinESMExports();
  }

  const node = (id: string, title: string, pins: unknown[]) => ({ id, title, pins, x: 0, y: 0, class: "Example" });
  const graph = { name: "דלת", graphs: [
    { name: "Event Graph", nodes: [
      node("a", "Event BeginPlay", [{ name: "then", dir: "out", type: "exec", links: ["b:exec"] }]),
      node("b", "Print String", [{ name: "exec", dir: "in", type: "exec" }, { name: "In String", dir: "in", type: "string", default: "שלום" }]),
    ] },
    { name: "Empty", nodes: [] },
    { name: "Flow", nodes: [
      node("entry", "Event Tick", [
        { name: "OutputDelegate", dir: "out", type: "delegate" },
        { name: "then", dir: "out", type: "exec", links: ["branch:in"] },
      ]),
      node("branch", "Branch", [
        { name: "in", dir: "in", type: "exec" },
        { name: "Condition", dir: "in", type: "bool", default: "false" },
        { name: "then", dir: "out", type: "exec", links: ["print:in"] },
        { name: "else", dir: "out", type: "exec", links: ["branch:in"] },
      ]),
      node("print", "Print Text", [
        { name: "in", dir: "in", type: "exec" },
        { name: "Message", dir: "in", type: "text" },
      ]),
      node("get", "Get Message", [
        { name: "Initial Text", dir: "in", type: "text", default: "אור" },
        { name: "Return Value", dir: "out", type: "text", links: ["print:Message"] },
        { name: "Found", dir: "out", type: "bool" },
      ]),
      node("loose", "Unwired", [{ name: "in", dir: "in", type: "exec" }]),
    ] },
  ] };
  const judgments = [
    { graph, run: played, goal: "הדלת נפתחת", lang: "he", engine: "unity" as const, image: true, aborted: true },
    { graph: { name: "", graphs: [] }, run: none, goal: "", lang: "", image: false, aborted: false },
    { graph: { name: "", graphs: [{ name: "א".repeat(6000), nodes: [] }] }, run: none, goal: "", lang: "en", image: false, aborted: false },
    { graph: { name: "", graphs: [{ name: "", nodes: false as unknown as unknown[] }] }, run: none, goal: "", lang: "en", image: false, aborted: false },
  ];
  for (const input of judgments) {
    calls = [];
    const registry = { resolve(id: string) {
      calls.push(["model", id]);
      return {
        providerModelId: "example",
        provider: { id: "example", location: "local", chatWithTools(request: { messages: unknown; tools: unknown }, signal: AbortSignal) {
          calls.push(["turn", { messages: request.messages, tools: request.tools }, signal.aborted]);
          return { text: " \n עובד \t", toolCalls: [] };
        } },
      };
    } };
    const deadline = t.mock.method(AbortSignal, "timeout", (ms: number) => {
      calls.push(["timeout", ms]);
      return new AbortController().signal;
    });
    const model = "example/model";
    const output = await result(() => judgeRun(registry as unknown as Parameters<typeof judgeRun>[0], model, input.graph,
      path, { ...input.run, picture: input.image ? picture : undefined }, input.goal,
      input.aborted ? AbortSignal.abort() : new AbortController().signal, input.lang, input.engine));
    deadline.mock.restore();
    cases.push({ op: "judge", input: { ...input, model, path }, output, calls });
  }

  const projects = [
    { url, raw: JSON.stringify({ enabled: false, mcpServers: { git: { type: "stdio", command: "uvx", args: ["mcp-server-git"] } } }) },
    { url: "https://example.invalid/mcp", raw: "" },
    { url: "http://127.0.0.1:٤٢/mcp", raw: "" },
    { url: url + "\n", raw: "" },
    { url, missingAssets: true, raw: "" },
    { url, raw: "{" },
    { url, raw: "null" },
    { url, raw: "42" },
    { url, raw: "[]" },
    { url, raw: "" },
    { url },
    { url, raw: JSON.stringify({ path: "שלום", mcpServers: { kesherai: false, "אחר": { type: "http" } } }) },
    { url, raw: JSON.stringify({ path: null, mcpServers: "אב" }) },
    { url, raw: '{"mcpServers":{"named":true,"10":1.00,"2":false}}' },
    { url, project: "Folder/../UnityProject", raw: '{"mcpServers":{"other":{"name":"ישן","name":"חדש"}},"path":"old","path":null}' },
  ];
  for (const input of projects) {
    const project = input.project ?? "UnityProject";
    const localPath = (name: string) => relative(project, name).split(sep).join("/");
    calls = [];
    const exists = t.mock.method(fs, "existsSync", (name: string) => {
      calls.push(["exists", localPath(name)]);
      return !input.missingAssets;
    });
    const read = t.mock.method(files, "readFile", async (name: string, encoding: string) => {
      calls.push(["read", localPath(name), encoding]);
      if (input.raw === undefined) throw new Error("missing");
      return input.raw;
    });
    const mkdir = t.mock.method(files, "mkdir", async (name: string, options: unknown) => {
      calls.push(["mkdir", localPath(name), options]);
    });
    const write = t.mock.method(files, "writeFile", async (name: string, text: string) => {
      calls.push(["write", localPath(name), text]);
    });
    syncBuiltinESMExports();
    try {
      const output = await result(async () => (await connectUnityAssistant(project, input.url, "example")).split(sep).join("/"));
      cases.push({ op: "connect", input: { ...input, project }, output, calls });
    } finally {
      exists.mock.restore();
      read.mock.restore();
      mkdir.mock.restore();
      write.mock.restore();
      syncBuiltinESMExports();
    }
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("blueprint_test", cases);
  assert.deepEqual(readGolden("blueprint_test").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
