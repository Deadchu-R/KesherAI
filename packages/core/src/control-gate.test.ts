import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool, GateInfo } from "@kesher/agent";
import { gateControlTools, withControlInfo, type ControlGateDeps } from "./control-gate.js";
import { ControlLog, type PolicySettings } from "./control-policy.js";

const settings: PolicySettings = { mode: "manual", helperMode: "manual", skipAllowed: false, js: "ask", sensitive: [], blocked: [], helperAlways: false };
const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
const info = (g: Partial<GateInfo> = {}): GateInfo => ({ always: false, asked: ["buy shoes on shop.example"], plan: false, sessionId: "c1", ...g });

function setup(s: Partial<PolicySettings> = {}, reviewer?: ControlGateDeps["reviewer"]) {
  const click: AgentTool = withControlInfo(
    { spec: { name: "browser_click", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "ok" }) },
    async () => ({ site: "shop.example", url: "https://shop.example/p/1", target: 'button "Add"', crop: async () => Buffer.from("png") }),
  );
  const other: AgentTool = { spec: { name: "read_file", description: "", inputSchema: { type: "object" } }, risk: "read", run: async () => ({ output: "" }) };
  const log = new ControlLog();
  const sites = new Set<string>();
  const [c, o] = gateControlTools([click, other], { chatId: "c1", settings: () => ({ ...settings, ...s }), reviewer: reviewer ?? (() => undefined), log, sites, saveCrop: async () => "asset-1" });
  return { c: c!, o: o!, log, sites };
}

test("control gate: other tools get no gate; a manual click asks with card v2 and a 5-minute limit", async () => {
  const { c, o, log } = setup();
  assert.equal(o.gate, undefined);
  const g = await c.gate!({ ref: "e2" }, ctx, info({ helper: "Shopper" }));
  assert.equal(g.action, "ask");
  assert.equal(g.noAlways, true, "a helper without the setting gets no Always");
  assert.equal(g.timeoutMs, 5 * 60_000);
  assert.equal(g.control?.site, "shop.example");
  assert.equal(g.control?.target, 'button "Add"');
  assert.equal(g.control?.crop, "asset-1");
  assert.deepEqual(g.control?.why, ["manual"]);
  g.decided?.("expired", "timeout");
  assert.deepEqual(log.last().map((d) => [d.decision, d.by, d.helper]), [["expired", "timeout", "Shopper"]]);
});

test("control gate: the reviewer's yes runs and is logged; its no asks with its reason", async () => {
  let yes = true;
  const { c, log } = setup({ mode: "auto" }, () => async () => ({ allow: yes, reason: yes ? "asked for" : "unsure" }));
  const a = await c.gate!({}, ctx, info());
  assert.equal(a.action, "allow");
  assert.match(a.note ?? "", /local reviewer/);
  yes = false;
  const b = await c.gate!({}, ctx, info());
  assert.equal(b.action, "ask");
  assert.match(b.reason, /unsure/);
  assert.equal(log.last()[0]!.by, "reviewer");
});

test("control gate: a site the user approves joins the task's sites", async () => {
  const { c, sites } = setup();
  const g = await c.gate!({}, ctx, info({ asked: ["hello"] }));
  g.decided?.("allow", "user");
  assert.ok(sites.has("shop.example"));
});

/** browser_open with its site taken from the address it opens, like the real tool. */
function openSetup(s: Partial<PolicySettings> = {}) {
  const open: AgentTool = withControlInfo(
    { spec: { name: "browser_open", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "ok" }) },
    async (input) => ({ site: new URL(String(input.url)).hostname, url: String(input.url) }),
  );
  const log = new ControlLog();
  const sites = new Set<string>();
  const [g] = gateControlTools([open], { chatId: "c1", settings: () => ({ ...settings, ...s }), reviewer: () => undefined, log, sites });
  return { g: g!, log, sites };
}

