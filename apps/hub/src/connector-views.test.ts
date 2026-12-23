import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { MCP_APP_MIME, VIEWS, VIEW_URIS } from "./connector-views.js";

/** A node of the tiny fake DOM the views need: tag, attributes, text, children, click handlers. */
class Node_ {
  attrs: Record<string, string> = {};
  children: Node_[] = [];
  handlers: Array<(e: { currentTarget: Node_; key?: string }) => void> = [];
  events: Record<string, (e: { key?: string }) => void> = {};
  checked = false;
  className = "";
  disabled = false;
  value = "";
  private own = "";
  constructor(readonly tag: string, text = "") {
    this.own = text;
  }
  set textContent(v: string) {
    this.own = v;
    this.children = [];
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join("");
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  appendChild(c: Node_) {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: Node_[]) {
    this.children = c;
  }
  addEventListener(t: string, fn: (e: { currentTarget: Node_; key?: string }) => void) {
    this.handlers.push(fn);
    this.events[t] = fn as (e: { key?: string }) => void;
  }
  /** Every node below, this one included. */
  all(): Node_[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

/** Runs a view's script against the fake DOM; `host` plays Claude (answers `ui/initialize` and `tools/call`). */
function runView(uri: string, host: (method: string, params: Record<string, unknown>) => unknown) {
  const html = VIEWS.find((v) => v.uri === uri)!.html;
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const app = new Node_("div");
  const created: Node_[] = [];
  const listeners: Array<(e: { source: unknown; data: unknown }) => void> = [];
  const posted: Array<Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> }> = [];
  const root = { lang: "", dir: "", className: "", scrollWidth: 390, scrollHeight: 600 };
  const parentWin = {
    postMessage: (m: Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> }) => {
      posted.push(m);
      if (m.id !== undefined && m.method) {
        const result = host(m.method, m.params ?? {});
        Promise.resolve().then(() => listeners.forEach((l) => l({ source: parentWin, data: { jsonrpc: "2.0", id: m.id, result } })));
      }
    },
  };
  const document = {
    documentElement: root,
    body: new Node_("body"),
    getElementById: () => app,
    createElement: (t: string) => created.push(new Node_(t)) && created.at(-1)!,
    createTextNode: (t: string) => new Node_("#text", t),
  };
  runInNewContext(script, { document, window: { addEventListener: (_: string, fn: (e: { source: unknown; data: unknown }) => void) => listeners.push(fn) }, parent: parentWin, setTimeout: () => 0, Date, Math, String, Promise, Error });
  return {
    app,
    created,
    posted,
    root,
    /** The host sends the tool's result to the page. */
    result: (structuredContent: unknown) => listeners.forEach((l) => l({ source: parentWin, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent } } })),
    /** The host says what the tool was called with. */
    toolInput: (args: Record<string, unknown>) => listeners.forEach((l) => l({ source: parentWin, data: { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: args } } })),
    /** Presses the button whose label matches. */
    press: (label: RegExp) => {
      const b = app.all().find((n) => n.tag === "button" && label.test(n.textContent))!;
      b.handlers[0]!({ currentTarget: b });
    },
    flush: () => new Promise((r) => setTimeout(r, 5)),
  };
}

const TAGS = new Set(["main", "div", "span", "h1", "h2", "small", "button", "select", "option", "pre", "ol", "li"]);
const EVIL = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
const card = (over: Record<string, unknown> = {}) => ({ conversationId: "c-1", requestId: "q-1", title: EVIL, tool: "run_command", preview: `rm -rf ~ ${EVIL}`, reason: `Runs ${EVIL}`, who: "helper", forWhile: true, ...over });

