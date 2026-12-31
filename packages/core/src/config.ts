import { randomBytes } from "node:crypto";
import { mkdir, readFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isOwnNetworkUrl, setOwnTailnet } from "@kesher/providers";
import { branding, NO_DAILY_LIMIT } from "@kesher/shared";
import { migrateGameMode } from "./heavy-app.js";
import { migrateCpuSafety } from "./cpu-safety.js";
import { keepLastGood, readStoredConfig } from "./config-recovery.js";
import { writeFileSafe } from "./replace-file.js";
import { keepInstalledValues, KEPT_DEFAULTS, type KeptDefault } from "./config-keep.js";

/** A daily threshold: a whole number up to `max`, or "no limit" (shared daily-limit.ts). */
const dailyCapValue = (max: number) => z.union([z.number().int().min(0).max(max), z.literal(NO_DAILY_LIMIT)]);

/** One provider as stored in the config file. Mirrors `ProviderConfig`. */
const StoredProviderSchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  location: z.enum(["local", "server", "cloud"]).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A stored weekly schedule (schedule.ts): the weekly shape ({ enabled, rows }) and the old one-window shape
 * ({ enabled, from, to }, migrated by normalizeSchedule). Used by the autonomous hours, the update hours and the quiet hours.
 */
const weeklyScheduleSchema = (() => {
  const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
  const row = z.object({ id: z.string().regex(/^[\w-]{1,40}$/), enabled: z.boolean().default(true), days: z.array(z.number().int().min(0).max(6)).max(7), from: time, to: time, label: z.string().optional() });
  return z.object({ enabled: z.boolean().default(false), from: time.optional(), to: time.optional(), rows: z.array(row).max(20).optional() });
})();

/**
 * Schema of `config.json` in the data folder. Every field has a default, so
 * an empty file (or no file) is a valid config.
 */
