import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { exposureAreaOf, type PhoneModelUse } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { askPhoneUse, phoneModelUseTools, phoneUseReport, phoneUseText, readPhoneUse, PHONE_USE_WAIT_MS } from "./phone-model-use.js";

type Step =
  | { op: "wait" | "read" | "tools" }
  | { op: "ask"; use: PhoneModelUse; now: number }
  | { op: "report"; body: unknown; now: number; ack?: true }
  | { op: "text"; now: number }
  | { op: "tool"; index: number; input: unknown; now: number }
  | { op: "race"; now: number };

const cases: { name: string; initial?: string; steps: Step[] }[] = [
  { name: "missing, lifetime, tool specs and empty status", steps: [
    { op: "wait" }, { op: "read" }, { op: "text", now: 0 }, { op: "tools" },
    { op: "tool", index: 0, input: null, now: 0 },
  ] },
  { name: "deliver, acknowledge once and offer to another phone", steps: [
    { op: "ask", use: "always", now: 1000 },
    { op: "report", body: { use: "offline", ready: true }, now: 2000 },
    { op: "text", now: 2000 },
    { op: "report", body: { use: "always", ready: true }, ack: true, now: 3000 },
    { op: "text", now: 3000 },
    { op: "report", body: { use: "always", ready: true }, ack: true, now: 3100 },
    { op: "report", body: { use: "offline", seen: "אחר", ready: 1 }, now: 3200 },
  ] },
  { name: "later change wins, including when kept ages out", steps: [
    { op: "ask", use: "off", now: 1000 },
    { op: "report", body: { use: "always", changedAgoMs: 500 }, now: 5000 },
    { op: "text", now: 5000 },
    { op: "report", body: { use: "offline", changedAgoMs: 4500 }, now: 5000 },
    { op: "report", body: { use: "offline", changedAgoMs: 4000 }, now: 5000 },
    { op: "report", body: { use: "offline", changedAgoMs: "500" }, now: 5000 },
    { op: "report", body: { use: "offline" }, now: 1000 + PHONE_USE_WAIT_MS },
    { op: "report", body: { use: "offline" }, now: 1001 + PHONE_USE_WAIT_MS },
    { op: "text", now: 1001 + PHONE_USE_WAIT_MS },
  ] },
  { name: "expiry and invalid reports", steps: [
    { op: "ask", use: "offline", now: 1000 },
    { op: "text", now: 1000 + PHONE_USE_WAIT_MS },
    { op: "text", now: 1001 + PHONE_USE_WAIT_MS },
    { op: "report", body: { use: "sometimes" }, now: 2000 },
    { op: "report", body: { use: ["off"] }, now: 2000 },
    { op: "report", body: null, now: 2000 },
    { op: "report", body: "תמיד", now: 2000 },
    { op: "report", body: [], now: 2000 },
  ] },
  { name: "tools validate input and use the clock", steps: [
    { op: "report", body: { use: "off", ready: false }, now: 1709210096789 },
    { op: "tool", index: 0, input: {}, now: 1709210096790 },
    { op: "tool", index: 1, input: { use: "כבוי" }, now: 1709210096790 },
    { op: "tool", index: 1, input: {}, now: 1709210096790 },
    { op: "tool", index: 1, input: null, now: 1709210096790 },
    { op: "tool", index: 1, input: { use: "offline" }, now: 1709210096790 },
    { op: "tool", index: 1, input: { use: "always" }, now: 1709210096791 },
    { op: "tool", index: 0, input: {}, now: 1709210096791 + PHONE_USE_WAIT_MS + 1 },
  ] },
  { name: "malformed file", initial: "{", steps: [{ op: "read" }, { op: "ask", use: "off", now: 0 }] },
  { name: "primitive file", initial: '"עברית"', steps: [{ op: "read" }, { op: "report", body: { use: "off" }, now: 0 }] },
  { name: "array file", initial: '["עברית",null]', steps: [
    { op: "read" }, { op: "report", body: { use: "off" }, now: 0 }, { op: "ask", use: "off", now: 0 },
  ] },
  { name: "JSON property order and repeated keys", initial: '{"א":1.0,"11":0,"2":-0,"א":2e0}', steps: [
    { op: "read" }, { op: "ask", use: "off", now: 0 },
  ] },
  { name: "preserve file fields, coerce stored time and keep first applied time",
    initial: '{"תוספת":"עברית","wanted":{"id":"בקשה","use":"offline","at":"1000","applied":null}}',
    steps: [
      { op: "report", body: { use: "always", ready: true }, now: 2000 },
      { op: "report", body: { use: "offline", seen: "בקשה" }, now: 2001 },
      { op: "report", body: { use: "offline", seen: "בקשה" }, now: 2002 },
      { op: "ask", use: "off", now: 2003 },
    ] },
  { name: "missing id compares as undefined", initial: '{"wanted":{"use":"off","at":0,"applied":0}}', steps: [
    { op: "text", now: 0 },
    { op: "report", body: { use: "off", seen: null }, now: 1 },
    { op: "report", body: { use: "off" }, now: 2 },
    { op: "text", now: 2 },
  ] },
  { name: "date before epoch and invalid stored date", initial: '{"report":{"use":"off"}}', steps: [
    { op: "text", now: 0 },
    { op: "report", body: { use: "always", ready: true }, now: -1 },
    { op: "text", now: 0 },
    { op: "report", body: { use: "always" }, now: 253402300800000 },
    { op: "text", now: 253402300800000 },
  ] },
  { name: "concurrent requests and reports", steps: [{ op: "race", now: 1000 }] },
];