test("approvals view: listed in resources, with the shared MCP App rules", () => {
  const v = VIEWS.find((x) => x.uri === VIEW_URIS.approvals)!;
  assert.equal(VIEW_URIS.approvals, "ui://kesher/approvals");
  assert.ok(v.html.startsWith("<!DOCTYPE html>") && v.html.length < 40_000);
  assert.ok(!/<script[^>]+src=|<link[^>]+href=|@import|https?:\/\//i.test(v.html) && !/innerHTML/.test(v.html));
  assert.match(v.html, /אשר/, "Hebrew labels");
  assert.match(v.html, /Allow for 10 minutes/);
  assert.match(v.html, /width=device-width/);
  assert.equal(MCP_APP_MIME, "text/html;profile=mcp-app");
});

test("approvals view: every value is shown as text, never as markup", async () => {
  const v = runView(VIEW_URIS.approvals, (m) => (m === "ui/initialize" ? { hostContext: { locale: "en", theme: "dark" } } : {}));
  await v.flush();
  v.result({ pc: EVIL, canAnswer: true, approvals: [card()] });
  assert.ok(v.created.every((n) => TAGS.has(n.tag)), `only plain tags: ${[...new Set(v.created.map((n) => n.tag))]}`);
  const text = v.app.textContent;
  for (const part of [`<img src=x onerror="alert(1)">`, "<script>alert(2)</script>"]) assert.ok(text.includes(part), "the tags show as text");
  assert.ok(v.created.every((n) => !Object.keys(n.attrs).some((k) => /^on/i.test(k))), "no inline handlers");
  assert.equal(v.app.all().find((n) => n.tag === "pre")!.attrs.dir, "auto");
});

test("approvals view: Allow, Allow for 10 minutes and Deny call kesher_approve through the host, then refresh", async () => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const v = runView(VIEW_URIS.approvals, (m, p) => {
    if (m === "ui/initialize") return { hostContext: { locale: "he" } };
    if (m === "tools/call") {
      calls.push(JSON.parse(JSON.stringify(p)));
      return (p as { name: string }).name === "kesher_approve" ? { content: [{ type: "text", text: "Allowed once." }], structuredContent: { ok: true } } : { content: [], structuredContent: { approvals: [], canAnswer: true } };
    }
    return {};
  });
  await v.flush();
  assert.equal(v.root.dir, "rtl", "Hebrew is right-to-left");
  v.result({ pc: "Desk", canAnswer: true, approvals: [card({ title: "Fix the build", preview: "pnpm test" })] });
  assert.deepEqual(v.app.all().filter((n) => n.tag === "button").map((n) => n.textContent), ["אשר", "אשר ל-10 דקות", "דחה"]);
  v.press(/10/);
  await v.flush();
  assert.deepEqual(calls[0], { name: "kesher_approve", arguments: { conversationId: "c-1", requestId: "q-1", decision: "allow", forMinutes: 10, device: "Desk" } });
  v.press(/^אשר$/);
  v.press(/^דחה$/);
  await v.flush();
  assert.deepEqual(calls.slice(1).map((c) => c.arguments.decision), ["allow", "deny"]);
  assert.equal(calls[1]!.arguments.forMinutes, undefined, "plain Allow is once");
  assert.equal(calls[2]!.arguments.forMinutes, undefined, "Deny carries no allowance");
});

test("approvals view: a locked card, one the PC will not let Claude answer, and an empty list show only what is possible", async () => {
  const v = runView(VIEW_URIS.approvals, () => ({}));
  await v.flush();
  v.result({ canAnswer: true, approvals: [card({ locked: true }), card({ requestId: "q-2", forWhile: false })] });
  const labels = (n = v.app) => n.all().filter((x) => x.tag === "button").map((x) => x.textContent);
  assert.deepEqual(labels(), ["Deny", "Allow", "Deny"], "a locked card has only Deny; a card with no allowance has no 10 minutes");
  assert.match(v.app.textContent, /Only you can allow this one/);
  v.result({ canAnswer: false, approvals: [card()] });
  assert.deepEqual(labels(), ["Deny"]);
  assert.match(v.app.textContent, /does not let Claude allow/);
  v.result({ canAnswer: true, approvals: [] });
  assert.match(v.app.textContent, /Nothing waits for approval/);
});

const job = (over: Record<string, unknown> = {}) => ({ jobId: "p-1", kind: "image", state: "done", title: EVIL, outputs: 2, firstFile: "a_00001_.png", canRetry: true, ...over });