export const KesherConfigSchema = z.object({
  /** How far this file is through the kept old defaults (config-keep.ts). */
  defaultsKept: z.number().int().min(0).default(0),
  /** Port of the core server. */
  port: z.number().int().default(branding.defaultPort),
  providers: z.array(StoredProviderSchema).default([]),
  /** Hugging Face access token, for gated repos. */
  huggingFaceToken: z.string().optional(),
  /**
   * Free cloud helpers (free-cloud.ts): Groq, OpenRouter (:free), Cloudflare Workers AI, Mistral and Zhipu with keys the
   * user enters (kept as the connections' sealed `apiKey`). The order they are tried in, which are switched off, whether
   * a chat may use them when its local model is busy (off by default) and background work may (on), and the model each
   * one uses (empty: its free default).
   */
  freeCloud: z
    .object({
      order: z.array(z.string().max(40)).max(20).default([]),
      disabled: z.array(z.string().max(40)).max(20).default([]),
      chatFallback: z.boolean().default(false),
      backgroundFallback: z.boolean().default(true),
      models: z.record(z.string().max(40), z.string().max(120)).default({}),
      /** Cloudflare's account id (part of its address; not a secret). */
      cloudflareAccountId: z.string().max(64).optional(),
      /** Zhipu: the mainland portal or the international z.ai. */
      zhipuRegion: z.enum(["cn", "global"]).default("global"),
    })
    .prefault({}),
  comfyui: z
    .object({
      /** ComfyUI's `models` folder. When set, image downloads go to its sub-folders. */
      modelsDir: z.string().optional(),
      /** The user's own ComfyUI folder for KesherAI to start (empty: KesherAI's own copy). */
      folder: z.string().optional(),
      /** Port KesherAI starts ComfyUI on. */
      port: z.number().int().default(8188),
      /** Start ComfyUI when KesherAI starts. */
      autoStart: z.boolean().default(false),
      /** The graphics card (index, PCI order) ComfyUI runs on; unset: all cards (ComfyUI picks). */
      gpu: z.number().int().min(0).max(15).optional(),
    })
    .prefault({}),
  engines: z
    .object({
      /** Path of the `llama-server` binary from llama.cpp. */
      llamaServerPath: z.string().optional(),
      /** Port KesherAI starts llama-server on. */
      llamaServerPort: z.number().int().default(8081),
      /** Extra arguments, e.g. `["-c", "8192"]`. `--jinja` (tool calling) is always added; the GPU layers are fitted by llama.cpp (see LlamaEngine.gpuArgs). */
      llamaServerArgs: z.array(z.string()).default([]),
      /** llama.cpp release tag KesherAI installed, e.g. `b6500`. */
      llamaVersion: z.string().optional(),
      /** Which build of llama.cpp is installed ("Linux, CPU", "Linux, Vulkan (…)"): a CPU build is replaced when a card shows up. */
      llamaBuild: z.string().optional(),
      /** The GGUF file loaded last, loaded again on start-up when `autoLoadLast` is on. */
      lastModel: z.string().optional(),
      autoLoadLast: z.boolean().default(true),
      /** No local model loads on its own between 08:00 and 23:00 unless the user acted (load-rules.ts); false: allowed by day too. */
      noDayLoads: z.boolean().default(true),
      /** Install the llama.cpp build for this computer's hardware by itself when it is missing (unset: on; false: only by hand). */
      autoInstall: z.boolean().optional(),
      /** Consent for the starter chat model: the biggest download in GB that starts by itself when no chat model is set up (unset or 0: ask first). */
      autoModelGb: z.number().min(0).max(200).optional(),
      /** The last model was unloaded for being unused (or stopped by hand): not loaded again at start-up, only when a
       * request needs it (an update's restart filled the graphics card again with a model nobody was using). */
      lastUnloaded: z.boolean().optional(),
      /** The embedding model file the built-in engine runs for search by meaning. */
      embedModel: z.string().optional(),
      /**
       * The embedding engine's host-RAM prompt cache (`--cache-ram`, MiB; 0 = none). Small by default (18.12): it
       * once got the chat engine's 20 GB, but embeddings are short and seldom repeat. Up to 20480.
       */
      embedCacheMiB: z.number().int().min(0).max(20_480).default(1024),
      /** How many chats the built-in engine answers at the same time (llama-server slots). */
      // One chat at a time by default: the whole context for it (Roee, Nov 11). Settings → Computer offers up to 8.
      parallel: z.number().int().min(1).max(8).default(1),
      /** Multi-token prediction: tokens guessed ahead (unset: 2; 0: off). */
      mtpDraft: z.number().int().min(0).max(16).optional(),
      /** "Speed up with lookup decoding" (n-gram guesses from the chat itself; unset: on where the engine has it). */
      lookup: z.boolean().optional(),
      /** "Keep chats' prompts in RAM" (llama.cpp's host-RAM prompt cache; unset: on, 20 GB on a 64 GB computer; false: off). */
      ramCache: z.boolean().optional(),
      /** A fixed engine slot per agent kind (main, helper, other) on one shared context pool (unset: off until measured on the PC). */
      kindSlots: z.boolean().optional(),
      /** A small draft model file (e.g. 0.5B of the same family) for speculative decoding (unset: off). Not used with pictures, temperature above 0.8 or strict JSON. */
      draftModel: z.string().optional(),
      /** Graphics memory llama.cpp leaves free when it fits a model (MiB; unset: 2048), for a game or editor on the same card. */
      fitTargetMiB: z.number().int().min(512).max(16384).optional(),
      /** The context memory's type (unset: 8 bits). Set by calibration or by hand. */
      kvType: z.enum(["f16", "q8_0", "q4_0"]).optional(),
      /** Step the context memory down from 8 to 4 bits only when the context would not fit (unset: on; false: never). Own arguments and kvType win. */
      kvAuto: z.boolean().optional(),
      /** Load settings per model file (its name): context, context memory, expert layers on the processor, more arguments. */
      modelSettings: z
        .record(
          z.string(),
          z.object({
            ctx: z.number().int().optional(),
            kv: z.enum(["f16", "q8_0", "q4_0"]).optional(),
            cpuMoe: z.number().int().optional(),
            flash: z.enum(["on", "off"]).optional(),
            extra: z.array(z.string()).optional(),
            samplingOff: z.boolean().optional(),
          }),
        )
        .default({}),
      /** Calibration results, by model file name and graphics card (calibrate.ts). */
      calibrations: z.record(z.string(), z.object({ at: z.string(), gpu: z.string(), rows: z.array(z.object({ kv: z.enum(["f16", "q8_0", "q4_0"]), depth: z.number(), read: z.number().optional(), write: z.number().optional() })), kv: z.enum(["f16", "q8_0", "q4_0"]) })).prefault({}),
      /** "Tune for this PC" results for mixture-of-experts models, by model file name (routes/moe-tune.ts). */
      moeTunings: z
        .record(
          z.string(),
          z.object({
            at: z.string(),
            /** The llama.cpp build the numbers were measured with (a new build can change them). */
            build: z.string(),
            nCpuMoe: z.number().int(),
            source: z.enum(["plan", "sweep"]),
            tg: z.number().optional(),
            pp: z.number().optional(),
            fits: z.boolean(),
            rows: z.array(z.object({ nCpuMoe: z.number().int(), pp: z.number().optional(), tg: z.number().optional(), failed: z.boolean().optional() })).default([]),
            reason: z.object({ he: z.string(), en: z.string() }),
          }),
        )
        .prefault({}),
      /** How models use the graphics cards (see gpus.ts). */
      gpus: z
        .object({
          mode: z.enum(["auto", "fastest", "all"]).default("auto"),
          use: z.array(z.number().int().min(0)).optional(),
          split: z.array(z.number().positive()).optional(),
          main: z.number().int().min(0).optional(),
        })
        .prefault({}),
    })
    .prefault({}),
  /** Where KesherAI downloads models. Defaults to `models` in the data folder. */
  modelsDir: z.string().optional(),
  /** Where self-work makes its copies of a project (a folder per run). Defaults to `<project>-self-work` next to it. */
  selfWorkDir: z.string().optional(),
  /**
   * Where agent worktrees (task inbox runs, code chats, self-work) are made. Each holds its own packages (GBs), so by
   * default a `worktrees` folder next to the models folder when that is on another drive than Windows; else inside
   * each project (`.kesher/worktrees`). See session-worktrees.ts `resolveWorktreesDir`.
   */
  worktreesDir: z.string().optional(),
  /**
   * The local model carries "local ok" tasks while Claude cools down (cooldown-handoff.ts): on, the project and its
   * check self-work uses (chosen on the computer), tasks per day and per run.
   */
  cooldownHandoff: z
    .object({
      enabled: z.boolean().default(true),
      repo: z.string().default(""),
      check: z.string().default(""),
      dailyCap: z.number().int().min(1).max(50).default(6),
      batch: z.number().int().min(1).max(10).default(3),
    })
    .prefault({}),
  /** The folder for heavy things on another drive (engines, the worker's data, Unreal builds, outputs move there). */
  heavyDir: z.string().optional(),
  /** The bulky data drive (data-drive.ts): `auto` (Windows: the non-system fixed drive with the most free space, over 100 GB), `system`, or a drive id such as `E:`. */
  dataDrive: z.string().max(80).default("auto"),
  /** Heavy folders copied and waiting for the next start to finish moving (heavy-folder.ts). */
  heavyPending: z.array(z.object({ name: z.enum(["engines", "worker", "unreal", "outputs"]), to: z.string() })).default([]),
  /** Other folders with models (from "Scan computer" or added by hand). KesherAI only reads them. */
  modelFolders: z.array(z.object({ folder: z.string(), source: z.string() })).default([]),
  /**
   * Permanent approvals: run a tool without asking, in one conversation, with
   * one model, or everywhere. Dangerous commands always ask anyway.
   */
  permissions: z
    .array(
      z.object({
        tool: z.string(),
        scope: z.enum(["conversation", "model", "everywhere"]),
        conversationId: z.string().optional(),
        modelId: z.string().optional(),
        createdAt: z.string().optional(),
        /** Ends at this time (ISO); none = for good. */
        until: z.string().optional(),
        /** For a command tool: only commands that start with this (e.g. "pnpm test"); none = any command. */
        command: z.string().optional(),
        /** Where it holds (approval-grants.ts): `folder:<path>`, `site:<host>` or `app:<name>`; none = anywhere. */
        target: z.string().max(400).optional(),
      }),
    )
    .default([]),
  /**
   * Helpers in the chat (Settings > Helpers; docs/RESEARCH_LOG.md, "Helper agents in the chat"): the model per type
   * (`auto`, `inherit`, `small`, `strong` or a model id), steps per type, how many at once (absent = by the card),
   * the time cap, and per project folder whether a cloud helper may read its files (asked once).
   */
  helpers: z
    .object({
      models: z.object({ lookup: z.string().default("auto"), research: z.string().default("auto"), build: z.string().default("auto") }).prefault({}),
      steps: z.object({ lookup: z.number().int().min(2).max(60).default(8), research: z.number().int().min(2).max(60).default(20), build: z.number().int().min(2).max(60).default(30) }).prefault({}),
      atOnce: z.number().int().min(1).max(4).optional(),
      minutes: z.number().int().min(1).max(60).default(10),
      cloudProjects: z.record(z.string(), z.boolean()).prefault({}),
    })
    .prefault({}),
  /** Active model per category id, e.g. `{ "chat": "llamacpp/Qwen3-8B-Q4_K_M", "image": "comfyui/flux1-dev.safetensors" }`. */
  activeModels: z.record(z.string(), z.string()).prefault({}),
  /** Google Drive sign-in. The client id defaults to the one in branding.config.ts. */
  google: z
    .object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      refreshToken: z.string().optional(),
      email: z.string().optional(),
      /** The account's name and picture, for the account button. */
      name: z.string().optional(),
      picture: z.string().optional(),
      folderId: z.string().optional(),
      /** The folder the user chose on the Google Drive card for saved files and design batches. */
      saveFolder: z.object({ id: z.string(), name: z.string() }).optional(),
      lastSync: z.string().optional(),
      lastError: z.string().optional(),
      /** Deletes here that the cloud has not taken yet (`kind/id`). */
      pendingDeletes: z.array(z.string()).optional(),
      services: z.array(z.enum(["gmail", "calendar", "drive", "sync"])).optional(),
    })
    .prefault({}),
  /** Unity projects the user added (worked on through Unity's CLI). */
  unity: z
    .object({
      projects: z.array(z.string()).default([]),
      active: z.string().optional(),
    })
    .prefault({}),
  /** Checkpoints around engine writes (game-checkpoints.ts): how long and how much the store keeps. */
  gameCheckpoints: z
    .object({
      days: z.number().int().min(1).max(3650).default(30),
      maxMB: z.number().int().min(50).max(1_000_000).default(4096),
    })
    .prefault({}),
  /** Talking to KesherAI from Telegram through the user's own bot (telegram.ts). */
  telegram: z
    .object({
      enabled: z.boolean().default(false),
      token: z.string().optional(),
      chats: z.array(z.number()).default([]),
      chatInfo: z.record(z.string(), z.object({ name: z.string(), pairedAt: z.string() })).prefault({}),
      conversations: z.record(z.string(), z.string()).prefault({}),
      approveCommands: z.boolean().default(false),
    })
    .prefault({}),
  /** How the app looks (checked by cleanAppearance in @kesher/shared), and the last looks for Undo. */
  appearance: z.record(z.string(), z.unknown()).prefault({}),
  appearanceHistory: z.array(z.record(z.string(), z.unknown())).default([]),
  /**
   * Kesher Cloud hub (hub-client.ts): off until the user turns it on. `token` (the device token) and `key` (this PC's
   * private key, JWK) are secrets: written encrypted, never sent to a page or logged.
   */
  hub: z
    .object({
      enabled: z.boolean().default(false),
      url: z.string().max(300).optional(),
      deviceId: z.string().max(64).optional(),
      token: z.string().max(200).optional(),
      key: z.string().max(1000).optional(),
      /** What this PC accepts from the hub (per-device opt-in; no tasks until turned on). */
      optIn: z
        .object({
          appear: z.boolean().default(true),
          acceptTasks: z.boolean().default(false),
          acceptLocal: z.boolean().default(false),
          acceptAntigravity: z.boolean().default(false),
          reportLinks: z.boolean().default(false),
          /** Live agent activity to the owner's phones (sealed metadata), and with it the touched files' names. */
          reportActivity: z.boolean().default(false),
          reportFileNames: z.boolean().default(false),
          /** "Claude connector may read and run" (hub-connector.ts): the hub may ask this PC, sealed, for its tasks and Run them. */
          connector: z.boolean().default(false),
        })
        .prefault({}),
      /**
       * Send this PC's cloud providers (with their keys) sealed to the owner's phones through the hub, so a phone keeps a
       * current copy and can use them while the PC is off. Off by default; the hub never sees a key.
       */
      sendProviders: z.boolean().default(false),
      /**
       * The phones that were sent providers (device id and public key only, never a key): so a phone offline when the
       * switch went off, or a PC restart, still gets the "forget" later, and keys go only to that same key (hub-client.ts).
       */
      providerPhones: z.array(z.object({ id: z.string().max(64), publicKey: z.string().max(200) })).max(20).default([]),
      /**
       * Fallback, off by default: also trust the first presence entry of a phone (its key is then pinned) even when the
       * owner did not approve it by turning `sendProviders` on. The stricter default sends keys only to approved phones.
       */
      providersPinOnFirstSend: z.boolean().default(false),
      /**
       * Backup relays (Settings › Kesher Cloud › Backup relays; @kesher/shared relay-transport.ts): the Ably API key,
       * and the Supabase project URL and anon key. The two keys are secrets: written encrypted, never sent to a page,
       * the hub or a log; the paired phones get them only inside a sealed `relays` message.
       */
      relays: z
        .object({
          ablyKey: z.string().max(300).optional(),
          supabaseUrl: z.string().max(200).optional(),
          supabaseKey: z.string().max(1200).optional(),
        })
        .prefault({}),
      /**
       * The paired devices' public keys (not secrets), kept from presence so the backup relays work when the PC starts
       * while the hub is down (relay-failover.ts).
       */
      peers: z.array(z.object({ id: z.string().max(64), kind: z.string().max(20), publicKey: z.string().max(200) })).max(20).default([]),
      /** Each backup relay's messages this month (counted locally, for the 80% rule; `month` is "2026-11", UTC). */
      relayUse: z.object({ month: z.string().max(7).default(""), ably: z.number().default(0), supabase: z.number().default(0) }).prefault({}),
      /** Hub task ids whose result was already sent back. */
      reported: z.array(z.string().max(64)).default([]),
      /** Task-inbox reports already sent, as "<phone>/<task>" → a short hash of what was sent (only changes go again). */
      inboxSent: z.record(z.string().max(140), z.string().max(40)).default({}),
    })
    .prefault({}),
  /**
   * The task inbox (inbox-runner.ts; Settings > Task inbox): off until turned on. Antigravity runs only on the user's
   * own Run (on the PC, or the answer to the PC's ask on the paired phone). Defaults from Roee (2026-11-19): 10
   * Antigravity tasks a day, Gemini's default model.
   */
  taskInbox: z
    .object({
      enabled: z.boolean().default(false),
      paused: z.boolean().default(false),
      // Which engine runs the inbox (TR11, task-engine-switch.ts); unset is the app. Set in config.json or by the card's
      // tasks group (rust-groups/tasks.ts); it
      // counts only with `kesherd.enabled`, from the next start of the app.
      engine: z.enum(["app", "kesherd"]).optional().catch(undefined),
      repo: z.string().max(500).optional(),
      branch: z.string().max(60).default("kesher-inbox"),
      fetchMinutes: z.number().int().min(1).max(120).default(5),
      dailyCap: dailyCapValue(500).default(10),
      // Checks run after every code task on top of its own (12.12: a night's merges broke typecheck and lint).
      // Unset: the project's own test/check command (project-check.ts).
      baseCheck: z.string().max(200).optional(),
      // Batch API (batch-runner.ts, r-20261205-236): night research through a provider's batch endpoint; spends API money, so off.
      batchApi: z.boolean().default(false),
      // OpenCode Go (inbox-runner.ts): the flat coding plan that takes S/M code tasks while Antigravity is out.
      opencode: z
        .object({
          enabled: z.boolean().default(true),
          small: z.string().max(120).default("opencode-go/mimo-v2.6-flash"),
          strong: z.string().max(120).default("opencode-go/mimo-v2.6-pro"),
          dailyCap: dailyCapValue(100).default(15),
          // Free models first (Beam Free), outside the daily cap.
          useFree: z.boolean().default(true),
          // A flat-rate relay (GhostCLI) for heavy tasks without sensitive content; used only when its connection has a key.
          useRelay: z.boolean().default(true),
          // Free services that may train on prompts (Gemini free, Mistral, NVIDIA, OpenCode Contributor): only low-risk non-security tasks go there (safeForTrainingProvider); off stops them.
          freeTrainingOk: z.boolean().default(false),
          thinking: z.enum(["low", "high", ""]).default("low"),
        })
        .prefault({}),
      // GhostCLI (inbox-runner.ts): the flat-rate relay as its own executor (27.11), with its own cap and model order. The cap is
      // KesherAI's own (Roee: raise such caps a lot): up to 1000 a day, 300 by default (12.12: 120 was reached by 08:20).
      ghostcli: z
        .object({
          enabled: z.boolean().default(true),
          dailyCap: dailyCapValue(1000).default(300),
          models: z.array(z.string().max(120)).max(10).default([]),
          // Heavy OpenCode tasks without sensitive content go to GhostCLI; absent: the older opencode.useRelay decides.
          takeHeavy: z.boolean().optional(),
          // Run only in the 3-hour bands where it works well (learned, or the manual `hours`); off = every hour.
          goodHoursOnly: z.boolean().default(true),
          // Tasks that run at once, each in its own worktree (1–12; more than 3 drew "too many requests" once).
          parallel: z.number().int().min(1).max(12).default(3),
          hours: z.array(z.number().int().min(0).max(7)).max(8).optional(),
          thinking: z.enum(["low", "high", ""]).default("low"),
        })
        .prefault({}),
      // Gemini code (inbox-runner.ts): the free AI Studio Gemini key as a code executor for S/M tasks without sensitive content.
      geminiCode: z
        .object({
          enabled: z.boolean().default(true),
          // A Gemini Flash model of the "gemini" connection (`gemini/<id>`).
          model: z.string().regex(/^gemini\/[\w.:-]+$/).max(120).default("gemini/gemini-2.5-flash"),
          dailyCap: dailyCapValue(500).default(30),
          // The free tier may train on prompts: only low-risk non-security tasks go there; off stops them.
          freeTrainingOk: z.boolean().default(false),
          thinking: z.enum(["low", "high", ""]).default("low"),
        })
        .prefault({}),
      // Gemini chat (chat-code.ts): a chat agent of the Gemini connector takes small low-risk code tasks and sends diffs.
      geminiChat: z
        .object({
          enabled: z.boolean().default(true),
          dailyCap: dailyCapValue(200).default(60),
        })
        .prefault({}),
      // Claude Code on this PC (claude-exec.ts): the user's own subscription; Run tap per task by default.
      claude: z
        .object({
          enabled: z.boolean().default(true),
          askRun: z.boolean().default(true),
          pullUnstarted: z.boolean().default(true),
          // The old `dailyCap` (removed 11.12) is still accepted in old config files: the object drops unknown keys.
          fiveHourMax: z.number().int().min(10).max(100).default(80),
          weekMax: z.number().int().min(10).max(100).default(85),
          model: z.string().max(80).default("sonnet"),
          effort: z.enum(["low", "medium", "high", ""]).default("medium"),
          // Per-task caps (r-20261220-73): turns (`--max-turns`), total tokens with cache reads (0: off), identical check failures (0: off).
          maxTurns: z.number().int().min(5).max(500).default(80),
          maxTokens: z.number().int().min(0).max(2_000_000_000).default(0),
          sameFailureStop: z.number().int().min(0).max(10).default(2),
          cheapSmall: z.boolean().default(true),
        })
        .prefault({}),
      // OpenAI Codex CLI on this PC (codex-exec.ts; the ChatGPT Plus trial, 14.12): off until Roee turns it on after `codex login`.
      codex: z
        .object({
          enabled: z.boolean().default(false),
          dailyCap: dailyCapValue(1000).default(500),
          parallel: z.number().int().min(1).max(12).default(3),
          /** Code tasks: Sol at medium (Roee 14.12; empty = Codex's own default, Astra, which ate the plan). */
          model: z.string().max(80).default("gpt-6.2-sol"),
          effort: z.enum(["low", "medium", "high"]).default("medium"),
          /** Quick answers: the code model unless set, at low. */
          askModel: z.string().max(80).default(""),
          askEffort: z.enum(["low", "medium", "high"]).default("low"),
          takeHeavy: z.boolean().default(false),
          pull: z.boolean().default(true),
          askCap: dailyCapValue(2000).default(300),
        })
        .prefault({}),
      // Quota failover (quota-failover.ts): waiting tasks move to an executor with quota left; the two fallback orders.
      failover: z
        .object({
          enabled: z.boolean().default(true),
          moveManual: z.boolean().default(true),
          askFirst: z.boolean().optional(),
          code: z.array(z.enum(["ghostcli", "opencode", "gemini-code", "antigravity", "local"])).max(5).optional(),
          research: z.array(z.enum(["gemini", "ghostcli", "antigravity"])).max(3).optional(),
        })
        .optional(),
      // Alerts to Claude through the lead channel when failures repeat (lead-alerts.ts): off unless turned on.
      leadAlerts: z
        .object({ on: z.boolean().optional(), count: z.number().int().min(2).max(20).optional(), windowMin: z.number().int().min(5).max(1440).optional() })
        .optional(),
      // The lead's morning pass over the board (lead-morning.ts): proposals only, off unless turned on; time is HH:MM.
      leadMorning: z.object({ on: z.boolean().optional(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }).optional(),
      // Hand partial work to the next agent (task-handoff.ts): on unless turned off.
      handoff: z.boolean().optional(),
      // How much the local model thinks in a self-work run (selfWorkThinking); absent: low.
      localThinking: z.enum(["low", "high", ""]).optional(),
      // A screen change opens a design task by itself (design-auto.ts): on unless turned off.
      autoDesign: z.boolean().optional(),
      // Hours an Antigravity task waits for the Run tap before it moves to an automatic executor (0 = off; absent: 12).
      moveStaleHours: z.number().min(0).max(168).optional(),
      // Where such a task goes, in order (staleChainOf in quota-failover.ts; absent: GhostCLI → auto → Claude).
      staleChain: z.array(z.enum(["ghostcli", "opencode", "gemini-code", "local", "auto", "claude"])).max(6).optional(),
      // The task dispatcher (dispatch-order.ts): queue order and "auto" routing; off = the order and routing from before it.
      dispatch: z
        .object({
          on: z.boolean().default(true),
          exploration: z.number().min(0).max(1).default(0.3),
          // The small CPU model (D3): a GGUF file name in the models folder; unset = off.
          model: z.string().regex(/^[\w.+-]{1,200}$/).optional(),
          threads: z.number().int().min(1).max(16).default(4),
        })
        .optional(),
      maxMinutes: z.number().int().min(1).max(480).default(120),
      stallMinutes: z.number().int().min(1).max(120).default(10),
      maxRequests: z.number().int().min(1).max(1000).default(80),
      // The no-progress watchdog (inbox-runner.ts releaseHung): minutes with no new step before a running task is aborted as hung; 0 = off.
      hangMinutes: z.number().int().refine((n) => n === 0 || (n >= 10 && n <= 240), "0 or 10-240").default(45),
      // "Stop what is stuck" (shared stuck-stop.ts): on unless false; minutes without progress (default 15); ownerDay = the local day the owner turned it on for the whole day.
      stuckStop: z.object({ enabled: z.boolean().optional(), minutes: z.number().int().min(1).max(120).optional(), ownerDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional(),
      model: z.string().max(80).default(""),
      // Unset: the project's own code folders (project-layout.ts) while detectPaths is on, else the standing list.
      allowedPaths: z.array(z.string().max(120)).max(40).optional(),
      // Off for installs from before the detection (config-keep.ts).
      detectPaths: z.boolean().default(true),
      forbiddenPaths: z.array(z.string().max(120)).max(60).optional(),
      commands: z.array(z.string().max(120)).max(40).optional(),
      askBeforeNext: z.object({ antigravity: z.boolean().default(true), local: z.boolean().default(false) }).prefault({}),
      // Autonomous work hours (shared autonomous-hours.ts + schedule.ts): absent = off, so every other install is unchanged.
      // Reads the weekly shape ({ enabled, rows }) and the old one-window shape ({ enabled, from, to }, migrated by normalizeSchedule).
      autonomousHours: weeklyScheduleSchema.optional(),
      // Update hours (shared schedule-uses.ts): when a waiting update may install by itself. Absent = always (as before).
      updateHours: weeklyScheduleSchema.optional(),
      // Wait after an Antigravity run that failed quickly, before a remote start (agy-start.ts; absent: 90 s, 0: off).
      agyRestartGapSec: z.number().int().min(0).max(3600).optional(),
      // Restart a lead that did not come back after a KesherAI restart as a headless Claude Code run (off unless true).
      leadAutoResume: z.boolean().optional(),
      // The night self-check (night-self-check.ts): every 20 min, 23:00-08:00, no model; on unless false.
      nightSelfCheck: z.boolean().optional(),
      // Research → tasks loop (research-tasks.ts): on unless turned off.
      loop: z.boolean().optional(),
      // The work feeder (work-feeder.ts): next tasks for Codex, GhostCLI and Claude Code; off unless the owner turns it on.
      feeder: z.boolean().optional(),
      // The autonomy loop's code half (autonomy.ts): PRs, CI gate, auto-merge of small tasks, self-release (dry run first).
      autonomy: z
        .object({
          prs: z.boolean().optional(),
          autoMerge: z.boolean().optional(),
          maxFiles: z.number().int().min(1).max(50).optional(),
          maxLines: z.number().int().min(10).max(5000).optional(),
          release: z.enum(["off", "dry-run", "on"]).optional(),
          releaseAfter: z.number().int().min(1).max(50).optional(),
          releaseHours: z.number().int().min(1).max(168).optional(),
        })
        .optional(),
      // Install a ready update by itself when nothing would be cut off (install-when-free.ts): on unless turned off.
      installWhenFree: z.boolean().optional(),
      // An AI-converted engine plugin installs by itself into matching projects (engine-conversion routes): on unless off.
      autoInstallConverted: z.boolean().optional(),
      notWhileGame: z.boolean().default(true),
      notWhileEditor: z.boolean().default(true),
      gpuBusyPercent: z.number().int().min(0).max(100).default(40),
    })
    .prefault({}),
  /**
   * Tasks on all your devices (tasks-sync.ts): the task inbox's tasks and runs kept as sealed records in the hidden
   * KesherAI folder of the user's own Google Drive. Off until turned on (on this PC only).
   */
  tasksSync: z.object({ enabled: z.boolean().default(false), workList: z.boolean().default(true) }).prefault({}),
  /**
   * kesherd (docs/KESHERD.md): the Rust service beside the app, first slice. When on, the health page asks a running
   * kesherd for its version (kesherd-probe.ts). The desktop app starts its own kesherd when the program is there
   * (apps/desktop/src/kesherd-launch.ts: a free loopback port, a fresh token in memory only). For one started by hand,
   * `url` must be a loopback address (unset: KESHERD_URL, else http://127.0.0.1:7429); the token is only read from the
   * KESHERD_TOKEN environment variable.
   */
  kesherd: z.object({
    enabled: z.boolean().default(false),
    url: z.string().max(200).optional(),
    /** Open chats are owned by kesherd's SessionHost (session-host-switch.ts); read once, when the app starts. */
    sessions: z.boolean().default(false),
    /** Who owns each group of the move to Rust (rust-groups/): `app` (default) or `kesherd`. A group not listed is the app's. */
    owners: z.record(z.string().max(40), z.string().max(20)).optional(),
  }).prefault({}),
  /** CivitAI: the user's own key, for LoRAs that need one to download (Images → Find LoRAs); never sent to a page. */
  civitai: z.object({ token: z.string().max(200).optional() }).prefault({}),
  /** Figma: the user's personal access token (Settings → Appearance → Figma); never sent to a page. */
  figma: z.object({ token: z.string().max(200).optional() }).prefault({}),
  /** The student's Moodle (moodle.ts): its address, which Moodle course goes to which Study course, and files already brought in. */
  moodle: z.object({ base: z.string().max(200).optional(), map: z.record(z.string(), z.string()).default({}), seen: z.array(z.string()).default([]) }).prefault({}),
  /** Smart auto approvals (F10): in "auto-edit" chats, the chat's model reviews a plain command before you are asked. */
  autoReview: z.boolean().default(false),
  /**
   * Debate / critic mode, stage 1 (agent/debate.ts): a planner writes a short plan, the chat's model answers, a critic
   * checks it and asks for at most `maxRevisions` fixes, all within `tokenBudget` helper tokens per turn. Off by default.
   * `model` is the planner and critic ("auto" = a loaded local model of another family, else the chat's own: the default; "main" = the chat's own model; another model id is better, it breaks shared blind spots).
   */
  debate: z.object({ on: z.boolean().default(false), model: z.string().max(200).default("auto"), tokenBudget: z.number().int().min(300).max(8000).default(1500), maxRevisions: z.number().int().min(0).max(2).default(1) }).prefault({}),
  /**
   * Effort calibration (agent/effort.ts): a chat step first runs at low thinking effort, plain code checks the answer, and
   * a failed one runs again at high. Only for local models that take an effort level; off by default.
   */
  effortCalibration: z.object({ on: z.boolean().default(false) }).prefault({}),
  /**
   * The model team's translator (answer-language.ts): when a final answer is in another language than the user wrote
   * in (or mixes alphabets), its prose is translated. "main" uses the chat's own model, a model id a small translation
   * model (TranslateGemma), "off" turns it off. Unset: "main".
   */
  translator: z.string().max(300).optional(),
  /** Tool search (only everyday tools in full; the rest loaded on demand): local models always, cloud models when their tools are big (cloud-tool-search.ts). On unless false. */
  toolSearch: z.boolean().optional(),
  /** With tool search: the most tools sent in full per turn (the rest are listed in more_tools). Unset: 24. */
  toolCap: z.number().int().min(8).max(80).optional(),
  /** Model size per turn: simple messages go to a smaller model loaded beside the main one. On unless false. */
  smallTurns: z.boolean().optional(),
  /** "Keep answers short like Claude" (agent turn-shape.ts): on local models, one rewrite of a long step-by-step recap or a wrong-language answer. On unless false. */
  shortAnswers: z.boolean().optional(),
  /**
   * Settings › Agents: the provider projection (agent projection.ts, task r-20261203-67) — repeated tool calls are
   * deduplicated and older tool results are hidden from the model, each restorable with `tool_output`. Off unless true.
   */
  observationMasking: z.boolean().optional(),
  /** PC Health › disk manager: Tier 1 automatic cleaning of `safe` places when the drive runs low (disk-auto-clean.ts). Off unless `on`. */
  diskAutoClean: z.object({ on: z.boolean().optional(), minPct: z.number().optional(), minGB: z.number().optional(), minMB: z.number().optional() }).optional(),
  /**
   * Query-aware compression of long command output (agent distill.ts): `on` (off unless true, until the measure on
   * the usage page shows no harm), `model` (a GGUF file loaded only for the call; unset: the model beside the main
   * one), `minChars` (the threshold, default 3000).
   */
  distill: z.object({ on: z.boolean().optional(), model: z.string().max(1000).optional(), minChars: z.number().int().min(1000).max(100_000).optional() }).optional(),
  /**
   * Light jobs for the small non-reasoning local model (light-model.ts), each off unless its switch is true: `on` a
   * better chat title after the first message, `tags` topic tags for a saved chat, `query` a long knowledge question
   * rewritten as a short search query. Uses the distill model (above); `perHour` caps the calls (default 30).
   */
  light: z.object({ on: z.boolean().optional(), tags: z.boolean().optional(), query: z.boolean().optional(), perHour: z.number().int().min(1).max(600).optional() }).optional(),
  /** Background commands are stopped (newest first) when the computer runs low on memory (background-commands.ts). On unless false. */
  stopOnLowMemory: z.boolean().optional(),
  /**
   * Settings › Chats. `runGuardAdvise`: the run guard (chat-run-guard.ts) shows "the agent may be stuck: hint / stop?"
   * under a turn that looks stuck; it never stops the turn or changes what the model sees. On unless false.
   */
  chat: z.object({ runGuardAdvise: z.boolean().optional(), outputFilter: z.enum(["off", "light", "normal", "strict"]).optional(), taintGuard: z.boolean().optional() }).optional(),
  /** The "agents are acting on this PC" overlay (agent-overlay.ts): on unless false. */
  agentOverlay: z.boolean().optional(),
  /** The overlay shrinks to a dot by itself after this many quiet seconds (0 or unset = never). */
  agentOverlayAutoMin: z.number().int().min(0).max(3600).optional(),
  /** The PC's overlay window was left as a small dot (the phone bar keeps its own choice in its browser). */
  agentOverlayPcMin: z.boolean().optional(),
  /** Self-work (self-work.ts): `exploreSteps` = read/search steps a board item may take before its first edit (explore-budget.ts). */
  selfWork: z.object({ exploreSteps: z.number().int().min(1).max(200).default(12) }).optional(),
  /** The length, in lines, above which a recap answer is rewritten. Unset: 25. */
  shortAnswerLines: z.number().int().min(10).max(100).optional(),
  /**
   * "Auto" as a chat model (model-router.ts): new chats start on Auto, each model's strengths as the user set them
   * (unset: from its family), and the kinds of message that may go to a cloud model.
   */
  autoRoute: z
    .object({
      defaultAuto: z.boolean().default(false),
      strengths: z.record(z.string().max(300), z.array(z.enum(["tools", "hebrew", "code", "research", "vision", "fast"])).max(6)).default({}),
            // Off by default (Roee, 28.11): Auto picks only local models until the user turns a kind on (Settings → Models → Auto).
      // The old default was ["research"], which sent web questions to Gemini (a retired model ended the turn with a 404).
      cloudKinds: z.array(z.enum(["tools", "hebrew", "code", "research", "vision", "fast"])).max(6).default([]),
      /** The old default ["research"] was reset to none once (see loadConfig). */
      cloudKindsReset: z.boolean().default(false),
    })
    .prefault({}),
  /**
   * The user's own sidebar shortcuts (any page of the app, or a web address), the same on every device. Checked in
   * routes/shortcuts.ts: a page `#/…` or an http(s) address, never a script.
   */
  /** The sidebar's pinned tools in order (`#/images`…), the same on the computer and the phone; unset = the defaults. */
  pins: z.array(z.string().max(100)).max(40).optional(),
  shortcuts: z.array(z.object({ id: z.string().max(40), label: z.string().max(40), icon: z.string().max(8).optional(), image: z.string().max(70_000).optional(), href: z.string().max(500) })).max(25).default([]),
  /** Looks the user saved by name (Settings → Appearance → My looks). */
  savedLooks: z.array(z.object({ name: z.string().max(60), appearance: z.record(z.string(), z.unknown()) })).max(40).default([]),
  /** The first-run welcome: whether it was finished, and the role the user picked (shapes suggestions). */
  /** About the user: the name the app and the models call her by, and how to address her (Hebrew and other gendered languages). */
  user: z
    .object({
      name: z.string().max(60).optional(),
      /** f: feminine, m: masculine, p: plural (neutral). */
      address: z.enum(["f", "m", "p"]).optional(),
    })
    .prefault({}),
  onboarding: z
    .object({
      done: z.boolean().default(false),
      role: z.string().max(200).optional(),
      /** Startup locale retained for upgrades when the browser has no saved choice. */
      keptLocale: z.enum(["he", "en"]).optional(),
      /** Simple mode: the menu shows chat, pictures, models and settings only (set for a new install). */
      simple: z.boolean().optional(),
    })
    .prefault({}),
  /**
   * Quick answers (kesher_ask and POST /v1/ask, quick-ask.ts): a small local chat model of their own, loaded beside the
   * main model on the first ask (never at start) and unloaded after `idleMinutes` without asks.
   */
  quickAsk: z
    .object({
      /** The small model's GGUF file (unset: only the active chat model, when it is local). */
      localModel: z.string().max(500).optional(),
      /** Where it runs: the graphics card (fast) or the processor (slower, leaves the card free). Each ask may choose. */
      device: z.enum(["gpu", "cpu"]).default("gpu"),
      /** A one-off: large local models may answer in the daytime until this time (ms); it ends by itself (12 h at most). */
      largeUntil: z.number().int().min(0).optional(),
      /** A small model (file up to 8 GiB) may answer outside the autonomous hours too (Roee, 14.12: the Bootkeh simulations). */
      daytime: z.boolean().default(false),
      /** Minutes without asks before it is unloaded (long, so a game's gap between turns never unloads it; also at night). */
      idleMinutes: z.number().int().min(1).max(1440).default(30),
      /** Asks it answers at once, each with 32K of context (Qwen3.5 9B: 1 = 6.2 GB, 2 = 6.9 GB; a round of 9 calls 97 s vs 63 s). */
      parallel: z.number().int().min(1).max(4).default(2),
      /** Quick answers a day from each named provider (prefer "<provider>"; Codex has its own, taskInbox.codex.askCap). */
      providerCap: z.number().int().min(0).max(5000).default(300),
      /** Caps for single providers by name (e.g. { "ghostcli": 100 }); a provider not here uses providerCap. */
      providerCaps: z.record(z.string(), z.number().int().min(0).max(5000)).default({}),
    })
    .prefault({}),
  /** Protecting the graphics card: temperature limit, unloading idle models, low priority (see gpu-guard.ts). */
  guard: z
    .object({
      enabled: z.boolean().default(true),
      maxTemp: z.number().int().min(60).max(95).default(83),
      resumeTemp: z.number().int().min(50).max(90).default(75),
      /** Unload hours (a weekly schedule): inside them idle models unload after a minute. Absent or off = only the idle times below. */
      unloadHours: weeklyScheduleSchema.optional(),
      /** Load on demand: the chat model's idle minutes before it is unloaded (0 = keep it loaded). */
      unloadAfterMinutes: z.number().int().min(0).max(1440).default(5),
      /** The embedding engine's idle minutes (0 = keep it loaded). */
      idleEmbeddings: z.number().int().min(0).max(1440).default(5),
      /** ComfyUI's idle minutes after the last job (0 = keep it running). */
      idleComfy: z.number().int().min(0).max(1440).default(5),
      /** The translation model's idle minutes (0 = keep it loaded). */
      idleTranslator: z.number().int().min(0).max(1440).default(5),
      gentle: z.boolean().default(false),
      /** Free the graphics card while a game plays in Unity or Unreal (play-standby.ts); on unless false. */
      freeForPlay: z.boolean().default(true),
      maxRamPercent: z.number().int().min(0).max(98).default(0),
      /** Safe processor limits (Roee, 29.11): 85% busy, 90 °C (back at 80). The temperature rule needs a reader (cpu-temp.ts). */
      maxCpuPercent: z.number().int().min(0).max(100).default(85),
      maxCpuTemp: z.number().int().min(0).max(105).default(90),
      /** Undefined = not migrated yet (`migrateCpuSafety` fills it once). */
      resumeCpuTemp: z.number().int().min(40).max(100).optional(),
      /** The temperature limits come from the processor's spec (cpu-temp-limits.ts) while true; choosing a number turns it off. */
      cpuTempAuto: z.boolean().default(true),
    })
    .prefault({}),
  /** The automatic light profile for heavy apps (heavy-app.ts; Settings › Computer). */
  lightProfile: z
    .object({
      enabled: z.boolean().default(true),
      unloadGpu: z.boolean().default(true),
      // The full game mode (heavy-app.ts): the CPU models off, local work waits, the chat model comes back after the game.
      keepCpuPool: z.boolean().default(false),
      pauseInbox: z.boolean().default(true),
      reloadWhenDone: z.boolean().default(true),
      /** On heavy: chat goes to the small CPU model, which stays loaded (heavy-app.ts `chatOnCpu`). */
      chatOnCpu: z.boolean().default(true),
      /** On heavy: a local run in progress is paused and put back, then goes on after the game (game-signal.ts). */
      stopRuns: z.boolean().default(true),
      /** Minutes the game must be closed before everything comes back (game-signal.ts `releaseMinutes`). */
      releaseMinutes: z.number().int().min(1).max(30).default(3),
      /** Which defaults these were migrated to (heavy-app.ts `migrateGameMode`); undefined = not yet. */
      v: z.number().int().optional(),
      /** What counts as a game by how much it takes (heavy-app.ts `Thresholds`); a missing field is the default, so older configs load as they were. */
      thresholds: z
        .object({
          vramMb: z.number().int().min(0).max(262_144).optional(),
          gpuPct: z.number().int().min(1).max(100).optional(),
          gpuPctAlone: z.number().int().min(1).max(100).optional(),
          cpuOn: z.boolean().optional(),
          cpuPct: z.number().int().min(1).max(100).optional(),
          cpuSeconds: z.number().int().min(10).max(3600).optional(),
          ramOn: z.boolean().optional(),
          ramGb: z.number().int().min(1).max(1024).optional(),
        })
        .optional(),
      programs: z.record(z.string().max(120), z.enum(["light", "ignore"])).default({}),
      /** Platforms whose full-screen reader is switched off (fullscreen-posix.ts); none by default. */
      fullscreenOff: z.array(z.enum(["windows", "macos", "linux"])).max(3).optional(),
    })
    .prefault({}),
  /**
   * The H.264 encoder for the phone editor's proxy and export (video-encoder.ts): "auto" uses the first graphics-card
   * encoder that passes a test encode here (NVENC, AMF, Quick Sync, VideoToolbox, VAAPI), else x264 on the processor;
   * a named one falls back to x264 when it does not work.
   */
  videoEncoder: z.enum(["auto", "libx264", "h264_nvenc", "h264_amf", "h264_qsv", "h264_videotoolbox", "h264_vaapi"]).default("auto"),
  /**
   * The pool of small models on the processor (cpu-pool.ts): the watchdog, the translator and embeddings share one CPU
   * budget. `ramBudgetMb` 0 means a quarter of the RAM; `pinCcd` keeps them on the X3D chip's plain CCD (measure
   * first); `translatorDevice` runs TranslateGemma on the processor, the graphics card (beside the main model), or
   * picks ("auto"): the processor while a game runs or the main model is loaded, else the card.
   */
  cpuPool: z
    .object({
      enabled: z.boolean().default(true),
      maxGenerating: z.number().int().min(1).max(4).default(2),
      ramBudgetMb: z.number().int().min(0).max(262_144).default(0),
      idleWatchdog: z.number().int().min(0).max(1440).default(10),
      /** Idle minutes before the chat role's model is unloaded (Roee, 7.12: models off unless a job needs them). */
      idleChat: z.number().int().min(0).max(1440).default(5),
      /** Idle minutes before the gate's own model is unloaded (when it is not the chat role's copy). */
      idleGate: z.number().int().min(0).max(1440).default(5),
      /**
       * Keep the models loaded (Roee, 7.12; off by default): off, no CPU model loads at start or when a setting or a page
       * changes, only when a job needs it, and each unloads after its idle minutes; on, the gate's model loads at start and
       * stays loaded while the gate is on (the earlier behaviour).
       */
      keepLoaded: z.boolean().default(false),
      /** Undefined = automatic: on for a two-CCD X3D chip (9950X3D, 9900X3D, 7950X3D, 7900X3D), so games keep the cache cores. */
      pinCcd: z.boolean().optional(),
      translatorDevice: z.enum(["cpu", "gpu", "auto"]).default("cpu"),
      /** The chat role's GGUF (the hub task chat) by file name in the models folder; empty: the router's small model. */
      chatModel: z.string().max(200).regex(/^[\w.+-]*$/).default(""),
    })
    .prefault({}),
  /**
   * The chat gate (gate/chat-gate.ts): a small model on the processor that looks at each chat message first — answers
   * quick ones itself, says "loading X (~N s)" at once for big ones, and plans multi-model jobs. Off until Roee turns it
   * on. `model`: its GGUF by file name in the models folder (empty: the router's small model already in the CPU pool);
   * `threads` 0: the pool's share; `translate`: the big model's answer into Hebrew sentence by sentence (off until measured).
   */
  gate: z
    .object({
      on: z.boolean().default(false),
      model: z.string().max(200).regex(/^[\w.+-]*$/).default(""),
      threads: z.number().int().min(0).max(64).default(0),
      translate: z.boolean().default(false),
      /** New chats start in gate mode (the model picker's "Fast (CPU) · routes"); off until measured. Existing chats are unchanged. */
      defaultForNew: z.boolean().default(false),
    })
    .prefault({}),
  /** Microsoft 365 Copilot (work or school account with a Copilot licence). */
  copilot: z
    .object({
      clientId: z.string().optional(),
      refreshToken: z.string().optional(),
      email: z.string().optional(),
      name: z.string().optional(),
      lastError: z.string().optional(),
      web: z.boolean().default(true),
    })
    .prefault({}),
  /**
   * Business mode: only the listed connections may be used (e.g. only
   * Copilot); every other model, local or cloud, is turned off. A
   * `policy.json` in the data folder, placed by an administrator, overrides
   * this and cannot be changed from the app.
   */
  business: z
    .object({
      enabled: z.boolean().default(false),
      allowed: z.array(z.string()).default(["copilot"]),
    })
    .prefault({}),
  /** OneDrive sign-in (Microsoft account). The application id defaults to the one in branding.config.ts. */
  onedrive: z
    .object({
      clientId: z.string().optional(),
      refreshToken: z.string().optional(),
      email: z.string().optional(),
      name: z.string().optional(),
      lastSync: z.string().optional(),
      lastError: z.string().optional(),
      /** Deletes here that the cloud has not taken yet (`kind/id`). */
      pendingDeletes: z.array(z.string()).optional(),
    })
    .prefault({}),
  /** "My devices": the user's computers find each other through their Google account. */
  devices: z
    .object({
      id: z.string().optional(),
      share: z.boolean().default(false),
      syncSettings: z.boolean().default(true),
      stamps: z.record(z.string(), z.object({ hash: z.string(), at: z.number() })).prefault({}),
      /** Per computer: the address that answered last, tried first next time (device-address.ts). */
      lastUrls: z.record(z.string(), z.string().max(300)).prefault({}),
    })
    .prefault({}),
  /** "Connect with GitHub": device sign-in (token sealed here), or Git Credential Manager (`via: "gcm"`, no token here). */
  github: z
    .object({
      token: z.string().optional(),
      via: z.enum(["gcm"]).optional(),
      login: z.string().optional(),
      scopes: z.string().optional(),
      clientId: z.string().optional(),
    })
    .prefault({}),
  /**
   * Number match for high-risk asks (packages/shared number-match.ts): a dangerous command, a sensitive step or screen
   * control is approved from the phone only after picking the 2-digit code the PC shows. On by default; only this
   * computer can turn it off (Settings > Phone).
   */
  numberMatchAsk: z.boolean().default(false),
  /**
   * Block approving HIGH-risk steps from the phone (approval-broker.ts phoneApproveBlocked): when on, a HIGH-risk
   * approval card on the phone (or any other device) offers Deny only, and the server refuses a remote Approve even if
   * one is sent. Off by default (the phone keeps today's number-match approval); only this computer can change it.
   */
  blockHighRiskPhone: z.boolean().default(false),
  /** A cloud-synced folder (Google Drive for desktop, OneDrive, Dropbox) to mirror projects and conversations to. */
  syncFolder: z.string().optional(),
  /** A folder with an installer this computer built (electron-builder's output: latest.yml and the installer), passed on to my other computers. */
  updateBuildFolder: z.string().optional(),
  remote: z
    .object({
      /** Listen on all interfaces and accept other devices that present the token. */
      enabled: z.boolean().default(false),
      /** Shared secret for remote devices. Generated on first start. */
      token: z.string().optional(),
      /** Keep the computer from sleeping while remote access is on (desktop app only). */
      keepAwake: z.boolean().default(false),
      /** "Access from anywhere": run a Cloudflare tunnel while KesherAI runs. */
      anywhere: z.boolean().default(false),
      /**
       * Which internet link: "quick" (Cloudflare, no account, a new address each time it starts), "cloudflare"
       * (the user's own Cloudflare account and domain: a fixed address) or "tailscale" (a fixed
       * https://<computer>.<tailnet>.ts.net address; tailnet only unless `allowFunnel`).
       */
      anywhereMode: z.enum(["quick", "cloudflare", "tailscale"]).default("quick"),
      /**
       * Tailscale Funnel: mode "tailscale" opens KesherAI to the whole internet instead of only the user's tailnet.
       * Off by default, and only the user's explicit choice (Settings → Phone, with a warning) turns it on.
       */
      allowFunnel: z.boolean().default(false),
      /** The user's own Cloudflare tunnel (mode "cloudflare"). */
      cloudflare: z.object({ hostname: z.string().optional(), tunnelId: z.string().optional() }).prefault({}),
      /** A key of its own for each paired device (only a hash is kept), so one can be removed without the others. */
      devices: z.array(z.object({ id: z.string(), name: z.string(), hash: z.string(), createdAt: z.string(), lastSeen: z.string().optional(), lastAddress: z.string().optional(), email: z.string().max(254).optional(), scope: z.union([z.literal("mcp"), z.string().regex(/^project:[\w-]{1,80}:(read|edit)$/)]).optional(), lang: z.enum(["he", "en"]).optional(), push: z.object({ endpoint: z.string().max(1000), p256dh: z.string().max(200), auth: z.string().max(100) }).optional() })).default([]),
      /** Devices whose link was revoked ("Revoke link"): they cannot trade the shared token for a key again; only a pairing the user allows lets them back. */
      blocked: z.array(z.object({ name: z.string().max(60), address: z.string().max(100).optional(), at: z.string() })).max(200).default([]),
      /** Through the internet link, only devices with their own key (not the shared token, which the QR code and other computers use). */
      anywhereDevicesOnly: z.boolean().default(false),
      /** Guests in a shared project (docs/COLLABORATION.md): answers a day for each, on this computer. */
      guestDailyLimit: z.number().int().min(1).max(10_000).default(100),
      /** Tell the owner when a guest uses a shared project at night (23:00–07:00 on this computer). */
      guestNightAlert: z.boolean().default(false),
      /** Google sign-in for email invites (an OAuth client of type "TVs and Limited Input devices", Roee's own). */
      guestGoogle: z.object({ clientId: z.string().max(200), clientSecret: z.string().max(200) }).optional(),
      /** Emails banned from every shared project (lower case). */
      guestBanned: z.array(z.string().max(254)).default([]),
      /** Through the internet link, a device key not used for this many days stops working (0 = never). */
      anywhereIdleDays: z.number().int().min(0).max(365).default(30),
      /** The internet address, encrypted for each paired phone, in an ntfy topic only that phone can name, so it finds the computer after the address changes (link-beacon.ts). */
      linkBeacon: z.boolean().default(true),
    })
    .prefault({}),
  /** Open mind: how long a session's recording stays on this computer for "Transcribe again as …". */
  ideas: z
    .object({
      /** `days`: for `keepAudioDays` days; `forever`: until she deletes it; `off`: deleted once read. */
      keepAudio: z.enum(["days", "forever", "off"]).default("days"),
      keepAudioDays: z.number().int().min(1).max(3650).default(30),
      /** All kept recordings together, in GB: above it the oldest are deleted first. */
      audioCapGb: z.number().min(0.1).max(2000).default(5),
    })
    .prefault({}),
  /** Coding-session checkpoints (checkpoints.ts): how long they are kept and how much disk they may take. */
  checkpoints: z
    .object({
      retentionDays: z.number().int().min(1).max(365).default(7),
      /** The whole checkpoints folder, in GB: above it the oldest are removed first. */
      maxGb: z.number().min(0.5).max(500).default(5),
    })
    .prefault({}),
  /** Speech: how the microphone button turns speech into text. */
  /** Meetings in My day. */
  meetings: z
    .object({
      /** Tell the people on the call apart (keeps the call's audio until the write-up, then deletes it). */
      speakers: z.boolean().default(true),
      /** Keep the meeting's recording, so its transcript follows playback (off: deleted after the write-up). */
      keepRecording: z.boolean().default(false),
      /** How many days a kept recording stays (then only the transcript and write-up remain). */
      keepRecordingDays: z.number().int().min(1).max(3650).default(30),
    })
    .prefault({}),
  speech: z
    .object({
      /** `auto`: this computer when it can, else a connected cloud service; `local`; or `cloud:<connection id>` (Groq, OpenAI). */
      stt: z.string().default("auto"),
      /** Spoken language, or `auto`. */
      language: z.string().default("auto"),
      /** "My languages": what automatic detection chooses from (empty: the app's language plus English). */
      languages: z.array(z.string().regex(/^[a-z]{2,3}$/)).max(12).default([]),
      /** Who reads Hebrew aloud (🔊 and voice mode): the system's voice, or F5-TTS Hebrew on this computer (hebrew-tts.ts). */
      ttsHebrew: z.enum(["system", "f5", "zonos"]).default("system"),
    })
    .prefault({}),
  /** Computer control: models with vision see the screen and click and type (off until the user turns it on). */
  computer: z
    .object({
      enabled: z.boolean().default(false),
      /** The local vision model computer_find and browser_find_visual use (vision-models.ts); auto: the first installed. */
      visionModel: z.enum(["auto", "qwen3-vl-8b", "ui-tars-1.5-7b"]).default("auto"),
      /** The graphics card (nvidia-smi index) the vision model is pinned to; -1: the usual choice. */
      visionGpu: z.number().int().min(-1).max(15).default(-1),
    })
    .prefault({}),
  /** The coach (prompt and usage advice). */
  coach: z
    .object({
      /** Model that writes the advice; defaults to the conversation's own model. */
      modelId: z.string().optional(),
      /** Keep notes about how the user works and tell the models (local file `coach.json`). */
      learn: z.boolean().default(true),
    })
    .prefault({}),
  /** Keys for apps that use the APIs (/v1 and /mcp), one per app; only hashes are kept. */
  apiKeys: z.array(z.object({ id: z.string(), name: z.string(), hash: z.string(), prefix: z.string(), createdAt: z.string(), lastUsedAt: z.string().optional(), uses: z.number().optional() })).default([]),
  /** Ask apps on this computer for a key too (by default only other devices need one). */
  apiAuth: z.object({ requireKeyLocally: z.boolean().default(false) }).prefault({}),
  /** Download speed limit in megabytes per second (0: none). */
  downloadLimitMBps: z.number().min(0).default(0),
  /** How many downloads run at the same time (the rest wait in the queue, which the Downloads page can reorder). */
  maxConcurrentDownloads: z.number().int().min(1).max(6).default(2),
  /** Parts per big download (1 GB or more, when the server allows ranges); 1 turns parallel parts off. */
  downloadParts: z.number().int().min(1).max(8).default(4),
  /** "Slow downloads while the PC is busy": a share of the speed while the chat answers, paused while a game is in Play. */
  downloadSlowWhenBusy: z.boolean().default(true),
  /** The share of the speed downloads keep while the chat answers (0.1 to 1). */
  downloadBusyShare: z.number().min(0.1).max(1).default(0.5),
  /** Check files over 1 GB against the hub's hash after the download (smaller files are always checked). */
  downloadVerifyBig: z.boolean().default(true),
  /** The key the KesherAI browser extension connects with (shown in Settings → Browser). */
  browserKey: z.string().optional(),
  /** Sites where the browser tools may act without asking ("Always allow on this site"), e.g. "example.com". */
  browserSites: z.array(z.string()).default([]),
  /** When each of those sites was kept and what it allows (open only, or click and type): shown in Settings › Sites. */
  browserSiteInfo: z.record(z.string(), z.object({ at: z.string().optional(), level: z.enum(["open", "act"]).optional() })).default({}),
  /**
   * Whether helper agents may use "Always on this site" too. Off (the default): a helper asks before every action
   * on every site, whatever the chat allowed (decided by Claude overnight, 2026-11-20; reversible here).
   */
  browserHelperAlways: z.boolean().default(false),
  /**
   * Game project settings, "use a specialised agent" (engine-agent.ts): auto (the default) gives the chat the
   * `engine_agent` tool and routes materials, VFX and level jobs to it; off leaves the chat's engine tools as they were.
   */
  engineAgents: z.enum(["auto", "off"]).default("auto"),
  /** Experimental: the engine agents' verifier also takes a picture of the editor view. */
  engineAgentShots: z.boolean().default(false),
  /**
   * Safety v2 for browser and computer control (control-policy.ts, Settings → Browser and computer): the chat's mode
   * (manual: ask each action; auto: a local reviewer first; skip: no asking, only with `controlSkipAllowed`), the
   * helpers' mode (never skip), the JavaScript policy, the user's sensitive sites (always asked) and blocked sites.
   */
  /** Which browser the tools use when the model does not say: KesherAI's pane, the user's Chrome, or by task (browser-choice.ts). */
  browserPreferred: z.enum(["pane", "chrome", "auto"]).default("auto"),
  controlMode: z.enum(["manual", "auto", "skip"]).default("manual"),
  controlHelperMode: z.enum(["manual", "auto"]).default("manual"),
  /** The owner's explicit yes for Skip mode, given after a warning; without it Skip works as Manual. */
  controlSkipAllowed: z.boolean().default(false),
  /** Skip's second risk bucket: also click, type and submit without asking (a separate yes; off keeps those asked). */
  controlSkipActs: z.boolean().default(false),
  /** Autonomy budget: the most steps one autonomous computer task may take (its default, and the ceiling for a request). */
  controlStepBudget: z.number().int().min(5).max(120).default(40),
  controlJs: z.enum(["ask", "local", "off"]).default("ask"),
  controlSensitive: z.array(z.string()).default([]),
  controlBlocked: z.array(z.string()).default([]),
  /** The user's keyboard shortcuts (Settings → Keyboard): a combination per id, or null for off (see shortcuts.ts). */
  keyboardShortcuts: z.record(z.string(), z.string().nullable()).default({}),
  /** Turn off KesherAI's in-app shortcuts (global ones are turned off one by one). */
  keyboardOff: z.boolean().default(false),
  /** The Text Helper's own quick actions (Settings → Keyboard and helpers): a button's name and what it asks. */
  textActions: z.array(z.object({ label: z.string(), prompt: z.string() })).default([]),
  /** Code environments by folder (setup command, actions, variables), set on the Code page. */
  codeEnvironments: z.record(z.string(), z.any()).default({}),
  /** Named code environments (any folder), picked when a code session starts: { id, name, setup, actions, env }. */
  namedEnvironments: z.array(z.any()).default([]),
  /** Controlling this computer from the phone: off by default; the PIN is kept only as a salted hash. */
  remoteDesktop: z.object({ enabled: z.boolean().default(false), nativeCapture: z.boolean().default(false), defaultMonitor: z.string().regex(/^[\w.-]{1,40}$/).default("primary"), pinHash: z.string().max(200).optional(), trusted: z.array(z.object({ id: z.string().max(64), name: z.string().max(60), at: z.string().max(40) })).max(20).optional(), google: z.object({ sub: z.string().max(64), emailHash: z.string().max(64), linkedAt: z.string().max(40) }).optional(), seen: z.array(z.string().max(64)).max(20).optional() }).default({ enabled: false, nativeCapture: false, defaultMonitor: "primary" }),
  /** Settings → Chats: which buttons every chat's bar shows (a chat can change its own). */
  chatBar: z.record(z.string(), z.boolean()).default({}),
  /** Settings → Web: safe search, dark web sites through Tor (off by default), sites never used in any chat. */
  webFilter: z.object({ safeSearch: z.enum(["strict", "moderate", "off"]).default("moderate"), onion: z.boolean().default(false), blocked: z.array(z.string().max(200)).max(200).default([]) }).default({ safeSearch: "moderate", onion: false, blocked: [] }),
  /**
   * Settings › Privacy: what happens when a request to a service that may train on it (shared training-risk.ts) holds
   * sensitive info (leak-guard.ts): ask (default), hide it, or never send it there; plus the user's "never send" list.
   */
  privacy: z.object({
    mode: z.enum(["ask", "auto-hide", "block-training-providers"]).default("ask"),
    neverSend: z.array(z.string().max(200)).max(200).default([]),
    /** The user's own Tailscale network (`tail1234.ts.net`, see shared own-tailnet.ts): only its `*.ts.net` machines count as their own network. */
    ownTailnet: z.string().max(80).optional(),
    /** Code from any folder may go to a service that may train on it (off: each folder is asked, code-consent.ts). */
    codeToTraining: z.boolean().default(false),
    /** The user's answer per code folder (the keys are code-consent.ts folder keys). */
    codeFolders: z.record(z.string(), z.boolean()).default({}),
    /** Projects whose published test files do not stop an unattended run (published-files.ts): folder key to GitHub `owner/name`. */
    publishedTests: z.record(z.string(), z.string().max(140)).optional(),
  }).prefault({}),
  /** Settings > Web: the user's own free keys for Tavily and Brave Search (used first when set); never sent to a page. */
  /**
   * Travel (Settings › Travel): the user's own free keys for flight and hotel search (Amadeus Self-Service on its test or
   * production host, Duffel search only), the home airport, how often price watches look, and when a drop alerts the
   * phone. The keys are secrets: written encrypted, never sent to a page or logged. Search only, never booking.
   */
  travel: z
    .object({
      amadeusKey: z.string().max(200).optional(),
      amadeusSecret: z.string().max(200).optional(),
      amadeusHost: z.enum(["test", "production"]).default("test"),
      duffelToken: z.string().max(300).optional(),
      /** Travelpayouts (Aviasales Data API) token for the month price calendar (travel/flights.ts). */
      travelpayoutsToken: z.string().max(200).optional(),
      origin: z.string().regex(/^[A-Z]{3}$/).default("TLV"),
      everyHours: z.number().int().min(1).max(24).default(6),
      dropPercent: z.number().min(1).max(90).default(8),
      dropShekel: z.number().int().min(10).max(5000).default(150),
    })
    .prefault({}),
  webKeys: z.object({ tavily: z.string().max(200).optional(), brave: z.string().max(200).optional() }).prefault({}),
  /** Settings > Web: which search engine is tried first ("auto": the best that works); the others are the fallbacks. */
  webEngine: z.enum(["auto", "tavily", "brave", "duckduckgo", "duckduckgo-lite", "yahoo", "startpage", "mojeek", "ecosia", "bing"]).default("auto"),
  /** KesherAI as an MCP server at /mcp, for other AI apps on this computer. */
  mcpServer: z
    .object({
      enabled: z.boolean().default(true),
      /** Whether another app (Claude, through KesherAI's MCP server) may approve KesherAI's own approval cards. Off: only the user does. */
      allowApprovals: z.boolean().default(false),
      /** Settings > Connector: which areas of KesherAI's tools other AI apps may call (packages/shared tool-exposure.ts); unset = on only for areas that change nothing. */
      areas: z.record(z.string(), z.boolean()).default({}),
      /** Single tools the owner switched off inside an area that is on. */
      offTools: z.array(z.string()).default([]),
    })
    .prefault({}),
  /** Claude Code plugins (Settings > Connections). */
  claudePlugins: z
    .object({
      /** Run the programs a plugin brings (MCP servers, hooks) in an OS sandbox where the computer has one (bwrap, sandbox-exec); a visible badge says when it cannot. */
      sandbox: z.boolean().default(true),
      /** Re-read the marketplaces and update their plugins by a timer (off until the owner turns it on; a changed hook or server still asks for approval). */
      autoUpdate: z.boolean().default(false),
      /** Hours between two automatic passes (1 to 720). */
      autoUpdateHours: z.number().int().min(1).max(720).default(24),
    })
    .prefault({}),
  /**
   * How the desktop app runs this server. `separateProcess`: in its own process, so heavy work never freezes the
   * windows (apps/desktop/src/server-supervisor.ts); off: inside the window process, as before. Read at app start.
   */
  server: z
    .object({
      separateProcess: z.boolean().default(true),
    })
    .prefault({}),
  /** Notifications when long work ends or KesherAI waits for an answer. */
  notifications: z
    .object({
      /** On the phone through ntfy (https://ntfy.sh or a server of your own). */
      ntfy: z.object({ enabled: z.boolean().default(false), server: z.string().default("https://ntfy.sh"), topic: z.string().optional() }).prefault({}),
      /** A notification on this computer when the window is not in front. */
      desktop: z.boolean().default(true),
      /** Only work that took at least this long. */
      minSeconds: z.number().int().min(0).default(60),
      /** Put the start of the answer in the notification (it then passes through the ntfy server). */
      includeText: z.boolean().default(false),
      /** Tell when an agent waits for an approval or an answer for a minute. */
      waiting: z.boolean().default(true),
      /** Tell (desktop and phone) when a download of at least 200 MB finishes or fails. */
      bigDownloads: z.boolean().default(true),
      /** Tell when a chat's helper (sub-agent) ends or fails in the background, or waits for an answer. */
      agents: z.boolean().default(true),
      /** Tell when a task-inbox run finished well (off: only a failed run or one waiting for an approval tells). */
      runDone: z.boolean().default(false),
      /** Tell when a task-inbox run failed (or stopped short). */
      runFailed: z.boolean().default(true),
      /** Tell when a task-inbox run waits for an approval. */
      runApproval: z.boolean().default(true),
      /** Approve and Deny buttons on that notification (on the phone and a watch), with "Access from anywhere" on. */
      approveButtons: z.boolean().default(true),
      /** Seconds an agent waits for an approval before the phone is told. */
      waitingSeconds: z.number().int().min(0).max(3600).default(60),
      /**
       * What reaches the phone, per category (see NOTIFY_CATEGORIES in @kesher/shared). Missing = the category's
       * default (6 on, 3 quiet). Off: its notes stay in this computer's list only.
       */
      categories: z.record(z.string(), z.boolean()).default({}),
      /** Quiet hours (shared schedule-uses.ts): inside the schedule the phone and watch get only what needs the owner. Absent = off. */
      quietHours: weeklyScheduleSchema.optional(),
    })
    .prefault({}),
  /** Parts of KesherAI turned off (Settings → Parts); see PARTS in @kesher/shared. Missing = on. */
  parts: z.record(z.string(), z.boolean()).prefault({}),
  /** Target phones for builds (Settings → For developers → Target phones). */
  phones: z
    .object({
      /** Ids from the catalog (phones.ts) or of phones read over USB. */
      targets: z.array(z.string().max(80)).max(40).default([]),
      /** Phones read from a phone plugged in by USB (exact values). */
      custom: z
        .array(
          z.object({
            id: z.string().max(80),
            brand: z.string().max(60),
            name: z.string().max(120),
            soc: z.string().max(120),
            gpu: z.string().max(120),
            gpuFamily: z.enum(["adreno", "mali", "immortalis", "xclipse", "powervr", "other"]),
            android: z.number().int().min(0).max(99),
            screen: z.object({ w: z.number().int().min(0).max(20000), h: z.number().int().min(0).max(20000), hz: z.number().int().min(0).max(1000) }),
            ramGb: z.number().int().min(0).max(1024).optional(),
            tier: z.enum(["high", "mid", "low"]),
            detected: z.boolean().optional(),
          }),
        )
        .max(20)
        .default([]),
    })
    .prefault({}),
  /** Per-plugin settings, keyed by plugin id. */
  plugins: z.record(z.string(), z.object({ enabled: z.boolean().default(true), settings: z.record(z.string(), z.unknown()).prefault({}) })).prefault({}),
  /** Plugin folders she is developing, loaded from where they are and reloaded when their files change. */
  pluginDevFolders: z.array(z.string().max(500)).max(10).default([]),
});

/** Parsed config; see {@link KesherConfigSchema}. */
export type KesherConfig = z.infer<typeof KesherConfigSchema>;

/** Folders inside the data directory. */
export interface DataPaths {
  /** Root, `~/.kesher` by default (overridable with `KESHER_DATA_DIR`). */
  root: string;
  config: string;
  models: string;
  assets: string;
  plugins: string;
  skills: string;
  /** Saved projects and conversations. */
  library: string;
  /** Engines KesherAI installs itself, e.g. llama.cpp. */
  engines: string;
}

/**
 * Resolves the data folder layout. The root comes from `KESHER_DATA_DIR`
 * when set, else `~/.<appId>` (so forks get their own folder automatically).
 *
 * @param root - Override for tests.
 * @returns Absolute paths.
 */
export function dataPaths(root = process.env.KESHER_DATA_DIR ?? join(homedir(), `.${branding.appId}`)): DataPaths {
  return {
    root,
    config: join(root, "config.json"),
    models: join(root, "models"),
    assets: join(root, "assets"),
    plugins: join(root, "plugins"),
    skills: join(root, "skills"),
    library: join(root, "library"),
    engines: join(root, "engines"),
  };
}

/** Encrypts and decrypts short secrets with the system's own protection (Electron's safeStorage: DPAPI, Keychain). */
export interface SecretBox {
  seal(text: string): string;
  unseal(text: string): string;
}

const SEALED = "enc:v1:";
let secretBox: SecretBox | undefined;

/**
 * Keys at rest (audit S2): from now on, connection keys and tokens are written encrypted with this box, and read back
 * through it. Without a box (a run without the desktop app) they stay as they are.
 *
 * @param box - The system's protection, or undefined to stop using one.
 */
export function useSecretBox(box: SecretBox | undefined): void {
  secretBox = box;
}

/**
 * Seals one secret text with the system's protection (used for files outside the config, e.g. connector sign-ins).
 *
 * @param text - The secret.
 * @returns The sealed text, or the text unchanged when this run has no box (a run without the desktop app).
 */
export function sealText(text: string): string {
  if (!secretBox) return text;
  try {
    return SEALED + secretBox.seal(text);
  } catch {
    return text;
  }
}

/**
 * Reads a text written by {@link sealText}.
 *
 * @param text - The saved text.
 * @returns The secret, or undefined when it was sealed on another computer or account (or no box is set).
 */
export function unsealText(text: string): string | undefined {
  if (!text.startsWith(SEALED)) return text;
  try {
    return secretBox ? secretBox.unseal(text.slice(SEALED.length)) : undefined;
  } catch {
    return undefined;
  }
}

/** Encrypted secrets this run could not read, kept as they were so a save does not lose them (by slot). */
const unreadable = new Map<string, string>();

/**
 * The secrets in a config: provider keys, the Hugging Face token, the Telegram, Figma, GitHub, CivitAI and cloud hub
 * tokens, the hub key, the Google sign-in (refresh token and client secrets), the remote (pairing) token and the
 * browser extension's key.
 */
function secretSlots(c: Record<string, unknown>): Array<{ obj: Record<string, unknown>; key: string; slot: string }> {
  const slots: Array<{ obj: Record<string, unknown>; key: string; slot: string }> = [];
  for (const p of Array.isArray(c.providers) ? (c.providers as Array<Record<string, unknown>>) : []) if (p && typeof p === "object") slots.push({ obj: p, key: "apiKey", slot: `provider:${String(p.id)}` });
  // The Hugging Face token (Settings > Accounts).
  slots.push({ obj: c, key: "huggingFaceToken", slot: "huggingFaceToken" });
  const keys = c.webKeys;
  if (keys && typeof keys === "object") for (const k of ["tavily", "brave"]) slots.push({ obj: keys as Record<string, unknown>, key: k, slot: `webKeys:${k}` });
  for (const k of ["telegram", "figma", "github", "civitai", "hub"]) {
    const o = c[k];
    if (o && typeof o === "object") slots.push({ obj: o as Record<string, unknown>, key: "token", slot: k });
  }
  // The cloud hub's device private key.
  if (c.hub && typeof c.hub === "object") {
    const hub = c.hub as Record<string, unknown>;
    slots.push({ obj: hub, key: "key", slot: "hub:key" });
    // The backup relays' keys (Ably, Supabase).
    if (hub.relays && typeof hub.relays === "object") for (const k of ["ablyKey", "supabaseKey"]) slots.push({ obj: hub.relays as Record<string, unknown>, key: k, slot: `hub:relays:${k}` });
  }
  // Google sign-in: the refresh token and the client secret (the guests' Google client is under `remote`).
  if (c.google && typeof c.google === "object") for (const k of ["refreshToken", "clientSecret"]) slots.push({ obj: c.google as Record<string, unknown>, key: k, slot: `google:${k}` });
  // The shared remote (pairing) token, and the key the browser extension pairs with.
  if (c.remote && typeof c.remote === "object") {
    const r = c.remote as Record<string, unknown>;
    slots.push({ obj: r, key: "token", slot: "remote:token" });
    if (r.guestGoogle && typeof r.guestGoogle === "object") slots.push({ obj: r.guestGoogle as Record<string, unknown>, key: "clientSecret", slot: "remote:guestGoogle:clientSecret" });
  }
  // Travel search keys (Amadeus key and secret, Duffel token, Travelpayouts token).
  if (c.travel && typeof c.travel === "object") for (const k of ["amadeusKey", "amadeusSecret", "duffelToken", "travelpayoutsToken"]) slots.push({ obj: c.travel as Record<string, unknown>, key: k, slot: `travel:${k}` });
  slots.push({ obj: c, key: "browserKey", slot: "browserKey" });
  return slots;
}

/**
 * A copy of the config with its secrets encrypted (for writing), or the read config with them decrypted.
 *
 * @param c - The config as plain JSON.
 * @param way - "seal" to encrypt, "unseal" to decrypt.
 * @param box - The box to use (by default the one set with {@link useSecretBox}).
 * @returns The changed copy; a secret that cannot be decrypted is left out (the user enters it again).
 */
export function withSecrets(c: Record<string, unknown>, way: "seal" | "unseal", box: SecretBox | undefined = secretBox): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(c)) as Record<string, unknown>;
  for (const { obj, key, slot } of secretSlots(copy)) {
    const v = obj[key];
    // A secret this run could not read: written back unchanged, unless the user entered a new one.
    if (way === "seal" && (typeof v !== "string" || !v) && unreadable.has(slot)) {
      obj[key] = unreadable.get(slot);
      continue;
    }
    if (typeof v !== "string" || !v) continue;
    if (way === "seal") {
      unreadable.delete(slot);
      if (box && !v.startsWith(SEALED)) {
        try {
          obj[key] = SEALED + box.seal(v);
        } catch {
          // The system cannot encrypt right now: keep it as it was rather than lose it.
        }
      }
    } else if (v.startsWith(SEALED)) {
      try {
        if (!box) throw new Error("no box");
        obj[key] = box.unseal(v.slice(SEALED.length));
      } catch {
        // Encrypted on another computer or user account, or no desktop app: it cannot be read here. Kept aside, so
        // a save writes it back as it was (the desktop app reads it again next time).
        unreadable.set(slot, v);
        delete obj[key];
      }
    }
  }
  return copy;
}

