import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedReason, parseScreen, PhoneRunner, type PhoneDriver, type ScreenNode } from "./gemini-phone.js";

const node = (o: Partial<ScreenNode>): ScreenNode => ({ text: "", desc: "", clickable: false, editable: false, x: 1, y: 1, ...o });
const LONG = "A competitor does this and that. ".repeat(12);

function fake(screens: ScreenNode[][]): PhoneDriver & { typed: string[]; taps: number } {
  let i = 0;
  const d = {
    typed: [] as string[],
    taps: 0,
    launch: async () => undefined,
    screen: async () => screens[Math.min(i++, screens.length - 1)] ?? [],
    tap: async () => void d.taps++,
    type: async (t: string) => void d.typed.push(t),
    scrollDown: async () => undefined,
  };
  return d;
}

test("parseScreen reads text, description and the message box", () => {
  const xml = '<hierarchy><node class="android.widget.EditText" text="" content-desc="" clickable="true" bounds="[0,100][200,300]"/><node class="android.view.View" text="Hi &amp; bye" content-desc="" clickable="false" bounds="[0,0][10,10]"/></hierarchy>';
  const n = parseScreen(xml);
  assert.equal(n.length, 2);
  assert.equal(n[0]?.editable, true);
  assert.deepEqual([n[0]?.x, n[0]?.y], [100, 200]);
  assert.equal(n[1]?.text, "Hi & bye");
});

test("a sign-in or CAPTCHA screen stops the run", () => {
  assert.match(blockedReason([node({ text: "Sign in" })]) ?? "", /sign-in/);
  assert.match(blockedReason([node({ text: "I'm not a robot" })]) ?? "", /CAPTCHA/);
  assert.equal(blockedReason([node({ text: "Sign in" }), node({ editable: true })]), undefined);
});

test("a run sends the prompt, waits, reads the answer and saves it", async () => {
  const box = node({ editable: true });
  const send = node({ desc: "Send message", clickable: true });
  const stop = node({ desc: "Stop response", clickable: true });
  const answer = node({ text: LONG });
  const d = fake([[box], [box, send], [stop], [answer], [answer], [answer]]);
  const saved: Array<[number, string]> = [];
  const r = new PhoneRunner({ driver: d, pick: async () => ({ id: 7, prompt: "KesherAI#7 topic" }), save: async (id, t) => (saved.push([id, t]), "docs/r.md"), sleep: async () => undefined });
  const run = await r.start();
  assert.equal(run.state, "done");
  assert.deepEqual(run.steps.map((s) => s.step), ["pick", "open", "paste", "send", "wait", "copy", "save"]);
  assert.deepEqual(d.typed, ["KesherAI#7 topic"]);
  assert.equal(saved[0]?.[0], 7);
  assert.equal(r.status()?.file, "docs/r.md");
});

test("an unknown screen stops with a reason and saves nothing", async () => {
  let saved = 0;
  const r = new PhoneRunner({ driver: fake([[node({ text: "Welcome" })]]), pick: async () => ({ id: 1, prompt: "p" }), save: async () => void saved++, sleep: async () => undefined });
  const run = await r.start();
  assert.equal(run.state, "stopped");
  assert.match(run.reason ?? "", /message box/);
  assert.equal(saved, 0);
});

test("a deep research is not sent and two runs do not overlap", async () => {
  const r = new PhoneRunner({ driver: fake([[]]), pick: async () => ({ id: 2, prompt: "p", deep: true }), save: async () => undefined, sleep: async () => undefined });
  const first = r.start();
  assert.throws(() => r.start(), /already running/);
  assert.match((await first).reason ?? "", /Deep/);
});
