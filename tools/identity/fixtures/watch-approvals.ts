/**
 * DH2.2: a recording of what a paired watch is shown and may answer (routes/watch-pairing.ts behind the auth hook), and
 * who is refused. A real route on a made-up list of waiting approvals; made-up chats, keys and names.
 *
 * Writes `watch-approvals.jsonl`; `packages/core/src/watch-approvals.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/watch-approvals.ts`.
 *
 * Host calls (what a port must be given): the waiting approvals, which of them are browser or computer steps, the live
 * step, the "block high-risk on the phone" setting, and the answer (false when it no longer waits).
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { phoneApproveBlocked } from "../../../packages/core/src/approval-broker.js";
import { registerRemoteAuth } from "../../../packages/core/src/auth.js";
import { askRisk } from "../../../packages/core/src/notify.js";
import { watchPairingRoutes } from "../../../packages/core/src/routes/watch-pairing.js";
import { WatchTokens } from "../../../packages/core/src/watch-tokens.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const TOKEN = "made-up-shared-token";
const SCOPED = { guest: "kd_made-up-guest-key", connector: "kd_made-up-connector-key", phone: "kd_made-up-phone-key" };
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const at = new Date(NOW).toISOString();

const step = (requestId: string, name: string, more: Obj = {}) => ({ type: "approval_request", requestId, name, input: {}, reason: "", ...more });
/** [chat, title, step, browser or computer step, why-codes] */
const waiting: Array<[string, string, Obj, boolean, string[]?]> = [
  ["chat1", "A file to write", step("request-low1", "write_file", { input: { path: "notes.txt" } }), false],
  ["chat1", "x".repeat(80), step("request-danger", "run_command", { input: { command: "rm -rf build" }, reason: "This command deletes files, so it always needs your approval." }), false],
  ["chat2", "An app on the screen", step("request-app1", "computer_use_app", { input: { app: "Example" } }), false],
  ["chat2", "A click", step("request-click", "browser_click", { control: { kind: "browser", verb: "click", target: "a button" } }), true],
  ["chat2", "A sensitive page", step("request-why1", "browser_type"), false, ["sensitive"]],
  ["chat3", "A push", step("request-push", "run_command", { input: { command: "git push --force origin main" } }), false],
  ["chat3", "A tool with a name longer than a watch shows it", step("request-long", "mcp__example__a_tool_with_a_very_long_name_indeed"), false],
  ["chat3", "One that ends just before the yes", step("request-gone", "write_file", { input: { path: "a.txt" } }), false],
];

const root = await mkdtemp(join(tmpdir(), "watch-approvals-"));
const lines: unknown[] = [];
try {
  for (const blockHighRisk of [true, false]) {
    const file = join(root, `watch-${blockHighRisk}.json`);
    const tokens = new WatchTokens(file, () => NOW);
    await tokens.load();
    // A real watch key, made by pairing: the recording names it "watch" and holds no key of this run.
    const watch = (await tokens.redeem(tokens.startPairing().code, "Watch"))!;
    const keys: Record<string, string> = { watch: watch.token, wrong: `${watch.token}x`, ...SCOPED };
    const answered: Obj[] = [];
    const devices = Object.entries(SCOPED).map(([name, key]) => ({ id: name, name, hash: hash(key), ...(name === "guest" ? { scope: "project:example:edit" } : name === "connector" ? { scope: "mcp" } : {}) }));
    const app = Fastify();
    registerRemoteAuth(app, () => TOKEN, { verify: () => undefined }, undefined, { find: (k) => devices.find((d) => !!k && d.hash === hash(k)), devicesOnly: () => false, idleDays: () => 0, seen: () => undefined }, tokens);
    await watchPairingRoutes(app, {
      tokens,
      remoteEnabled: () => true,
      port: () => 7423,
      approvals: () => waiting.map(([conversationId, title, ev, , why]) => ({ conversationId, title, requestId: String(ev.requestId), tool: String(ev.name), reason: String(ev.reason), ...(why ? { why } : {}), at })),
      controlIds: () => new Set(waiting.filter((w) => w[3]).map((w) => String(w[2].requestId))),
      answer: async (conversationId, requestId, decision) => {
        answered.push({ conversationId, requestId, decision });
        return requestId !== "request-gone";
      },
      phoneBlocked: (_conv, requestId) => {
        const ev = waiting.find((w) => w[2].requestId === requestId)?.[2] as Parameters<typeof askRisk>[0] | undefined;
        return !!ev && phoneApproveBlocked(ev as never, { setting: blockHighRisk, local: false, decision: "allow", forceHigh: !!askRisk(ev) });
      },
    });
    const steps: Obj[] = [];
    // Each key comes from its own address, so one refused caller's tries do not lock out another.
    const from: Record<string, string> = { watch: "192.168.1.30", phone: "192.168.1.31", wrong: "192.168.1.32", guest: "192.168.1.33", connector: "192.168.1.34" };
    const send = async (why: string, method: "GET" | "POST", url: string, key: string | undefined) => {
      const before = answered.length;
      const ip = key ? from[key]! : "192.168.1.35";
      const res = await app.inject({ method, url, remoteAddress: ip, headers: { host: "pc:7423", ...(key ? { authorization: `Bearer ${keys[key]}` } : {}) } });
      steps.push({ why, method, url, from: ip, ...(key ? { key } : {}), status: res.statusCode, reply: res.json() as Obj, ...(answered.length > before ? { answered: answered[before] } : {}) });
    };
    const answer = (chat: string, request: string, action: string) => `/api/watch/approvals/${chat}/${request}/${action}`;
    await send("the list", "GET", "/api/watch/approvals", "watch");
    for (const [conversationId, , ev] of waiting) {
      await send("a yes from the watch", "POST", answer(conversationId, String(ev.requestId), "approve"), "watch");
      await send("a no from the watch", "POST", answer(conversationId, String(ev.requestId), "deny"), "watch");
    }
    await send("the phone's key says yes", "POST", answer("chat1", "request-low1", "approve"), "phone");
    await send("no such step", "POST", answer("chat1", "request-none", "approve"), "watch");
    await send("another chat's step", "POST", answer("chat2", "request-low1", "approve"), "watch");
    await send("neither yes nor no", "POST", answer("chat1", "request-low1", "always"), "phone");
    for (const [why, key] of [["no key", undefined], ["a wrong watch key", "wrong"], ["a guest's key", "guest"], ["a connector's key", "connector"]] as const) {
      await send(`${why}: the list`, "GET", "/api/watch/approvals", key);
      await send(`${why}: a yes`, "POST", answer("chat1", "request-low1", "approve"), key);
    }
    await tokens.revoke(watch.id);
    steps.push({ why: "the watch is removed", remove: "watch" });
    await send("a removed watch: a yes", "POST", answer("chat1", "request-low1", "approve"), "watch");
    await app.close();
    lines.push({
      blockHighRisk,
      waiting: waiting.map(([conversationId, title, ev, control, why]) => ({ conversationId, title, event: ev, control, ...(why ? { why } : {}) })),
      at,
      steps,
    });
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
writeGolden("watch-approvals", lines);