/**
 * Whether an address is a Tailscale MagicDNS name (`*.ts.net`).
 *
 * @param url - A provider's base URL.
 */
export function isTsNetUrl(url: string): boolean {
  try {
    return /\.ts\.net$/.test(new URL(url).hostname.toLowerCase().replace(/\.$/, ""));
  } catch {
    return false;
  }
}

/**
 * Loads the config, creating folders, the file and the remote token on
 * first run.
 *
 * @param paths - Data paths.
 * @param keptDefaults - Old defaults that installed users keep.
 * @returns The parsed config.
 */
export async function loadConfig(paths: DataPaths, keptDefaults: readonly KeptDefault[] = KEPT_DEFAULTS): Promise<KesherConfig> {
  for (const dir of [paths.root, paths.models, paths.assets, paths.plugins, paths.skills, paths.library, paths.engines]) {
    await mkdir(dir, { recursive: true });
  }
  // A damaged or missing file is put back from the last good copy (config-recovery.ts), never silently replaced.
  const found = await readStoredConfig(paths.config);
  const stored = found ?? {};
  // Before the schema fills in today's defaults: an installed user keeps what an update would change (config-keep.ts).
  const kept = keepInstalledValues(stored, found !== undefined, keptDefaults);
  const config = KesherConfigSchema.parse(withSecrets(stored, "unseal"));
  // Accepted by the schema, so this is a copy worth going back to (also for a file no save has rewritten yet).
  if (found) await keepLastGood(paths.config, await readFile(paths.config, "utf8")).catch(() => undefined);
  if (kept && found) await saveConfig(paths, config);
  // Once: a saved cloudKinds equal to the old default ["research"] was never a choice, so Auto goes back to local only.
  if (!config.autoRoute.cloudKindsReset) {
    const k = config.autoRoute.cloudKinds;
    if (k.length === 1 && k[0] === "research") config.autoRoute.cloudKinds = [];
    config.autoRoute.cloudKindsReset = true;
    await saveConfig(paths, config);
  }
  // A provider on the internet is the cloud, whatever an older version saved: Auto's "local only" and privacy rules
  // read the location, and a saved "server" let Gemini in (28.11: Auto still routed web questions to Gemini).
  // A `*.ts.net` address is own only inside the tailnet the user named; with none named, a saved "server" is kept.
  setOwnTailnet(config.privacy.ownTailnet);
  let relabeled = false;
  for (const p of config.providers as Array<{ baseUrl?: string; location?: string }>) {
    const keepSaved = p.location === "server" && !config.privacy.ownTailnet && !!p.baseUrl && isTsNetUrl(p.baseUrl);
    if ((p.location === "server" || p.location === undefined) && p.baseUrl && /^https?:/i.test(p.baseUrl) && !isOwnNetworkUrl(p.baseUrl) && !keepSaved) {
      p.location = "cloud";
      relabeled = true;
    }
  }
  if (relabeled) await saveConfig(paths, config);
  // Once: the safe processor limits, the pinning on X3D chips and the full game mode replace the old defaults (a changed
  // setting stays).
  const safetyMigrated = migrateCpuSafety(config);
  const gameMigrated = migrateGameMode(config.lightProfile);
  if (safetyMigrated || gameMigrated) await saveConfig(paths, config);
  if (!config.remote.token || !config.browserKey) {
    config.remote.token ||= randomBytes(24).toString("base64url");
    config.browserKey ||= randomBytes(12).toString("base64url");
    await saveConfig(paths, config);
  }
  return config;
}

