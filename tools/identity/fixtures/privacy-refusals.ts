/**
 * KS4.1 (docs/RUST_TASKS.md): a recording of what the privacy guard and business mode refuse or hide, as the TypeScript
 * does it today. Made-up names, folders, addresses and secrets only; no model, service or program is called.
 *
 * Writes `privacy-refusals.jsonl`; `packages/core/src/privacy-refusals.scenarios.test.ts` holds it to the TypeScript.
 * One line per part: `guard` (guardMessages), `code` (code-consent.ts and the guard's refusal of a folder's code),
 * `reads` (readLeaks, checkText), `routes` (`/api/privacy…`, `/api/own-network`) and `business` (the policy in force,
 * the provider registry, `/api/business`, and ComfyUI's lines). The values a secret scanner knows are written with the
 * mark "⟂" inside. business.ts's own cases are in `privacy-small.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/privacy-refusals.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The guard: the mode, the "never send" list, this computer's user name and home folder, and whether a folder's code
 *   may go to a model (all read on every request).
 * - Code consent: the settings, `path.resolve` and whether the system is Windows (the folder's key; not recorded).
 * - Routes: `config.privacy`, `saveConfig()`, the provider registry (`list`, `add`), the user's own tailnet, kesherd's
 *   answer for the two reads, `isLocalRequest`.
 * - Business: `policy.json` in the data folder, else `config.business`; the registry's names and which are local;
 *   whether Copilot is signed in; `config.activeModels`; the ready flows' `state(id)`; the chat's folder and the device
 *   that would run a heavy job.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { managedPolicy, policyCheck } from "../../../packages/core/src/business.js";
import { flowTools } from "../../../packages/core/src/chat-tools-media.js";
import { codeMayTrain, type CodeConsentSettings } from "../../../packages/core/src/code-consent.js";
import type { ConversationDeps } from "../../../packages/core/src/conversation-deps.js";
import { assertCodeMayGo, checkText, codeHeldBack, guardMessages, isPrivacySkip, readLeaks, setPrivacyGuard, type PrivacyGuardSource } from "../../../packages/core/src/privacy-guard.js";
import { copilotRoutes } from "../../../packages/core/src/routes/copilot.js";
import { fileRoutes } from "../../../packages/core/src/routes/files.js";
import { cleanNeverSend, privacyRoutes } from "../../../packages/core/src/routes/privacy.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { ProviderRegistry } from "../../../packages/providers/src/registry.js";
import type { AgentMessage } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;
const HOME = "/home/" + "Dana";
const PASSWORD = 'password: "hunter-made-up-9"';
const EMAIL = "dana.levi@made-up.co.il";
const KEY = "sk-" + "aZ3kQ9mT7pL2xV8nR4wY6sD1fG5hJ0";
const FAKE_KEY = "sk-" + "test-" + "abc123".repeat(6);

const source = (more: Partial<PrivacyGuardSource> = {}): PrivacyGuardSource => ({ mode: "ask", neverSend: ["Project Example"], username: "Dana", home: HOME, ...more });
const use = (more: Partial<PrivacyGuardSource> = {}) => setPrivacyGuard(() => source(more));
const caught = (fn: () => unknown): Obj => {
  try {
    return { out: fn() ?? null };
  } catch (e) {
    return { refused: (e as Error).message, skip: isPrivacySkip((e as Error).message) };
  }
};

function guard(): Obj {
  const user = (content: string): AgentMessage => ({ role: "user", content });
  const read = (content: string): AgentMessage => ({ role: "tool", content, toolCallId: "c1", name: "read_file" });
  const sets: Record<string, AgentMessage[]> = {
    clean: [user("hello")],
    password: [user(PASSWORD)],
    "password and email, with a system prompt": [{ role: "system", content: "sys" }, user(`${PASSWORD} ${EMAIL}`)],
    "a never-send word": [user("about Project Example")],
    "a key in a tool call's arguments": [{ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "run_command", arguments: { command: "x", env: [{ a: KEY }], n: 1 } }] }],
    "a password in a file the agent read": [user("go"), read(PASSWORD)],
    "a made-up key in a file the agent read": [user("go"), read(FAKE_KEY)],
    "only the home folder and user name in a file the agent read": [user("go"), read(`${HOME}/project/a.ts by Dana`)],
    "an email in a file the agent read, and a password in the message": [user(PASSWORD), read(EMAIL)],
  };
  const cases: Obj[] = [];
  for (const mode of ["ask", "auto-hide", "block-training-providers"] as const)
    for (const modelId of ["gemini/example", "ollama/example"])
      for (const [name, messages] of Object.entries(sets))
        for (const unattended of [false, true]) {
          use({ mode });
          cases.push({ mode, modelId, messages: name, unattended, ...caught(() => guardMessages(modelId, messages, { unattended })) });
        }
  // Which models count as ones that may train.
  use({ mode: "block-training-providers" });
  const models = ["openrouter/a/b:free", "openrouter/openrouter/free", "openrouter/a/b", "opencode-go/a-contributor-free", "opencode-go/a", "mistral/a", "fc-mistral/a", "fc-openrouter/a", "ghostcli/a", "nvidia-nim/a", "anthropic/a", "copilot/a", "lmstudio/a"];
  for (const modelId of models) cases.push({ mode: "block-training-providers", modelId, messages: "password", unattended: false, ...caught(() => guardMessages(modelId, sets.password!)) });
  return { part: "guard", source: source(), sets, cases };
}

function code(): Obj {
  const settings: Record<string, CodeConsentSettings> = {
    "nothing set": {},
    "send everywhere": { privacy: { codeToTraining: true } },
    "the task inbox's free switches": { taskInbox: { opencode: { freeTrainingOk: true } } },
    "the Gemini switch": { taskInbox: { geminiCode: { freeTrainingOk: true } } },
  };
  const cases: Obj[] = [];
  for (const [name, s] of Object.entries(settings))
    for (const modelId of ["gemini/example", "mistral/example"])
      for (const unattended of [false, true]) cases.push({ settings: name, modelId, unattended, mayTrain: codeMayTrain(s, "", modelId, unattended) });
  const refusals: Obj[] = [];
  for (const may of [true, false])
    for (const modelId of ["gemini/example", "ollama/example"])
      for (const folder of ["example-folder", undefined])
        for (const unattended of [false, true]) {
          use({ codeMayTrain: () => may });
          refusals.push({ may, modelId, folder: folder ?? null, unattended, heldBack: codeHeldBack(modelId, folder, unattended), ...caught(() => assertCodeMayGo(modelId, folder, unattended)) });
        }
  use({ codeMayTrain: () => false });
  refusals.push({ may: false, modelId: "gemini/example", folder: "example-folder", why: "the request refuses before it looks at the messages", ...caught(() => guardMessages("gemini/example", [{ role: "user", content: "hello" }], { codeFolder: "example-folder" })) });
  return { part: "code", settings, cases, refusals };
}

function reads(): Obj {
  use();
  const texts = ["", "plain", PASSWORD, `${EMAIL}\n${PASSWORD}`, FAKE_KEY, KEY, `${HOME}/a by Dana`, "Project Example"];
  return {
    part: "reads",
    source: source(),
    cases: texts.map((text) => ({ text, stops: readLeaks(text) ?? null, check: checkText("gemini/example", text), local: checkText("ollama/example", text) })),
  };
}

interface Send {
  why: string;
  method: "GET" | "PUT" | "POST";
  url: string;
  body?: unknown;
  from?: "phone";
}
const send = async (app: ReturnType<typeof Fastify>, r: Send) => {
  const res = await app.inject({ method: r.method, url: r.url, remoteAddress: r.from === "phone" ? "192.168.7.20" : "127.0.0.1", ...(r.body === undefined ? {} : { payload: r.body as Obj }) });
  return { ...r, status: res.statusCode, reply: res.json() as unknown };
};

async function routes(): Promise<Obj> {
  const privacy = { mode: "ask", neverSend: [] as string[], codeToTraining: false, codeFolders: {} as Record<string, boolean> };
  const config = { privacy: privacy as Obj };
  let saved = 0;
  const app = Fastify();
  privacyRoutes(app, { config, saveConfig: async () => void saved++, registry: { list: () => [], add: () => undefined } } as unknown as KesherServices);
  // The route set the guard to this computer's names: made-up ones from here on.
  use();
  const sends: Send[] = [
    { why: "no folder", method: "GET", url: "/api/privacy/code-folder" },
    { why: "a blank folder", method: "GET", url: "/api/privacy/code-folder?folder=%20" },
    { why: "a folder too long", method: "GET", url: `/api/privacy/code-folder?folder=${"a".repeat(1001)}` },
    { why: "a folder not asked about", method: "GET", url: "/api/privacy/code-folder?folder=example" },
    { why: "allow is not true or false", method: "PUT", url: "/api/privacy/code-folder", body: { folder: "example", allow: "yes" } },
    { why: "no folder to answer for", method: "PUT", url: "/api/privacy/code-folder", body: { allow: true } },
    { why: "a no", method: "PUT", url: "/api/privacy/code-folder", body: { folder: "example", allow: false } },
    { why: "the answer is kept", method: "GET", url: "/api/privacy/code-folder?folder=example" },
    { why: "an unknown mode is the ask mode", method: "PUT", url: "/api/privacy", body: { mode: "off" } },
    { why: "from a phone", method: "PUT", url: "/api/privacy", body: { mode: "block-training-providers", neverSend: [" Example ", "example", "a", 5, "b".repeat(201), "two"] }, from: "phone" },
    { why: "read back", method: "GET", url: "/api/privacy" },
    { why: "not a tailnet name", method: "PUT", url: "/api/own-network", body: { tailnet: "not a name" } },
    { why: "not a text", method: "PUT", url: "/api/own-network", body: { tailnet: 5 } },
    { why: "a tailnet", method: "PUT", url: "/api/own-network", body: { tailnet: "tail0000" } },
    { why: "cleared", method: "PUT", url: "/api/own-network", body: { tailnet: "" } },
    { why: "a check without a model", method: "POST", url: "/api/privacy/check", body: { text: "x" } },
    { why: "a check of a text too long", method: "POST", url: "/api/privacy/check", body: { modelId: "gemini/example", text: "a".repeat(400_001) } },
    { why: "a check", method: "POST", url: "/api/privacy/check", body: { modelId: "gemini/example", text: PASSWORD }, from: "phone" },
  ];
  const steps = [];
  for (const r of sends) {
    const step = await send(app, r);
    // A long input is named by its length.
    // A long input is named by its length; a saved folder's key is the machine's full path, so it is named too.
    steps.push(JSON.parse(JSON.stringify(step, (k, v: unknown) => (k === "codeFolders" ? { "<the folder's full path>": Object.values(v as Obj)[0] } : typeof v === "string" && v.length > 300 ? `<${v.length} characters>` : v))) as unknown);
  }
  await app.close();
  return { part: "routes", steps, saved, codeFolderAnswers: Object.values(privacy.codeFolders), neverSendMax: cleanNeverSend(Array.from({ length: 250 }, (_, i) => `word ${i}`)).length };
}

async function business(): Promise<Obj> {
  const root = await mkdtemp(join(tmpdir(), "privacy-refusals-"));
  const registry = new ProviderRegistry();
  registry.registerFactory({ type: "example", displayName: "Example", categories: ["chat"], create: (c) => ({ id: c.id, name: c.name ?? c.id, location: c.location ?? "cloud" }) as never });
  for (const [id, name, location] of [["copilot", "Copilot", "cloud"], ["example", "Example cloud", "cloud"], ["comfyui", "ComfyUI", "local"]] as const) registry.add({ id, type: "example", name, location });

  const scenarios: Obj[] = [];
  const run = async (why: string, o: { config: { enabled: boolean; allowed: string[] }; policy?: string; connected?: boolean; chat?: string }, sends: Send[]) => {
    await rm(join(root, "policy.json"), { force: true });
    if (o.policy !== undefined) await writeFile(join(root, "policy.json"), o.policy);
    const config = { business: structuredClone(o.config), activeModels: { ...(o.chat ? { chat: o.chat } : {}) } as { chat?: string } };
    // As server.ts wires it: an administrator's file wins over the settings.
    const inForce = () => managedPolicy(root) ?? config.business;
    const apply = () => registry.setPolicy(inForce().enabled ? policyCheck(inForce()) : undefined);
    apply();
    let saved = 0;
    const app = Fastify();
    await copilotRoutes(app, { config, business: inForce, businessManaged: () => !!managedPolicy(root), applyBusiness: apply, registry, copilot: { connected: !!o.connected }, saveConfig: async () => void saved++ } as unknown as KesherServices);
    const steps = [];
    for (const r of sends) steps.push(await send(app, r));
    const models = ["copilot/m", "example/m", "comfyui/m"].map((id) => ({ id, ...caught(() => void registry.resolve(id)) }));
    await app.close();
    scenarios.push({ why, ...o, steps, models, chatModel: config.activeModels.chat ?? null, saved });
  };
  const read: Send = { why: "read", method: "GET", url: "/api/business" };
  const off = { enabled: false, allowed: ["copilot"] };
  const on: Send = { why: "turn on", method: "PUT", url: "/api/business", body: { enabled: true, allowed: ["copilot", "copilot", "a b", 5] } };
  await run("off: everything is usable", { config: off, chat: "example/m" }, [read]);
  await run("turned on from a phone: refused", { config: off }, [{ ...on, from: "phone" }, read]);
  await run("turned on: the chat model moves to Copilot", { config: off, connected: true, chat: "example/m" }, [on, read]);
  await run("turned on without Copilot signed in: no chat model", { config: off, chat: "example/m" }, [on]);
  await run("an administrator's file: locked", { config: off, policy: '{"business":{"enabled":true,"allowed":["copilot"]}}', chat: "example/m" }, [read, on, { ...on, from: "phone" }]);
  await run("an administrator's file that turns it off wins too", { config: { enabled: true, allowed: [] }, policy: '{"business":{"enabled":false}}' }, [read, on]);
  await run("a broken administrator's file is not used", { config: { enabled: true, allowed: [] }, policy: "{" }, [read]);

  // ComfyUI's own lines, when the ready flows say business mode forbids it.
  const flows = { state: () => ({ allowed: false, installed: true, ready: true }) };
  const app = Fastify();
  await fileRoutes(app, { config: {}, library: { summary: () => ({ id: "c1" }) }, conversations: { workspaceOf: () => root, flows }, devices: { target: async () => ({ target: "here" }) } } as unknown as KesherServices);
  const comfy: Obj[] = [];
  for (const [route, body] of [["model3d", { image: "a.png" }], ["paint3d", { look: "red" }]] as const) {
    const step = await send(app, { why: route, method: "POST", url: `/api/conversations/c1/files/${route}`, body });
    comfy.push(step as unknown as Obj);
  }
  await app.close();
  const tools = flowTools({ flows, config: {}, translator: undefined } as unknown as ConversationDeps, []);
  for (const t of tools) {
    const out = await t.run({ prompt: "example", image: "a.png", lyrics: "[Instrumental]" }, {} as never);
    comfy.push({ tool: t.spec.name, output: out.output });
  }
  await rm(root, { recursive: true, force: true });
  return { part: "business", scenarios, comfy };
}

/** The key shapes a secret scanner knows, with a mark inside. */
const SHAPES = /sk-|PRIVATE KEY/g;
const marked = (v: unknown) => JSON.parse(JSON.stringify(v).replace(SHAPES, (m) => `${m[0]}⟂${m.slice(1)}`)) as unknown;

writeGolden("privacy-refusals", [guard(), code(), reads(), await routes(), await business()].map(marked));
setPrivacyGuard(undefined);
