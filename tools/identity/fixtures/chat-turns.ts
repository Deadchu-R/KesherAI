/**
 * Golden cases for port/library_turns.rs (K38): the real server with a scripted, recording model. Each case is one step:
 * what was asked, the answer, the chat's queue and approval events it pushed, and the queue after it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import { NumberMatchStore } from "../../../packages/shared/src/number-match.js";
import { createKesherServer } from "../../../packages/core/src/server.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

const cases: unknown[] = [];
/** The requests of the side questions, and what the model answers them. */
const sideAsked: any[] = [];
const sideReplies = ["<think>secret\nplan</think>\n\n It is blue. ", "<think>a</think> x <think>b</think>\ny <think>never closed"];

const factory: ProviderFactory = {
  type: "scripted",
  displayName: "Scripted",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Scripted",
    location: "local",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async (req: any, signal: AbortSignal, onText?: (t: string) => void) => {
      const all = req.messages.map((m: any) => m.content).join("\n");
      if (req.messages[0]?.content.startsWith("You answer a side question")) {
        sideAsked.push({ messages: req.messages.map((m: any) => ({ role: m.role, content: m.content })), tools: req.tools });
        return { text: sideReplies.shift() ?? "again", toolCalls: [] };
      }
      const last = req.messages.at(-1);
      if (last.content.includes("hold the line")) {
        // Ends a while after Stop, so the chat is still busy when the request answers.
        await new Promise((_, reject) => signal.addEventListener("abort", () => setTimeout(() => reject(new Error("aborted")), 1500)));
      }
      if (last.role === "user" && /write the file/.test(all) && !req.messages.some((m: any) => m.role === "tool") && req.tools.some((t: any) => t.name === "write_file")) {
        onText?.("I'll write the file.");
        return { text: "I'll write the file.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "out.txt", content: "x" } }] };
      }
      onText?.("Fine.");
      return { text: "Fine.", toolCalls: [] };
    },
  }),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(20);
  }
  throw new Error("timed out");
}

