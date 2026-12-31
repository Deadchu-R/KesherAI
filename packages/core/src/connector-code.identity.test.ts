import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ConnectorQuery } from "@kesher/shared";
import { codeLimitsOf, geminiNote, planCodeTask } from "./connector-code.js";
import { compatInputFrom, compatReport, connectorCompatTools } from "./connector-compat-tool.js";
import { connectorToolsTools } from "./connector-tools-tool.js";
import { figmaComments, figmaFrame, figmaNodeTree, figmaPostComment, figmaTokens, parseFigmaLink } from "./figma.js";

type Reply = { status?: number; body?: unknown; bytes?: number[]; headers?: Record<string, string> };
type CompatInput = Awaited<ReturnType<ReturnType<typeof compatInputFrom>>>;

// The port lives in kesher-tools, so its fixture does too (read before golden.mjs takes the default folder).
process.env.KESHER_GOLDEN_DIR ||= fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-tools/tests/fixtures", import.meta.url));
const { readGolden, writeGolden } = await import("../../../tools/identity/golden.mjs");

test("connector_code identity", async () => {
  const cases: { op: string; in: unknown; out: unknown }[] = [];
  const add = (op: string, input: unknown, out: unknown) => cases.push({ op, in: input, out });
  const limits = codeLimitsOf({
    allowedPaths: ["apps/**", "packages/**", "docs/**"],
    forbiddenPaths: [".github/**", "pnpm-lock.yaml"],
  });
  for (const inbox of [{}, { allowedPaths: null }, { allowedPaths: ["docs/שלום/**"], forbiddenPaths: [] }]) {
    add("limits", inbox, codeLimitsOf(inbox as Parameters<typeof codeLimitsOf>[0]));
  }
  const base: ConnectorQuery = { queryId: "q-1", op: "add", kind: "code", title: "Fix the label", goal: "Change the button label in the list.", executor: "auto" };
  const narrow = { paths: ["apps/web/src/list.ts"], risk: "low", maxFiles: 2, executor: "gemini-code" } as const;
  const eligible = { ...narrow, paths: [...narrow.paths] };
  const plan = (over: Partial<ConnectorQuery>, paths = limits) => {
    const query = { ...base, ...over };
    add("plan", { query, limits: paths }, planCodeTask(query, paths));
  };
  plan({ ...eligible, check: "pnpm -s lint" });
  plan({ paths: eligible.paths });
  plan({ ...eligible, risk: "normal" });
  plan({ ...eligible, maxFiles: 5 });
  plan({ ...eligible, goal: "Rotate the auth token" });
  plan({ ...eligible, paths: ["packages/core/src/auth-gate.ts"] });
  plan({ ...eligible, goal: "Change what the hub seals for the connector" });
  for (const path of [".github/workflows/ci.yml", "pnpm-lock.yaml", "apps/web/.env", "config/server.pem", "scripts/x.sh", "packages/core/src/**"]) {
    plan({ paths: [path] });
  }
  plan({ paths: ["apps/**"] }, codeLimitsOf({ allowedPaths: ["docs/**"] }));
  plan({ paths: eligible.paths }, codeLimitsOf({}));
  plan({ ...eligible, paths: [], title: "שינוי כותרת", goal: "" });
  add("plan", { query: {}, limits: codeLimitsOf({}) }, planCodeTask({} as ConnectorQuery, codeLimitsOf({})));
  for (const [gemini, executor] of [
    [{ eligible: true }, "gemini-code"],
    [{ eligible: true }, "auto"],
    [{ eligible: false, why: "only low-risk tasks" }, "auto"],
    [{ eligible: false, why: "סיבה" }, "gemini-code"],
  ] as const) add("note", { gemini, executor }, geminiNote(gemini, executor));

  const cloud: CompatInput = { plugins: [], extensions: [], connectors: [{ id: "c", name: "Cloud", transport: "http", enabled: true, status: { id: "c", state: "needs-sign-in", tools: [] } }] };
  for (const input of [cloud, { plugins: [], extensions: [], connectors: [] }]) {
    for (const [failPlugins, failExtensions] of [[false, false], [true, false], [false, true]]) {
      const load = compatInputFrom({
        plugins: { list: async () => { if (failPlugins) throw new Error("offline"); return input.plugins; } },
        extensions: { list: async () => { if (failExtensions) throw new Error("offline"); return input.extensions; } },
        mcp: { list: () => input.connectors },
      });
      add("compatInput", { input, failPlugins, failExtensions }, await load());
    }
    const deps = { input: async () => input, now: () => 42 };
    add("compatReport", input, await compatReport(deps));
    const [tool] = connectorCompatTools(deps);
    add("compatTool", { input, at: 42 }, { risk: tool!.risk, spec: tool!.spec, result: await tool!.run({} as never, {} as never) });
  }
  const [status] = connectorToolsTools();
  for (const at of [42, 0]) {
    const clock = Date.now;
    Date.now = () => at;
    try {
      add("statusTool", { at }, { risk: status!.risk, spec: status!.spec, result: await status!.run({} as never, {} as never) });
    } finally {
      Date.now = clock;
    }
  }

  for (const link of [
    "https://www.figma.com/design/AbCdEfGhIjKlMn/My-UI?node-id=12-34&t=x",
    "https://evil.example/design/AbCdEfGhIjKlMn",
    "http://www.figma.com/design/AbCdEfGhIjKlMn",
    " https://FIGMA.com/board/AbCdEfGhIjKlMn/branch/ZyXwVuTsRq?node-id=A%3B2 ",
    "https://figma.com/file/AbCdEfGhIjKlMn?node-id=שלום",
    "https://figma.com/proto/short", "",
  ]) add("link", link, parseFigmaLink(link) ?? null);

  const key = "AbCdEfGhIjKlMn";
  const node = "1:2";
  const figma = async (op: string, replies: Reply[], message = "", replyTo?: string) => {
    const requests: unknown[] = [];
    const fake = (async (url: string | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({ url: String(url), method: init?.method ?? "GET", authenticated: headers?.["x-figma-token"] === "", redirect: init?.redirect ?? "follow", body: init?.body ?? null });
      const reply = replies[requests.length - 1];
      assert.ok(reply, "a reply for each request");
      return reply.bytes ? new Response(Uint8Array.from(reply.bytes), reply) : Response.json(reply.body ?? {}, reply);
    }) as typeof fetch;
    const run = () => {
      switch (op) {
        case "tokens": return figmaTokens("", key, fake);
        case "frame": return figmaFrame("", key, node, fake).then((bytes) => [...bytes]);
        case "comments": return figmaComments("", key, fake);
        case "post": return figmaPostComment("", key, message, replyTo, fake);
        case "tree": return figmaNodeTree("", key, node, fake);
        default: throw new Error(op);
      }
    };
    const result = await Promise.resolve().then(run).then((value) => ({ value }), (error: unknown) => ({ error: String((error as Error).message) }));
    assert.equal(requests.length, replies.length);
    add(op, { key, node, message, replyTo, replies }, { result, requests });
  };
  await figma("tokens", [
    { body: { name: "Shop UI" } }, { status: 403 },
    { body: { meta: { styles: [{ node_id: "1:1", name: "Background", style_type: "FILL" }, { node_id: node, name: "Body", style_type: "TEXT" }] } } },
    { body: { nodes: { "1:1": { document: { fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0.5 } }] } }, [node]: { document: { style: { fontFamily: "Inter" } } } } } },
  ]);
  await figma("tokens", [{ body: {} }, { body: { meta: { variables: {
    a: { name: "צבע", resolvedType: "COLOR", valuesByMode: { light: { r: 1.2, g: -1, b: 0.5 } } },
    b: { name: "Space", resolvedType: "FLOAT", valuesByMode: { first: 12, second: 20 } },
    c: { name: "Text", resolvedType: "STRING", valuesByMode: { first: "שלום" } },
    d: { name: "Ignored", resolvedType: "BOOLEAN", valuesByMode: { first: true } },
  } } } }]);
  await figma("tokens", [{ status: 404 }]);
  await figma("tokens", [{ status: 403, body: { message: "Invalid token" } }]);
  await figma("tokens", [{ body: {} }, { status: 429 }, { body: {} }]);
  const image = (url: string) => ({ body: { images: { [node]: url } } });
  const imageUrl = "https://images.figma.com/example.png";
  await figma("frame", [image(imageUrl), { bytes: [137, 80, 78, 71, 0] }]);
  await figma("frame", [image("https://example.test/example.png")]);
  await figma("frame", [image(imageUrl), { bytes: [0], headers: { "content-length": "12582913" } }]);
  await figma("frame", [image(imageUrl), { bytes: [0] }]);
  await figma("frame", [{ body: { err: "No frame" } }]);
  await figma("comments", [{ body: { comments: [
    { id: "two", message: "שלום", created_at: "2026-02-01", resolved_at: "", parent_id: "one", client_meta: { node_id: node } },
    { id: "ignored", message: 5 },
    { id: "one", message: "a".repeat(2001), created_at: "2026-01-01", user: { handle: "a".repeat(81) } },
  ] } }]);
  await figma("comments", [{ status: 403 }]);
  await figma("comments", [{ status: 429 }]);
  await figma("comments", [{ body: {} }]);
  await figma("post", [{ body: { id: "new" } }], "  שלום  ", "one");
  await figma("post", [{ body: { id: 1 } }], "hello");
  await figma("post", [{ status: 403 }], "hello");
  await figma("post", [], "   ");
  await figma("tree", [{ body: { nodes: { [node]: { document: { id: node, children: [] } } } } }]);
  await figma("tree", [{ body: { nodes: { [node]: null } } }]);
  await figma("tree", [{ status: 404 }]);

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("connector_code", cases);
  assert.deepEqual(readGolden("connector_code").map((item) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
});

