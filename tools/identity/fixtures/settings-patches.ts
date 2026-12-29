/**
 * KS-03 (docs/RUST_SPLIT.md): what the app does with kesherd's patch of each settings route, on made-up settings: whether
 * it takes it (`changeFromKesherd`, `askKesherdPatch`), and the whole settings after. Every route is also given every
 * other setting and every field of a section it may change, so a route that takes too much shows.
 *
 * Writes `settings-patches.jsonl`; `packages/core/src/settings-patches.identity.test.ts` holds it to the TypeScript. The
 * `allowed` maps below are the ones the routes pass (packages/core/src/routes/*.ts); change them together. The approvals
 * routes work in their handlers and are not recorded. Host calls: none (kesherd's answer is scripted).
 *
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/settings-patches.ts`.
 */
import { createHash } from "node:crypto";
import { KesherConfigSchema, type KesherConfig } from "../../../packages/core/src/config.js";
import { inboxSettingsFromKesherd } from "../../../packages/core/src/kesherd-inbox-settings.js";
import { askKesherdPatch, changeFromKesherd, type Allowed } from "../../../packages/core/src/kesherd-settings.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const flags = (...names: string[]): Record<string, Allowed> => Object.fromEntries(names.map((n) => [n, true as const]));

const MERGED: Array<[route: string, allowed: Record<string, Allowed>]> = [
  ["/api/downloads/busy", flags("downloadSlowWhenBusy", "downloadBusyShare")],
  ["/api/downloads/concurrency", flags("maxConcurrentDownloads")],
  ["/api/downloads/limit", flags("downloadLimitMBps")],
  ["/api/downloads/parts", flags("downloadParts")],
  ["/api/downloads/verify-auto", flags("downloadVerifyBig")],
  ["/api/downloads/notify", { notifications: flags("bigDownloads") }],
  ["/api/agent-overlay/settings", flags("agentOverlay", "agentOverlayAutoMin", "agentOverlayPcMin")],
  ["/api/api-keys/settings", { apiAuth: flags("requireKeyLocally") }],
  ["/api/coach/settings", { coach: flags("learn", "modelId") }],
  ["/api/guests/settings", { remote: flags("guestDailyLimit", "guestNightAlert") }],
  ["/api/remote/devices", { remote: flags("anywhereDevicesOnly", "anywhereIdleDays") }],
  ["/api/ideas/audio-settings", { ideas: flags("keepAudio", "keepAudioDays", "audioCapGb") }],
  ["/api/media/encoders", flags("videoEncoder")],
  ["/api/vision/choice", { computer: flags("visionModel") }],
  ["/api/mcp-server", { mcpServer: flags("enabled", "allowApprovals") }],
  ["/api/user", { user: flags("name", "address") }],
  ["/api/onboarding", { onboarding: flags("done", "simple", "role") }],
  ["/api/parts/simple", { onboarding: flags("simple") }],
  ["/api/web-engine", flags("webEngine")],
  ["/api/chat/debate", { debate: flags("on", "model", "tokenBudget", "maxRevisions") }],
  ["/api/model-team", { ...flags("translator", "toolCap", "smallTurns", "shortAnswers", "shortAnswerLines", "stopOnLowMemory"), distill: flags("on"), chat: flags("runGuardAdvise", "outputFilter") }],
  ["/api/light-jobs", { light: flags("on", "tags", "query", "perHour") }],
  ["/api/model-router", { autoRoute: { ...flags("defaultAuto", "cloudKinds"), strengths: flags("*") } }],
  ["/api/settings", { quickAsk: flags("device", "largeUntil", "localModel", "daytime", "idleMinutes", "parallel", "providerCap"), ...flags("blockHighRiskPhone", "numberMatchAsk", "activeModels"), remote: flags("enabled", "keepAwake") }],
  ["/api/cpu-pool", { cpuPool: flags("enabled", "pinCcd", "keepLoaded", "translatorDevice", "maxGenerating", "ramBudgetMb", "idleWatchdog", "idleChat", "idleGate"), guard: flags("idleTranslator", "idleEmbeddings") }],
  ["/api/light-profile", { lightProfile: flags("enabled", "unloadGpu", "keepCpuPool", "pauseInbox", "reloadWhenDone", "chatOnCpu", "stopRuns", "releaseMinutes") }],
  ["/api/storage/data-drive", flags("dataDrive")],
  ["/api/remote/anywhere-mode", { remote: flags("anywhereMode") }],
  ["/api/remote/allow-funnel", { remote: flags("allowFunnel") }],
  ["/api/checkpoints", { checkpoints: flags("retentionDays", "maxGb") }],
  ["/api/claude-plugins/sandbox", { claudePlugins: flags("sandbox") }],
  ["/api/claude-plugins/auto-update", { claudePlugins: flags("autoUpdate", "autoUpdateHours") }],
  ["/api/plugins/:id", { plugins: { "*": flags("enabled") } }],
  ["/api/engines/load-rules", { engines: flags("noDayLoads") }],
  ["/api/engines/auto-setup", { engines: flags("autoInstall", "autoModelGb") }],
];

const REPLACED: Array<[route: string, key: keyof KesherConfig]> = [
  ["/api/chat-bar", "chatBar"],
  ["/api/web-filter", "webFilter"],
  ["/api/pins", "pins"],
  ["/api/permissions/auto-review", "autoReview"],
  ["/api/chat/effort", "effortCalibration"],
];