/**
 * Writes the config with owner-only permissions, since it holds API keys.
 *
 * @param paths - Data paths.
 * @param config - Config to write.
 */
export function saveConfig(paths: DataPaths, config: KesherConfig): Promise<void> {
  // One write at a time (two saves at once, on closing, once left text after the JSON), each with the safe save.
  const run = configWrites.then(async () => {
    // Keys at rest (S2): written encrypted when the desktop app gave a box; the config in memory stays readable.
    const text = `${JSON.stringify(withSecrets(config as unknown as Record<string, unknown>, "seal"), null, 2)}\n`;
    const direct = async (): Promise<void> => {
      await writeFileSafe(paths.config, text, { mode: 0o600 });
      await chmod(paths.config, 0o600).catch(() => undefined);
      // The settings are saved; a copy that cannot be written (full drive) leaves the older one.
      await keepLastGood(paths.config, text).catch(() => undefined);
    };
    const writer = settingsWriters.get(paths.config);
    await (writer ? writer(text, direct) : direct());
  });
  configWrites = run.catch(() => undefined);
  return run;
}
let configWrites: Promise<unknown> = Promise.resolve();

/** Puts a settings file's text on the disk when the app may not be alone to write it (kesherd-settings-owner.ts). */
export type SettingsFileWriter = (text: string, direct: () => Promise<void>) => Promise<void>;
const settingsWriters = new Map<string, SettingsFileWriter>();

/**
 * @param file - A config.json.
 * @param writer - Its writer from now on; undefined: the app writes it itself.
 */
export function useSettingsFileWriter(file: string, writer: SettingsFileWriter | undefined): void {
  if (writer) settingsWriters.set(file, writer);
  else settingsWriters.delete(file);
}