async function main(): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-turns-fixture-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    const app = server.app;
    const services = server.services;
    services.registry.registerFactory(factory);
    await app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const create = async () => ((await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", mode: "ask" } })).json() as { id: string }).id;
    const open = async (id: string) => (await services.conversations.open(id))!.session;

    const ids = new Map<string, string>();
    /** Queue ids are random: q1, q2, … in order of first appearance. */
    const named = (text: string) => [...ids].reduce((t, [real, name]) => t.replaceAll(real, name), text);
    const step = async (scenario: string, id: string, method: string, path: string, body?: unknown) => {
      const session = await open(id);
      const real = [...ids].reduce((p, [r, n]) => p.replaceAll(`{${n}}`, r), path);
      const events: any[] = [];
      const listen = (e: any) => {
        if (e.type === "queue" || e.type === "approval_result") events.push(e);
      };
      session.on("event", listen);
      const r = await app.inject({ method: method as "GET", url: `/api/conversations/${id}${real}`, ...(body === undefined ? {} : { payload: body as object }) });
      session.off("event", listen);
      for (const q of session.queued) if (!ids.has(q.id)) ids.set(q.id, `q${ids.size + 1}`);
      const info = session.info();
      cases.push({
        kind: "step",
        scenario,
        method,
        path,
        body: body ?? null,
        status: r.statusCode,
        response: named(r.body),
        events: events.map(({ seq: _seq, at: _at, ...e }) => e),
        queued: JSON.parse(named(JSON.stringify(info.queued))),
        paused: info.queuePaused === true,
      });
      return r;
    };

    // The queue of a busy chat.
    for (const after of ["", "next", "clear"]) {
      const name = `queue${after ? `-${after}` : ""}`;
      const id = await create();
      const session = await open(id);
      await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "hold the line" } });
      await until(() => (session.busy ? true : undefined));
      ids.clear();
      await step(name, id, "POST", "/messages", { text: "  " });
      await step(name, id, "POST", "/messages", { text: " one " });
      await step(name, id, "POST", "/messages", { text: "two", web: true });
      await step(name, id, "POST", "/messages", { text: "three", steer: true, voice: true, voiceCut: "heard" });
      if (!after) {
        await step(name, id, "PATCH", "/queue/{q2}", { text: "  two again " });
        await step(name, id, "PATCH", "/queue/{q2}", { text: "   " });
        await step(name, id, "PATCH", "/queue/gone", { text: "x" });
        await step(name, id, "POST", "/queue/{q3}/move", { to: 0 });
        await step(name, id, "POST", "/queue/{q3}/move", { to: 0 });
        await step(name, id, "POST", "/queue/{q3}/move", { to: 99 });
        await step(name, id, "POST", "/queue/{q3}/move", { to: 1.5 });
        await step(name, id, "POST", "/queue/{q3}/move", { to: -4 });
        await step(name, id, "POST", "/queue/gone/move", { to: 1 });
        await step(name, id, "POST", "/queue/{q2}/now");
        await step(name, id, "POST", "/queue/gone/now");
        await step(name, id, "DELETE", "/queue/{q1}");
        await step(name, id, "DELETE", "/queue/{q1}");
        await step(name, id, "POST", "/queue/resume");
        await step(name, id, "POST", "/regenerate");
        await step(name, id, "DELETE", "/queue");
        await step(name, id, "DELETE", "/queue");
        await step(name, id, "POST", "/messages", { text: "four" });
      }
      await step(name, id, "POST", "/stop", after ? { after } : {});
      session.queued = [];
      await until(() => (session.busy ? undefined : true));
    }

    // An approval and its duplicate; answers to nothing.
    for (const [name, decision] of [["allow", { decision: "allow" }], ["deny", { decision: "deny", feedback: "no" }], ["always", { decision: "always", scope: "model", command: " pnpm test " }]] as const) {
      const id = await create();
      const session = await open(id);
      await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "please write the file" } });
      const ask = await until(() => session.events.find((e) => e.type === "approval_request"));
      cases.push({ kind: "chat", scenario: name, chat: id, model: session.modelId, events: structuredClone(session.events) });
      const path = `/approvals/${(ask as any).requestId}`;
      await step(name, id, "POST", path, { decision: "yes" });
      const before = services.config.permissions.length;
      await step(name, id, "POST", path, decision);
      if (decision.decision === "always") cases.push({ kind: "rule", scenario: name, rule: services.config.permissions.slice(before)[0] });
      await step(name, id, "POST", path, { decision: "deny" });
      await step(name, id, "POST", "/approvals/nothing", { decision: "allow" });
      await step(name, id, "POST", "/answers/nothing", { text: "x" });
      await until(() => (session.busy ? undefined : true));
      await sleep(200);

      // "Another answer" on the finished chat: what the model keeps.
      const users = session.messages.map((m) => ({ role: m.role, content: m.content }));
      const events = structuredClone(session.events);
      const before2 = session.events.length;
      await app.inject({ method: "POST", url: `/api/conversations/${id}/regenerate` });
      const pushed = session.events.slice(before2).find((e) => e.type === "regenerated") as any;
      cases.push({ kind: "regenerate", events, messages: users, keep: session.messages.findLastIndex((m) => m.role === "user") + 1, ofUser: pushed.ofUser });
      // The turn written again asks for the file once more: stop it.
      await sleep(200);
      session.stop();
      await until(() => (session.busy ? undefined : true));
      await sleep(200);
    }

    // The side chat beside a long chat.
    const id = await create();
    const session = await open(id);
    const long = `${"צבע blue ".repeat(1500)}end`;
    await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: long } });
    await until(() => (session.busy || !session.events.some((e) => e.type === "assistant") ? undefined : true));
    await sleep(300);
    // The library saves a moment behind the session; the side question reads the library.
    await services.conversations.saveNow(id);
    const stored = (await services.library.getConversation(id))!;
    cases.push({ kind: "chat", scenario: "side", chat: id, model: stored.modelId, events: structuredClone(session.events) });
    for (const [method, body] of [["GET"], ["POST", { text: "  " }], ["POST", { text: " what colour? " }], ["POST", { text: "sure?" }], ["GET"], ["DELETE"], ["GET"]] as const) {
      const before = sideAsked.length;
      const r = await app.inject({ method, url: `/api/conversations/${id}/side`, ...(body ? { payload: body } : {}) });
      const asked = sideAsked[before];
      cases.push({ kind: "side", method, body: body ?? null, status: r.statusCode, response: r.body, asked: asked?.messages ?? null, reply: asked ? (before === 0 ? "<think>secret\nplan</think>\n\n It is blue. " : "<think>a</think> x <think>b</think>\ny <think>never closed") : null });
    }

    // The number match, with a clock and numbers that are given.
    let now = 1_000_000;
    let n = 0;
    const random = [0, 5, 5, 7, 1, 0, 3, 3, 4, 8, 2, 2, 1];
    const store = new NumberMatchStore({ now: () => now, random: (max) => random[n++ % random.length]! % max });
    const match = (op: string, ask: string, arg: number | string, at: number) => {
      now = at;
      const out = op === "issue" ? (store.issue(ask, arg as number) ?? null) : store.check(ask, arg as string);
      cases.push({ kind: "match", op, ask, arg, now: at, random, out });
    };
    match("issue", "a", 5000, 1_000_000);
    match("issue", "a", 5000, 1_000_001);
    match("check", "b", "10", 1_000_002);
    match("check", "a", "99999", 1_000_003);
    match("check", "a", "10", 1_000_004);
    match("issue", "a", 5000, 1_000_005);
    match("issue", "c", 5000, 1_000_006);
    match("check", "c", "10", 1_020_000);
    match("issue", "d", 0, 1_030_000);
    match("issue", "e", 5000, 2_000_000);
    match("check", "e", "13", 2_000_001);
  } finally {
    await server.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
  writeGolden("chat-turns", cases);
  console.log(`${cases.length} cases`);
  process.exit(0);
}

void main();