test("phone model use matches the Rust golden cases", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const temporary = join(process.cwd(), ".kesher-tmp");
  await mkdir(temporary, { recursive: true });
  const rows = [];
  for (const entry of cases) {
    const root = await mkdtemp(join(temporary, "phone-model-use-"));
    const path = join(root, "phone-model-use.json");
    try {
      if (entry.initial !== undefined) await writeFile(path, entry.initial, "utf8");
      const tools = phoneModelUseTools(root);
      const ids = new Map<string, string>();
      const rememberId = async () => {
        const id = (await readPhoneUse(root)).wanted?.id;
        assert.match(id ?? "", /^[0-9a-f]{8}-[0-9a-f]{3}$/);
        assert.ok(id);
        ids.set(id, ids.size.toString(16).padStart(8, "0") + "-abc");
        return id;
      };
      const normalize = <T extends { wanted?: { id: string } }>(result: T): T => {
        const id = result.wanted && ids.get(result.wanted.id);
        return id ? { ...result, wanted: { ...result.wanted, id } } : result;
      };
      const outputs = [];
      let lastId: string | undefined;
      for (const step of entry.steps) {
        if ("now" in step) now = step.now;
        let result: unknown = null;
        try {
          switch (step.op) {
            case "wait": result = PHONE_USE_WAIT_MS; break;
            case "read": result = normalize(await readPhoneUse(root)); break;
            case "ask":
              await askPhoneUse(root, step.use, now);
              lastId = await rememberId();
              break;
            case "report": {
              const body = step.ack ? { ...(step.body as object), seen: lastId } : step.body;
              const reply = await phoneUseReport(root, body, now);
              result = reply === undefined ? null : normalize(reply);
              break;
            }
            case "text": result = phoneUseText(await readPhoneUse(root), now); break;
            case "tools":
              assert.deepEqual(tools.map(({ spec }) => exposureAreaOf(spec.name)), ["remote", "remote"]);
              result = tools.map(({ risk, spec }) => ({ risk, spec }));
              break;
            case "tool": {
              const tool = tools[step.index];
              assert.ok(tool);
              result = await tool.run(step.input as Record<string, unknown>, {
                signal: new AbortController().signal,
                recordChange() { assert.fail("phone tools do not use workspace undo"); },
              });
              if (step.index === 1) lastId = await rememberId();
              break;
            }
            case "race":
              for (let i = 0; i < 20; i++) {
                const use = i % 2 ? "off" : "always";
                await Promise.all([
                  askPhoneUse(root, use, now + i),
                  phoneUseReport(root, { use: "offline" }, now + i),
                  phoneUseReport(root, { use: "offline" }, now + i),
                ]);
                const state = await readPhoneUse(root);
                assert.equal(state.wanted?.at, now + i);
                assert.equal(state.wanted?.use, use);
                assert.equal(state.report?.at, now + i);
                lastId = await rememberId();
              }
              break;
          }
        } catch (error) {
          if (!(error instanceof TypeError || error instanceof RangeError || (error instanceof Error && error.message === "use must be offline, always or off."))) {
            throw error;
          }
          result = { error: error.message };
        }
        outputs.push({ result, state: normalize(await readPhoneUse(root)) });
      }
      rows.push({ ...entry, outputs });
    } finally {
      await rm(path, { force: true });
      await rmdir(root);
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("phone_model_use", rows);
  assert.deepEqual(readGolden("phone_model_use").map((row: unknown) => JSON.stringify(row)), rows.map((row) => JSON.stringify(row)));
});