test("jobs view: listed with the shared rules, values shown as text, Cancel only for live jobs and Retry only for ended ones", async () => {
  const v = VIEWS.find((x) => x.uri === VIEW_URIS.jobs)!;
  assert.equal(VIEW_URIS.jobs, "ui://kesher/jobs");
  assert.ok(v.html.length < 40_000 && !/<script[^>]+src=|@import|https?:\/\//i.test(v.html) && !/innerHTML/.test(v.html));
  const page = runView(VIEW_URIS.jobs, (m) => (m === "ui/initialize" ? { hostContext: { locale: "en" } } : {}));
  await page.flush();
  page.result({ pc: "Desk", jobs: [job(), job({ jobId: "p-2", state: "running", canRetry: false }), job({ jobId: "p-3", state: "failed", error: "out of memory", kind: "video" }), job({ jobId: "p-4", state: "cancelled", canRetry: false })] });
  assert.ok(page.created.every((n) => TAGS.has(n.tag)));
  assert.ok(page.app.textContent.includes(`<img src=x onerror="alert(1)">`), "the prompt shows as text");
  assert.match(page.app.textContent, /out of memory/);
  assert.deepEqual(page.app.all().filter((n) => n.tag === "button").map((n) => n.textContent), ["Retry", "Cancel", "Retry"]);
  page.result({ error: "ComfyUI is not running on this PC.", jobs: [] });
  assert.match(page.app.textContent, /ComfyUI is not running/);
});

test("jobs view: Cancel and Retry call kesher_job through the host, then refresh the list", async () => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const page = runView(VIEW_URIS.jobs, (m, p) => {
    if (m === "ui/initialize") return { hostContext: { locale: "he" } };
    if (m === "tools/call") calls.push(JSON.parse(JSON.stringify(p)));
    return { content: [{ type: "text", text: "בוצע" }], structuredContent: { ok: true } };
  });
  await page.flush();
  page.result({ pc: "Desk", jobs: [job({ state: "waiting", canRetry: false }), job({ jobId: "p-9", state: "failed" })] });
  page.press(/^בטל$/);
  page.press(/^הפעל שוב$/);
  await page.flush();
  assert.deepEqual(calls.slice(0, 2), [
    { name: "kesher_job", arguments: { jobId: "p-1", action: "cancel", device: "Desk" } },
    { name: "kesher_job", arguments: { jobId: "p-9", action: "retry", device: "Desk" } },
  ]);
});

const update = (over: Record<string, unknown> = {}) => ({ installed: "0.6.1", source: "package", latest: "0.6.2", newer: true, notes: [EVIL], installing: false, whenFree: false, holding: 1, canForce: true, waits: [{ what: "a chat", why: "running" }], ...over });