test("control gate Edit: the card names the editable field and an allowed edit is logged with what changed", async () => {
  const { g, log, sites } = openSetup();
  const r = await g.gate!({ url: "https://shop.example/a" }, ctx, info({ asked: ["hello"] }));
  assert.equal(r.action, "ask");
  assert.equal(r.control?.editField, "url");
  const v = await r.recheck!({ url: "https://docs.example/b" }, "url: https://docs.example/b");
  assert.equal(v.action, "allow");
  const last = log.last()[0]!;
  assert.deepEqual([last.decision, last.by, last.site, last.edited], ["allow", "user", "docs.example", "url: https://docs.example/b"]);
  assert.ok(sites.has("docs.example"), "the edited site joins the task's sites");
});

test("control gate Edit: an edit onto a blocked site stays blocked and is logged; one onto a new sensitive site is refused", async () => {
  const { g, log } = openSetup({ blocked: ["bad.example"], sensitive: ["bank.example"] });
  const r = await g.gate!({ url: "https://shop.example/a" }, ctx, info({ asked: ["hello"] }));
  const blocked = await r.recheck!({ url: "https://bad.example/" }, "url: https://bad.example/");
  assert.equal(blocked.action, "deny");
  assert.match(blocked.reason, /blocked list/);
  assert.deepEqual([log.last()[0]!.decision, log.last()[0]!.by, log.last()[0]!.edited], ["deny", "policy", "url: https://bad.example/"]);
  const sensitive = await r.recheck!({ url: "https://bank.example/" }, "url: https://bank.example/");
  assert.equal(sensitive.action, "deny");
  assert.match(sensitive.reason, /sensitive site/);
});

test("control gate Edit: a connected app's edit is refused for a step only the user may allow, and adds no site to the task", async () => {
  const { g, log, sites } = openSetup({ sensitive: ["bank.example"] });
  const r = await g.gate!({ url: "https://shop.example/a" }, ctx, info({ asked: ["hello"] }));
  assert.equal((await r.recheck!({ url: "https://bank.example/" }, "url", "app")).action, "deny");
  // The card itself is on the sensitive site: the owner may edit it, an app may not.
  const bank = await g.gate!({ url: "https://bank.example/a" }, ctx, info({ asked: ["hello"] }));
  const no = await bank.recheck!({ url: "https://bank.example/b" }, "url", "app");
  assert.equal(no.action, "deny");
  assert.match(no.reason, /only the user may allow/);
  const ok = await r.recheck!({ url: "https://docs.example/b" }, "url: https://docs.example/b", "app");
  assert.equal(ok.action, "allow");
  assert.ok(log.last().some((e) => e.decision === "allow" && e.edited === "url: https://docs.example/b" && /connected app/.test(e.reason)));
  assert.ok(!sites.has("docs.example"));
});

test("control gate Edit: a click has no Edit, and a helper's card never offers it", async () => {
  const { c } = setup();
  const r = await c.gate!({ ref: "e2" }, ctx, info());
  assert.equal(r.control?.editField, undefined);
  assert.equal(r.recheck, undefined);
  const { g } = openSetup();
  const h = await g.gate!({ url: "https://shop.example/a" }, ctx, info({ helper: "Shopper" }));
  assert.equal(h.control?.editField, undefined);
});

test("control gate take-over: a desktop card names the monitor the window is on", async () => {
  const tool = (monitor: number | undefined): AgentTool => withControlInfo(
    { spec: { name: "computer_type", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "typed" }) },
    async () => ({ app: "bank", window: "Sign in - Bank", target: 'Edit "Password"', monitor: async () => monitor }),
  );
  for (const [m, re] of [[2, /take over on bank \(on monitor 2\)/], [undefined, /take over on bank: /]] as const) {
    const [g] = gateControlTools([tool(m)], { chatId: "c1", settings: () => ({ ...settings, mode: "skip", skipAllowed: true, skipActs: true }), reviewer: () => undefined, log: new ControlLog(), sites: new Set() });
    const cards: Array<{ question: string; info: unknown }> = [];
    const handOver = async (question: string, i: unknown) => (cards.push({ question, info: i }), "cancel");
    await g!.gate!({ text: "x" }, { ...ctx, handOver } as never, info());
    assert.match(cards[0]!.question, re);
    assert.equal((cards[0]!.info as { monitor?: number }).monitor, m);
  }
});

