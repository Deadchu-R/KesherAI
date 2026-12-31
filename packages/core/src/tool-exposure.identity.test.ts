import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentTool } from "@kesher/agent";
// @ts-expect-error The shared fixture helper is JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { hideLocalDetails, needsOwnerYes, ToolExposure } from "./tool-exposure.js";

const schema = { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"], additionalProperties: false };
const catalog: Array<[string, AgentTool["risk"], ("gate" | "ask")?]> = [
  ["generate_image", "safe"], ["design_canvas_status", "read"], ["unity_blockout", "write"], ["run_command", "exec"],
  ["unity_script_eval", "exec"], ["make_3d", "safe"], ["computer_look", "read"], ["remote_capture_status", "read"],
  ["remote_capture_set", "safe"], ["remote_capture_measure", "safe"], ["design_gated", "read", "gate"],
  ["design_ask", "read", "ask"], ["design_canvas_status", "write"],
];

function tool([name, risk, condition]: (typeof catalog)[number], ready: () => Promise<void>): AgentTool {
  return {
    risk,
    spec: { name, description: "תיאור " + name + ".\nMore words.", inputSchema: schema },
    ...(condition === "gate" ? { gate: async () => ({ action: "ask" as const, reason: "Owner approval" }) } : {}),
    ...(condition === "ask" ? { askFirst: (args: Record<string, unknown>) => args.prompt === "ask" } : {}),
    ...(name === "unity_blockout" ? { preview: async (args: Record<string, unknown>) => args.prompt === "preview" ? "טיוטה HIDE" : "" } : {}),
    run: async (args) => {
      const prompt = String(args.prompt);
      if (prompt === "slow") await ready();
      if (prompt === "fail") throw new Error("שגיאה\nHIDE");
      return { output: prompt === "long" ? "א".repeat(6010) : name + ":" + prompt, assetIds: ["asset"], videoIds: ["video"], audioIds: ["audio"] };
    },
  };
}

test("R28 tool exposure matches the shared Rust fixture", async () => {
  const cases: Array<{ op: string; input: unknown[]; output: unknown }> = [];
  const record = (op: string, input: unknown[], output: unknown) => cases.push({ op, input, output: output ?? null });
  for (const text of ["", "שלום\nעולם", "hello", "מספר לדוגמה: (202) 555-0100"]) {
    record("hide", [text], hideLocalDetails(text));
  }
  for (const [name, risk, condition] of catalog) {
    const t = tool([name, risk, condition], async () => {});
    for (const args of [{}, { prompt: "ask" }, { prompt: 1 }]) {
      record("approval", [name, risk, condition ?? null, args], needsOwnerYes(t, args));
    }
  }

  mkdirSync(".kesher-tmp", { recursive: true });
  const dir = mkdtempSync(join(".kesher-tmp", "r28-"));
  const file = join(dir, "jobs.json");
  try {
    let clock = 1_000_000;
    let next = 0;
    let allowed = false;
    let off: string[] = [];
    let switches: Record<string, boolean> = {};
    let tools: AgentTool[] = [];
    let release: () => void = () => {};
    const slow = () => new Promise<void>((resolve) => { release = resolve; });
    const deps = { catalog: () => tools, switches: () => switches, allowed: () => allowed, off: () => off, now: () => clock,
      id: () => "xj-" + ++next, scrub: (text: string) => text.replaceAll("HIDE", "~"), file };
    let x = new ToolExposure(deps);
    const call = async (name: string, args: unknown) => {
      const result = await x.call(name, args, { waitMs: 0 });
      record("call", [name, args], result);
      return result.ok ? result.job.jobId : "";
    };
    const list = (area = "", query = "", name = "") => record("list", [area, query, name], x.list({ area, query, name }));
    const poll = (id: string) => record("job", [id], x.job(id));
    const status = () => record("status", [], x.status());
    const decide = (id: string, allow: boolean, minutes?: number) =>
      record("decide", [id, allow, minutes ?? null], x.decide(id, allow ? "allow" : "deny", minutes));
    const tick = (ms: number) => { clock += ms; record("tick", [ms], null); };
    const configure = (on: boolean, areas: Record<string, boolean>, disabled: string[], count = catalog.length) => {
      allowed = on;
      switches = areas;
      off = disabled;
      tools = catalog.slice(0, count).map((entry) => tool(entry, slow));
      record("configure", [allowed, switches, off, count], null);
    };
    const settle = async () => { await new Promise<void>((resolve) => setImmediate(resolve)); };

    list();
    await call("design_canvas_status", {});
    configure(true, {}, [], 6);
    list();
    await call("generate_image", { prompt: "x" });
    await call("unity_script_eval", {});
    await call("unknown", []);
    await call("design_canvas_status", []);
    await call("design_canvas_status", null);
    await call("design_canvas_status", { prompt: 3 });
    await call("design_canvas_status", { prompt: "x", extra: true });
    const done = await call("design_canvas_status", { prompt: "שלום HIDE" });
    configure(true, { engines: true, computer: true, pictures: true }, []);
    record("areas", [], x.areas());
    list("remote");
    list("", "  תיאור  ", "design_canvas_status");
    list("", "", "design_ask");

    const approved = await call("unity_blockout", { prompt: "preview" });
    decide(approved, true, 1);
    await settle();
    poll(approved);
    await call("unity_blockout", { prompt: "grant" });
    tick(60_000);
    const denied = await call("unity_blockout", { prompt: "again" });
    decide(denied, false);
    decide(denied, true);
    const computer = await call("computer_look", { prompt: "x" });
    decide(computer, true, 60);
    await settle();
    await call("computer_look", { prompt: "x" });
    await call("design_ask", { prompt: "ask" });
    await call("design_gated", { prompt: "x" });
    status();
    tick(600_001);
    poll(computer);
    status();

    const long = await call("generate_image", { prompt: "slow" });
    poll(long);
    release();
    await settle();
    record("release", [long], null);
    poll(long);
    const cancelled = await call("generate_image", { prompt: "slow" });
    record("cancel", [cancelled], x.cancel(cancelled));
    release();
    await settle();
    record("release", [cancelled], null);
    poll(cancelled);
    await call("design_canvas_status", { prompt: "fail" });
    await call("design_canvas_status", { prompt: "long" });
    configure(true, { engines: true, computer: true, pictures: true }, ["design_canvas_status"]);
    list();
    await call("design_canvas_status", { prompt: "off" });
    await call("design_canvas_status", { prompt: 3 });

    const settings = tool(["settings_change", "write"], slow);
    for (const prompt of ["א", "א", "ב"]) {
      record("ask", [prompt], x.askOwner(settings, { prompt }, "הגדרות"));
    }
    record("withdraw", [], x.withdraw("settings_change"));
    const waiting: string[] = [];
    for (let i = 0; i < 21; i++) waiting.push(await call("unity_blockout", { prompt: "cap" }));
    const running = await call("generate_image", { prompt: "slow" });
    await x.flush();
    x = new ToolExposure(deps);
    record("restart", [], null);
    poll(done);
    poll(running);
    poll(waiting[0]!);
    decide(waiting[0]!, true);
    tick(3_600_001);
    poll(done);
    status();
  } finally {
    try { unlinkSync(file); } finally { rmdirSync(dir); }
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tool_exposure", cases);
  assert.deepEqual(readGolden("tool_exposure").map((line: unknown) => JSON.stringify(line)), cases.map((line) => JSON.stringify(line)));
});