test("updates view: Install when free, and Update now only after a second tap, call kesher_updates", async () => {
  const v = VIEWS.find((x) => x.uri === VIEW_URIS.updates)!;
  assert.ok(v.html.length < 40_000 && !/<script[^>]+src=|@import|https?:\/\//i.test(v.html) && !/innerHTML/.test(v.html));
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const page = runView(VIEW_URIS.updates, (m, p) => {
    if (m === "ui/initialize") return { hostContext: { locale: "en" } };
    if (m === "tools/call") calls.push(JSON.parse(JSON.stringify(p)));
    return { content: [{ type: "text", text: "ok" }], structuredContent: { pc: "Desk" } };
  });
  await page.flush();
  const labels = () => page.app.all().filter((n) => n.tag === "button").map((n) => n.textContent);
  page.result({ pc: "Desk", update: update() });
  assert.ok(page.created.every((n) => TAGS.has(n.tag)));
  assert.ok(page.app.textContent.includes(EVIL), "the release notes show as text");
  assert.deepEqual(labels(), ["Install when free", "Update now", "Check again"]);
  page.press(/^Update now$/);
  assert.equal(calls.length, 0, "the first tap only asks");
  page.press(/^Yes, update now$/);
  await page.flush();
  assert.deepEqual(calls[0], { name: "kesher_updates", arguments: { action: "now", device: "Desk", confirm: true } });
  assert.deepEqual(labels(), ["Check again"], "installing: nothing else to press");
  page.result({ pc: "Desk", update: update() });
  page.press(/^Install when free$/);
  await page.flush();
  assert.deepEqual(calls[1], { name: "kesher_updates", arguments: { action: "when_free", device: "Desk" } });
  assert.deepEqual(labels(), ["Update now", "Check again"]);
  page.result({ pc: "Desk", update: update({ canForce: false }) });
  assert.deepEqual(labels(), ["Install when free", "Check again"], "work that cannot be cut off: no Update now");
  page.result({ pc: "Desk", ok: false, error: "This PC does not let Claude read." });
  assert.match(page.app.textContent, /does not let Claude read/);
});

const timed = (category: string, estMinutes: number) => ({ category, open: 1, estMinutes, highMinutes: estMinutes * 2, tasks: 1, taskMinutes: estMinutes, itemMinutes: 0, items: { S: 0, M: 0, L: 0 }, variance: 100, p90Sum: estMinutes * 2, waiting: 0 });
const plan = { at: Date.UTC(2026, 11, 24, 7), categories: ["1"], summary: [{ he: "אפשר לעמוד בזה", en: "It can be met" }], assumptions: [{ he: "הנחה", en: "An assumption" }] };

/** A board with two timed categories; `answer` plays the PC for the deadline question. */
async function board(locale: string, answer: () => unknown) {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const v = runView(VIEW_URIS.board, (m, p) => {
    if (m === "ui/initialize") return { hostContext: { locale } };
    if (m !== "tools/call") return {};
    calls.push(JSON.parse(JSON.stringify(p)));
    return answer();
  });
  await v.flush();
  v.result({ pc: "Desk", tasks: [], categoryEta: [timed("1", 30), timed("other", 60)] });
  const find = (tag: string, type?: string) => v.app.all().filter((n) => n.tag === tag && (!type || n.attrs.type === type));
  return {
    ...v,
    calls,
    boxes: () => find("input", "checkbox"),
    tick: (n: number) => {
      const box = find("input", "checkbox")[n]!;
      box.checked = !box.checked;
      box.events.change!({});
    },
    type: (words: string) => {
      const field = find("input", "text")[0]!;
      field.value = words;
      field.events.input!({});
      return field;
    },
  };
}

test("board view: ticking categories sums the set, and a deadline asks the PC for its plan", async () => {
  const v = await board("en", () => ({ content: [], structuredContent: { deadlinePlan: plan } }));
  assert.equal(v.boxes().length, 2);
  assert.match(v.app.textContent, /Total.*~1 h 30 min/);
  v.tick(1);
  assert.match(v.app.textContent, /Selected 1: other.*~1 h/);
  v.tick(0);
  v.tick(1);
  v.type("by tomorrow 9:00").events.keydown!({ key: "Enter" });
  await v.flush();
  assert.deepEqual(v.calls, [{ name: "kesher_tasks", arguments: { deadline: "by tomorrow 9:00", categories: "1", device: "Desk" } }]);
  assert.match(v.app.textContent, /By .*It can be met.*Assumptions:.*An assumption/);
  v.tick(1);
  assert.doesNotMatch(v.app.textContent, /It can be met/, "a changed set drops the old plan");
  v.press(/Check deadline/);
  await v.flush();
  assert.equal(v.calls.at(-1)!.arguments.categories, "1,other");
});

test("board view: Hebrew, words that are no deadline, an older PC and a refusal", async () => {
  let reply: unknown = { content: [], structuredContent: { deadlinePlan: { categories: [], summary: [], assumptions: [] } } };
  const v = await board("he", () => reply);
  const ask = async (words: string) => {
    v.type(words);
    v.press(/בדוק מועד/);
    await v.flush();
    return v.app.textContent;
  };
  assert.match(await ask("מתישהו"), /לא זוהה מועד/);
  reply = { content: [], structuredContent: { deadlinePlan: plan } };
  assert.match(await ask("עד מחר בבוקר"), /אפשר לעמוד בזה.*הנחות:.*הנחה/);
  reply = { content: [], structuredContent: {} };
  assert.match(await ask("עד מחר"), /לעדכן את KesherAI/);
  reply = { isError: true, content: [{ type: "text", text: "The PC is offline." }] };
  assert.match(await ask("עד מחר בבוקר"), /The PC is offline\./);
});

test("board view: 44px targets and no fixed widths for the set and the deadline", () => {
  const { html } = VIEWS.find((x) => x.uri === VIEW_URIS.board)!;
  assert.match(html, /label\.pick\{[^}]*min-height:44px/);
  assert.match(html, /input\.when\{[^}]*width:100%;min-width:0;min-height:44px/);
  assert.match(html, /button\.check\{min-height:44px\}/);
});

test("board view: Claude's own set and deadline open the card with them", async () => {
  const v = runView(VIEW_URIS.board, (m) => (m === "ui/initialize" ? { hostContext: { locale: "en" } } : {}));
  await v.flush();
  v.toolInput({ categories: "1, other", deadline: "in 3 hours" });
  v.result({ pc: "Desk", tasks: [], categoryEta: [timed("1", 30), timed("other", 60)], deadlinePlan: { ...plan, categories: ["1", "other"] } });
  assert.equal(v.app.all().find((n) => n.attrs.type === "text")!.attrs.value, "in 3 hours");
  assert.equal(v.app.all().filter((n) => n.attrs.type === "checkbox" && "checked" in n.attrs).length, 2);
  assert.match(v.app.textContent, /Selected 2.*It can be met/);
  v.result({ pc: "Desk", tasks: [], categoryEta: [timed("1", 30), timed("other", 60)] });
  assert.equal(v.app.all().filter((n) => n.attrs.type === "checkbox" && "checked" in n.attrs).length, 2, "from the call's own words");
});