test("control gate take-over: a final button waits for the user and sends no input; Continue tells the model to read again", async () => {
  let ran = 0;
  const pay: AgentTool = withControlInfo(
    { spec: { name: "browser_click", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => (ran++, { output: "clicked" }) },
    async () => ({ site: "shop.example", url: "https://shop.example/cart", target: 'button "Place order" (ref e7)', browser: "chrome" as const }),
  );
  const log = new ControlLog();
  const [g] = gateControlTools([pay], { chatId: "c1", settings: () => ({ ...settings, mode: "skip", skipAllowed: true, skipActs: true }), reviewer: () => undefined, log, sites: new Set() });
  const cards: Array<{ question: string; info: unknown }> = [];
  const handOver = async (question: string, i: unknown) => (cards.push({ question, info: i }), "continue");
  const r = await g!.gate!({ ref: "e7" }, { ...ctx, handOver } as never, info());
  assert.equal(r.action, "deny", "the command itself never runs");
  assert.match(r.reason, /TAKE-OVER[\s\S]*did not run[\s\S]*read the page again/);
  assert.equal(ran, 0, "no input was sent");
  assert.equal(cards.length, 1);
  assert.match(cards[0]!.question, /Waiting for you to take over on shop\.example/);
  assert.deepEqual(cards[0]!.info, { wall: "login", site: "shop.example", browser: "chrome", takeover: "submit", step: 'button "Place order"' });
  assert.equal(log.last()[0]!.decision, "deny");
  // No one to ask (an unattended run): it stops and tells the model to hand the step to the user.
  const r2 = await g!.gate!({ ref: "e7" }, ctx, info());
  assert.equal(r2.action, "deny");
  assert.match(r2.reason, /Stop the browser work/);
  assert.equal(ran, 0);
});

test("control gate: a card-number field's card says it is a secret field (the receipt's blocked note)", async () => {
  const type: AgentTool = withControlInfo(
    { spec: { name: "browser_type", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "ok" }) },
    async () => ({ site: "shop.example", target: 'textbox "Card number"', typedChars: 16 }),
  );
  const [t] = gateControlTools([type], { chatId: "c1", settings: () => settings, reviewer: () => undefined, log: new ControlLog(), sites: new Set() });
  const g = await t!.gate!({ ref: "e3", text: "4580" }, ctx, info());
  // A card field on a shop page is a payment step: the take-over pause wins before any approval card (takeover.ts).
  assert.equal(g.action, "deny");
  const { c } = setup();
  assert.equal((await c.gate!({ ref: "e2" }, ctx, info())).control?.secret, undefined);
});