/** The settings every patch is applied to: some optional sections are absent. */
const BEFORE = {
  kesherd: { enabled: true, url: "http://127.0.0.1:9" },
  translator: "main",
  pins: ["#/images"],
  activeModels: { chat: "example/model" },
  plugins: { example: { enabled: true, settings: { a: 1 } } },
  coach: { modelId: "example/model" },
  autoRoute: { strengths: { "example/model": ["code"] } },
  quickAsk: { localModel: "a.gguf", largeUntil: 5 },
  webFilter: { safeSearch: "moderate", onion: false, blocked: ["example.com"] },
  remote: { token: "made-up-token" },
};

/** Values tried for a setting beside its own. */
const OTHER: unknown[] = [null, true, false, 0, 1, 2, 7, 50, 100_000, -1, 2.5, "", "a", "off", "main", "auto", "gpu", "f", [], ["code"], ["#/a", "#/b"], {}, { on: true }, { a: true }, { a: "b" }];

const PATCHES: Record<string, unknown[]> = {
  "/api/model-router": [{ autoRoute: { strengths: { "example/model": null } } }, { autoRoute: { strengths: { b: ["fast", "code"] } } }, { autoRoute: { strengths: { b: ["magic"] } } }, { autoRoute: {} }],
  "/api/plugins/:id": [{ plugins: { example: { enabled: false } } }, { plugins: { other: { enabled: false } } }, { plugins: { example: { settings: {} } } }, { plugins: { example: null } }, { plugins: null }],
  "/api/settings": [{ quickAsk: { largeUntil: null }, numberMatchAsk: true, remote: {} }, { activeModels: { code: "b" } }, { quickAsk: { device: "cpu" }, port: 1 }],
  "/api/light-jobs": [{ light: {} }, { light: { on: true, perHour: 601 } }],
  "/api/task-inbox/settings": [
    { taskInbox: { fetchMinutes: 10, hangMinutes: 0, model: "", stuckStop: { minutes: 20 } } },
    { taskInbox: { hangMinutes: 5 } },
    { taskInbox: { ghostcli: { parallel: 4, hours: [1, 2] }, opencode: { dailyCap: "none" }, claude: { effort: "" } } },
    { taskInbox: { ghostcli: { enabled: false } } },
    { taskInbox: { claude: { askRun: false } } },
    { taskInbox: { enabled: true } },
    { taskInbox: { fetchMinutes: 10, paused: false } },
    { taskInbox: { stuckStop: { ownerDay: "2026-12-29" } } },
    { taskInbox: { codex: { enabled: true } } },
  ],
};

async function main(): Promise<void> {
  const full = () => KesherConfigSchema.parse(structuredClone(BEFORE));
  const sample = full() as unknown as Obj;
  const lines: Obj[] = [{ part: "before", before: BEFORE }];
  let patch: unknown;
  process.env.KESHERD_TOKEN = "made-up-token-0123456789";
  globalThis.fetch = (async () => new Response(JSON.stringify({ patch }))) as typeof fetch;

  const run = async (route: string, given: unknown, apply: (s: Pick<KesherServices, "config" | "paths" | "kesherd">) => Promise<boolean>) => {
    patch = given;
    const s = { config: full(), paths: { root: "/data" } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
    const ok = await apply(s);
    lines.push({ part: "patch", route, patch: JSON.parse(JSON.stringify(given)), ok, ...(ok ? { sha: createHash("sha256").update(JSON.stringify(s.config)).digest("hex").slice(0, 16) } : {}) });
  };

  /** Each setting and field the route may touch with many values, and every one it may not with a few. */
  const attempts = (allowed: Record<string, Allowed>): unknown[] => {
    const out: unknown[] = [{}, { nothing: 1 }];
    for (const key of new Set([...Object.keys(KesherConfigSchema.shape), ...Object.keys(allowed)])) {
      const may = allowed[key];
      const own = sample[key];
      if (!may) {
        out.push({ [key]: own ?? true });
        continue;
      }
      for (const v of [own, ...OTHER]) if (v !== undefined) out.push({ [key]: v });
      if (may === true) continue;
      const section = (own ?? {}) as Obj;
      for (const field of new Set([...Object.keys(section), ...Object.keys(may), "nothing"])) {
        if (field === "*") continue;
        const tries = Object.hasOwn(may, field) || Object.hasOwn(may, "*") ? [section[field], ...OTHER] : [section[field] ?? true, null];
        for (const v of tries) if (v !== undefined) out.push({ [key]: { [field]: v } });
      }
    }
    return out;
  };

  for (const [route, allowed] of MERGED) {
    for (const given of [...attempts(allowed), ...(PATCHES[route] ?? [])]) await run(route, given, (s) => changeFromKesherd(route, {}, allowed, s));
  }
  for (const given of PATCHES["/api/task-inbox/settings"]!) {
    // The route's body is what the patch changes, so the fields named are the patch's.
    await run("/api/task-inbox/settings", given, (s) => inboxSettingsFromKesherd((given as { taskInbox: unknown }).taskInbox, s));
  }
  for (const [route, key] of REPLACED) {
    for (const v of [sample[key], ...OTHER, ["#/a"], { safeSearch: "strict", onion: true, blocked: [] }, { safeSearch: "x" }]) {
      if (v === undefined) continue;
      await run(route, { [key]: v }, async (s) => {
        const got = await askKesherdPatch(route, {}, [key], s);
        if (got) Object.assign(s.config, got);
        return !!got;
      });
    }
    await run(route, { [key]: sample[key] ?? [], port: 1 }, async (s) => !!(await askKesherdPatch(route, {}, [key], s)));
    await run(route, {}, async (s) => !!(await askKesherdPatch(route, {}, [key], s)));
  }
  writeGolden("settings-patches", lines);
  console.log(`${lines.length} cases`);
}
await main();