test("control gate take-over (computer): a sign-in window waits for the user; the page moving on continues by itself", async () => {
  let ran = 0;
  let title = "Sign in to Contoso";
  const type: AgentTool = withControlInfo(
    { spec: { name: "computer_type", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => (ran++, { output: "typed" }) },
    async () => ({ app: "Contoso", window: title, granted: true, peek: async () => title }),
  );
  const [g] = gateControlTools([type], { chatId: "c1", settings: () => ({ ...settings, mode: "auto" }), reviewer: () => undefined, log: new ControlLog(), sites: new Set() });
  const cards: Array<{ question: string; info: unknown }> = [];
  const handOver = async (question: string, i: unknown, watch?: (s: AbortSignal) => Promise<boolean>) => {
    cards.push({ question, info: i });
    setTimeout(() => (title = "Contoso - Inbox"), 10);
    return (await watch!(new AbortController().signal)) ? "continue:auto" : "cancel";
  };
  const r = await g!.gate!({ text: "hello" }, { ...ctx, handOver } as never, info());
  assert.equal(r.action, "deny");
  assert.equal(ran, 0);
  assert.match(r.reason, /TAKE-OVER[\s\S]*moved on by itself[\s\S]*computer_screenshot/);
  assert.deepEqual(cards[0]!.info, { wall: "login", site: "Contoso", browser: "pane", takeover: "login", app: "Contoso" });
  // Unattended: no card, stop and hand the step to the user.
  title = "Sign in to Contoso";
  const r2 = await g!.gate!({ text: "hello" }, ctx, info());
  assert.match(r2.reason, /Stop the computer work/);
});

test("control gate yield (computer): the person's mouse or keyboard pauses the step with the take-over card; reading never does", async () => {
  let ran = 0;
  let human = true;
  let resumed = 0;
  const where = async () => ({ app: "Notepad", window: "Untitled - Notepad", granted: true, human: async () => human, humanResume: () => void resumed++ });
  const click: AgentTool = withControlInfo({ spec: { name: "computer_click", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => (ran++, { output: "clicked" }) }, where);
  const shot: AgentTool = withControlInfo({ spec: { name: "computer_screenshot", description: "", inputSchema: { type: "object" } }, risk: "read", run: async () => ({ output: "png" }) }, where);
  const log = new ControlLog();
  const [c, s] = gateControlTools([click, shot], { chatId: "c1", settings: () => ({ ...settings, mode: "auto" }), reviewer: () => undefined, log, sites: new Set() });
  assert.equal((await s!.gate!({}, ctx, info())).action, "allow", "a screenshot never yields");
  const cards: Array<{ question: string; info: unknown }> = [];
  const handOver = async (question: string, i: unknown) => (cards.push({ question, info: i }), "continue");
  const r = await c!.gate!({ x: 1, y: 2 }, { ...ctx, handOver } as never, info());
  assert.equal(r.action, "deny");
  assert.equal(ran, 0);
  assert.equal(resumed, 1, "after the card the person's letting go is not a new take-over");
  assert.deepEqual(cards[0]!.info, { wall: "login", site: "Notepad", browser: "pane", takeover: "human", app: "Notepad" });
  assert.match(cards[0]!.question, /finish what you are doing/);
  assert.match(r.reason, /TAKE-OVER[\s\S]*gives the computer back[\s\S]*computer_screenshot/);
  // Cancel: the person keeps the computer; the agent stops its computer work.
  const r2 = await c!.gate!({ x: 1, y: 2 }, { ...ctx, handOver: async () => "cancel" } as never, info());
  assert.match(r2.reason, /keeps the computer/);
  // No person: the normal policy decides as before.
  human = false;
  assert.notEqual((await c!.gate!({ x: 1, y: 2 }, { ...ctx, handOver } as never, info())).reason, r.reason);
  assert.equal(cards.length, 1);
});

test("control gate take-over: a final button that disappears continues the card; a confirm window that opens next does not", async () => {
  let there = true;
  let title = "Cart";
  const click: AgentTool = withControlInfo(
    { spec: { name: "computer_click", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "clicked" }) },
    async () => ({ app: "Shop", window: "Cart", target: 'Button "Delete"', granted: true, peek: async () => title, present: async () => there }),
  );
  const [g] = gateControlTools([click], { chatId: "c1", settings: () => settings, reviewer: () => undefined, log: new ControlLog(), sites: new Set() });
  const handOver = async (_q: string, _i: unknown, watch?: (s: AbortSignal) => Promise<boolean>) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 12_000);
    const moved = await watch!(ac.signal);
    clearTimeout(t);
    return moved ? "continue:auto" : "(timed out)";
  };
  setTimeout(() => (title = "Confirm Delete"), 100);
  setTimeout(() => { title = "Cart"; there = false; }, 3000);
  const r = await g!.gate!({ x: 1, y: 1 }, { ...ctx, handOver } as never, info());
  assert.match(r.reason, /moved on by itself/);
});

test("control gate (computer): Edit cannot turn a Tab in a sign-in window into typing", async () => {
  const key: AgentTool = withControlInfo(
    { spec: { name: "computer_key", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "ok" }) },
    async () => ({ app: "Contoso", window: "Sign in to Contoso" }),
  );
  const [g] = gateControlTools([key], { chatId: "c1", settings: () => settings, reviewer: () => undefined, log: new ControlLog(), sites: new Set() });
  const r = await g!.gate!({ keys: "tab" }, ctx, info());
  assert.equal(r.action, "ask");
  assert.equal((await r.recheck!({ keys: "enter" }, "keys", "user")).action, "deny");
});
