import { freeTierTrains } from "./training-risk.js";
import { isTextModelId, textModelsOnly } from "./text-models.js";
/** The connection id of the user's OpenCode Go plan (packages/providers/src/presets.ts). */
export const OPENCODE_PROVIDER = "opencode-go";
/** The most GhostCLI tasks at once the owner may choose (more than 3 drew "too many requests" on 11.12). */
export const GHOSTCLI_MAX_PARALLEL = 12;
/** GhostCLI's defaults: on, 30 tasks a day, the relay's own best-first order, only at its good hours. */
export const GHOSTCLI_DEFAULTS = { enabled: true, dailyCap: 300, models: [], goodHoursOnly: true, parallel: 3, thinking: "low" };
/** Gemini code's defaults: on, a current Flash model, 30 tasks a day, training allowed for safe tasks. */
export const GEMINI_CODE_DEFAULTS = { enabled: true, model: "gemini/gemini-2.5-flash", dailyCap: 30, freeTrainingOk: false, thinking: "low" };
/** Gemini chat's defaults: on (low-risk tasks only, always), 60 a day (Roee, 3.12: our own caps are generous; Gemini's own limits are its concern). */
export const GEMINI_CHAT_DEFAULTS = { enabled: true, dailyCap: 60 };
/** Task sizes Gemini code takes (the free key's small context and request limits). */
export const GEMINI_CODE_SIZES = ["S", "M"];
/**
 * A task's executor read from older saved data and task files: a task given to GhostCLI used to be an OpenCode task
 * pinned to the relay (`executor: opencode` + `model: ghostcli/*` or a `ghostcli/<model>`); it is a GhostCLI task now.
 *
 * @param executor - The saved executor.
 * @param model - The saved model, if any.
 * @returns The executor to use.
 */
export function ghostcliCompat(executor, model) {
    return executor === "opencode" && !!model && /^ghostcli\//.test(model) ? "ghostcli" : executor;
}
/** The defaults: a cheap model for small work, a stronger (still cheap) one for the rest, 15 a day. */
// Defaults by cost (Go plan, 2026-11-22, requests a month): Kimi K3 ~98 (44 requests spent a 5-hour window and 20% of
// the month), MiMo-V2.6-Pro ~3,260, MiMo-V2.6-Flash ~30,100. An agent task makes tens of requests, so the cheap pair.
export const OPENCODE_DEFAULTS = { enabled: true, small: "opencode-go/mimo-v2.6-flash", strong: "opencode-go/mimo-v2.6-pro", dailyCap: 15, freeTrainingOk: false, thinking: "low" };
/**
 * The OpenCode Go model for a task, by its size: the cheap one for S, the strong one for M and L (like OpenCode's own
 * `small_model` beside `model`, and Cline's separate Plan and Act models). A task's own `model` that names an OpenCode
 * Go model wins.
 *
 * @param t - The task's size and model.
 * @param s - The OpenCode Go settings.
 * @returns The KesherAI model id (`opencode-go/<model>`).
 */
export function opencodeModelFor(t, s) {
    if (t.model?.startsWith(`${OPENCODE_PROVIDER}/`))
        return t.model;
    return t.size === "S" ? s.small || OPENCODE_DEFAULTS.small : s.strong || OPENCODE_DEFAULTS.strong;
}
/**
 * The models a task falls back to when its own model answers 429, in order (after the configured small and strong
 * ones). Kimi is never here: it has ~98 requests a month, so it runs only when the user configured or chose it.
 */
/** OpenCode Go's free models (unlimited while the offer lasts), tried first when `useFree` is on and the connection lists them. */
// Not the "Contributor" free models (Iceman Contributor Free): those answer 400 without the plan's data-sharing
// opt-in, and sharing Roee's code for training is not wanted.
export const OPENCODE_FREE_MODELS = ["opencode-go/beam-free"];
/** Whether a model is one of the plan's free ones (does not count toward the daily cap). */
/** OpenRouter's free tier without a credit purchase: 50 requests a day (20 a minute); failed attempts count (2026-11-23). */
export const OPENROUTER_FREE_DAILY = 50;
/** OpenRouter's free router (`openrouter/free`: picks an open free model by itself), as a KesherAI model id. */
export const OPENROUTER_FREE_ROUTER = "openrouter/openrouter/free";
/** Z.ai's free models (one request at a time; unpublished daily caps), as KesherAI model ids; the first is the coding one. */
export const ZAI_FREE_MODELS = ["zai/glm-4.7-flash", "zai/glm-4.5-flash"];
/** Coding-model names first (stable otherwise), at most `max`. */
const coderFirst = (ids, max) => [...ids].sort((a, b) => Number(/coder|devstral|codestral/i.test(b)) - Number(/coder|devstral|codestral/i.test(a))).slice(0, max);
/**
 * Whether a KesherAI model id is one of OpenRouter's FREE models: the free router, or `openrouter/<provider>/<model>:free`.
 * Any other OpenRouter id (paid) is never allowed in the inbox ({@link inboxModelAllowed}).
 *
 * @param id - The KesherAI model id.
 */
export function isOpenrouterFreeModel(id) {
    return id === OPENROUTER_FREE_ROUTER || /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(id);
}
/** Cloudflare Workers AI: the free 10,000 Neurons a day (resets 00:00 UTC) cover only a few small tasks. */
const isCloudflareModel = (id) => /^cloudflare-ai\/@cf\/[\w./:-]+$/.test(id);
/**
 * Gemini's free tier: the Flash and Flash-Lite text models only (never Pro, and never the speech, audio, live or
 * picture models whose names also hold "flash", such as `gemini-2.5-flash-preview-tts`).
 */
const isGeminiFree = (id) => /^gemini\/(models\/)?gemini-[\w.-]*flash[\w.-]*$/i.test(id) && isTextModelId(id);
/** Gemini models known to run code tasks well, best first (compared without the `models/` part). */
export const GEMINI_CODE_GOOD = ["gemini/gemini-2.5-flash", "gemini/gemini-2.5-flash-lite"];
/**
 * Orders free Gemini models for a code task: the known good ones first ({@link GEMINI_CODE_GOOD}), then stable before
 * preview/experimental, then Flash before Flash-Lite. Only free text models are kept.
 *
 * @param listed - The models the Gemini connection lists.
 */
export function geminiCodeOrder(listed) {
    const plain = (id) => id.replace(/^gemini\/models\//i, "gemini/").toLowerCase();
    const good = (id) => {
        const i = GEMINI_CODE_GOOD.indexOf(plain(id));
        return i < 0 ? GEMINI_CODE_GOOD.length : i;
    };
    const rank = (id) => [good(id), Number(/preview|exp/i.test(id)), Number(/lite/i.test(id))];
    return listed.filter(isGeminiFree).sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
    });
}
/** Services that are chat/research only: too small for an agent loop, never in the inbox's coder order. */
export const CHAT_ONLY_PROVIDERS = ["sambanova", "cohere", "ollama-cloud"];
const isContributorFree = (id) => /^opencode-go\/[\w.-]*contributor-free$/.test(id);
/** The free services, in the order they are tried (after Beam Free). */
export const FREE_PROVIDERS = [
    // Z.ai: API data is not used for training unless the user agrees; one request at a time.
    { id: "zai", name: "Z.ai", trainsOnData: freeTierTrains("zai"), allowed: (id) => ZAI_FREE_MODELS.includes(id), pick: (l) => ZAI_FREE_MODELS.filter((m) => l.includes(m)).slice(0, 1) },
    {
        id: "openrouter",
        name: "OpenRouter",
        trainsOnData: freeTierTrains("openrouter"),
        dailyLimit: OPENROUTER_FREE_DAILY,
        allowed: isOpenrouterFreeModel,
        // The free router first, then up to two listed `:free` models (coder ones first).
        pick: (l) => {
            const free = l.filter(isOpenrouterFreeModel);
            return [...free.filter((m) => m === OPENROUTER_FREE_ROUTER), ...coderFirst(free.filter((m) => m !== OPENROUTER_FREE_ROUTER), 2)];
        },
    },
    // Workers AI: ~10,000 Neurons a day for every account; the best coding model it lists (low priority: a small allowance).
    { id: "cloudflare-ai", name: "Cloudflare", trainsOnData: freeTierTrains("cloudflare-ai"), allowed: isCloudflareModel, pick: (l) => l.filter((m) => isCloudflareModel(m) && /coder/i.test(m)).slice(0, 1) },
    // Gemini's free key: Flash first, then Flash-Lite; Google's free tier may use prompts to improve its products.
    { id: "gemini", name: "Gemini", trainsOnData: freeTierTrains("gemini"), allowed: isGeminiFree, pick: (l) => geminiCodeOrder(l).slice(0, 2) },
    // The free "Experiment" plan: 1 request/s; its data may train models.
    { id: "mistral", name: "Mistral", trainsOnData: freeTierTrains("mistral"), allowed: (id) => /^mistral\/[\w.:-]+$/.test(id), pick: (l) => coderFirst(l.filter((m) => m.startsWith("mistral/")), 2) },
    // The free trial key (testing and evaluation only): ~40 requests/min; its data may train models.
    { id: "nvidia-nim", name: "NVIDIA", trainsOnData: freeTierTrains("nvidia-nim"), allowed: (id) => /^nvidia-nim\/[\w./:-]+$/.test(id), pick: (l) => coderFirst(l.filter((m) => m.startsWith("nvidia-nim/")), 2) },
    // OpenCode's "Contributor" free models answer only with the data-sharing opt-in.
    { id: "opencode-go", name: "OpenCode Contributor", trainsOnData: freeTierTrains("opencode-go"), allowed: isContributorFree, pick: (l) => l.filter(isContributorFree).slice(0, 1) },
    // The same services through the keys entered once in Settings › Accounts › Free cloud helpers (Roee, 24.11: no
    // second key in Connections). Same rules as their Connections twins.
    { id: "fc-zhipu", name: "Z.ai (free cloud)", trainsOnData: freeTierTrains("fc-zhipu"), allowed: (id) => /^fc-zhipu\/glm-[\w.-]*flash$/i.test(id), pick: (l) => l.filter((m) => /^fc-zhipu\/glm-[\w.-]*flash$/i.test(m)).sort().reverse().slice(0, 1) },
    {
        id: "fc-openrouter",
        name: "OpenRouter (free cloud)",
        trainsOnData: freeTierTrains("fc-openrouter"),
        allowed: (id) => id === "fc-openrouter/openrouter/free" || /^fc-openrouter\/[\w.-]+\/[\w.-]+:free$/.test(id),
        pick: (l) => {
            const free = l.filter((m) => m === "fc-openrouter/openrouter/free" || /^fc-openrouter\/[\w.-]+\/[\w.-]+:free$/.test(m));
            return [...free.filter((m) => m === "fc-openrouter/openrouter/free"), ...coderFirst(free.filter((m) => m !== "fc-openrouter/openrouter/free"), 2)];
        },
    },
    { id: "fc-cloudflare", name: "Cloudflare (free cloud)", trainsOnData: freeTierTrains("fc-cloudflare"), allowed: (id) => /^fc-cloudflare\/@cf\/[\w./:-]+$/.test(id), pick: (l) => l.filter((m) => /^fc-cloudflare\/@cf\//.test(m) && /coder/i.test(m)).slice(0, 1) },
];
/** Fable / Mythos first (Roee, 10.12), then Opus, then Sonnet, then GLM 5.x and the rest; Haiku-size models are skipped (heavy tasks only). */
const relayRank = (id) => (/fable|mythos/i.test(id) ? 0 : /opus/i.test(id) ? 1 : /sonnet/i.test(id) ? 2 : /glm-5/i.test(id) ? 3 : 4);
/**
 * The relay's models with the cheaper default first: Sonnet before the strongest ones (Roee's standing rule, 14.12: a
 * cheap default for every provider). Used when the user set no model order; the rest keeps the relay's order.
 *
 * @param listed - The relay's models, strongest first.
 * @returns The same models, Sonnet ones first.
 */
export const relayCheapFirst = (listed) => [...listed].sort((a, b) => Number(!/sonnet/i.test(a)) - Number(!/sonnet/i.test(b)));
/**
 * The reasoning level for a self-work run's chat (12-MP: local model tasks have a cheap default, low).
 *
 * @param modelId - The run's model (`llamacpp/…`, a `quick-…` engine or a paired `main/…` one).
 * @param setting - `taskInbox.localThinking`.
 * @returns The level to set on the chat, or undefined for another model or when the setting is the model's own.
 */
export function selfWorkThinking(modelId, setting) {
    if (!modelId || !/^(main\/)?(llamacpp|quick-[\w-]+|ollama|lmstudio|engine-[\w-]+)\//.test(modelId))
        return undefined;
    return (setting ?? "low") || undefined;
}
/** The relays the task inbox can use. */
export const RELAY_PROVIDERS = [
    {
        id: "ghostcli",
        name: "GhostCLI",
        allowed: (id) => /^ghostcli\/[\w./:-]+$/.test(id),
        // The best three, and Astra beside them (Roee, 22.12): it ranks last, but must be listed to be picked and compared.
        pick: (l) => {
            const all = l.filter((m) => m.startsWith("ghostcli/") && isTextModelId(m) && !/haiku|mini|nano|flash/i.test(m)).sort((a, b) => relayRank(a) - relayRank(b));
            return all.filter((m, i) => i < 3 || /astra/i.test(m));
        },
    },
];
/**
 * The relay model a typed name means: the full id, the name without `ghostcli/`, or the only listed model that has all
 * the name's parts ("astra-6.3" for `ghostcli/gpt-6.3-astra`).
 *
 * @param want - What was typed.
 * @param listed - The model ids the relay lists now.
 * @returns The full model id, or undefined when none or several match.
 */
export function matchRelayModel(want, listed) {
    const w = want.trim().toLowerCase().replace(/^ghostcli\//, "");
    if (!w)
        return undefined;
    const bare = listed.map((id) => ({ id, name: id.toLowerCase().replace(/^ghostcli\//, "") }));
    const exact = bare.find((m) => m.name === w) ?? bare.find((m) => m.name.endsWith(`/${w}`));
    if (exact)
        return exact.id;
    const parts = w.split(/[^a-z0-9]+/).filter(Boolean);
    const hits = bare.filter((m) => parts.every((part) => m.name.split(/[^a-z0-9]+/).includes(part)));
    return parts.length && hits.length === 1 ? hits[0].id : undefined;
}
/** The relay a model id belongs to. */
export const relayProviderOf = (id) => RELAY_PROVIDERS.find((p) => p.allowed(id));
/**
 * Whether a task may go to a relay (Roee, 25.11: "heavy tasks without sensitive information"): any size, but not high
 * risk, path-limited, and not marked sensitive. The text is not scanned here (Roee, 11.12: "remove the 'mentions a
 * security topic' check"): the task's sensitivity is worked out once when it enters the inbox ({@link taskSensitivity},
 * stored on the task) and this goes by that mark, except feature words alone (login, permissions, pairing: {@link RELAY_SOFT_WORD},
 * r-20261220-64). A task with no stored mark (a spec not added yet) is classified now.
 * The caller also scans the prompt for private data, and the leak guard hides secrets in every request.
 *
 * @param t - The task (with its stored `sensitivity` when it has one).
 * @returns `ok`, or `why` (English) it stays with the other models.
 */
export function safeForRelay(t) {
    if (t.risk === "high")
        return { ok: false, why: "high-risk tasks stay off the relay" };
    const paths = t.allowedPaths ?? [];
    if (!paths.length)
        return { ok: false, why: "the task has no path limit" };
    const bad = paths.find((g) => SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g) || UNLIMITED_PATH.test(g));
    // `!== undefined`: an empty path ("") is found too, and it is falsy.
    if (bad !== undefined)
        return { ok: false, why: `its paths touch a sensitive or unlimited area (${bad || "an empty path"})` };
    const mark = storedSensitivity(t);
    if (mark.level === "sensitive") {
        const hard = mark.reasons.filter((r) => !isRelaySoftReason(r));
        // A full list may have cut a security word off: it blocks as before (never let a cut list pass).
        if (hard.length || mark.reasons.length >= MAX_SENSITIVITY_REASONS)
            return { ok: false, why: `it is marked sensitive (${(hard.length ? hard : mark.reasons).join(", ").slice(0, 120)})` };
    }
    return { ok: true };
}
/**
 * Security-near words that name an ordinary app feature (a login screen, a permission card, phone pairing, an installer
 * page, a sandbox folder). They keep a task off services that may train, but alone they do not keep it off the relay:
 * the relay still refuses security paths ({@link SECURITY_PATH}, checked again on the real files at commit), the
 * security words ({@link SECURITY_WORDS}), private data and high risk.
 */
const RELAY_SOFT_WORD = /^(?:login|permissions?|pairing|installer|sandbox\w*|[ובהלמשכ]{0,2}הרשא\S*)$/i;
/**
 * Whether one sensitivity reason alone may not block the relay (a {@link RELAY_SOFT_WORD}).
 *
 * @param r - A reason as {@link taskSensitivity} writes it (`word: login`).
 */
const isRelaySoftReason = (r) => r.startsWith("word: ") && RELAY_SOFT_WORD.test(r.slice(6));
/** The task's stored sensitivity, or (no valid stored mark) the one worked out now. */
function storedSensitivity(t) {
    return isTaskSensitivity(t.sensitivity) ? t.sensitivity : taskSensitivity(t);
}
/**
 * Whether a task touches security: high risk, a path in a security area, or a security subject in its text (English or
 * Hebrew). Same answer as {@link taskSensitivity}; it reads the text even when the task has no path limit (a research
 * task has none), so a security question is never taken for a harmless one.
 *
 * @param t - The task.
 */
export function touchesSecurity(t) {
    return taskSensitivity(t).level === "sensitive";
}
/** The most reasons a stored sensitivity keeps (the chip's tooltip and the chat list stay short). */
const MAX_SENSITIVITY_REASONS = 6;
/**
 * Classifies a task as sensitive or clean, once when it is added (and again when its text changes); the relay, the
 * training-service guard and the routing go by the stored mark. Sensitive: high risk, a security or `.github`/`.env`
 * path, or a security subject in its text ({@link SECURITY_WORDS} always; {@link SECURITY_CONTEXT_WORDS} too unless it
 * is a design-board task, whose only output is mock-up JSON). Ordinary words that only look like security (design
 * "tokens", token savings, translation "keys", developers/"מפתחים", "יסודי") do not count (Roee, 11.12). The privacy
 * scan of the prompt (personal data) is added by the caller, which has the owner's identity.
 *
 * @param t - The task (kind, risk, paths and text).
 * @returns The level and the matched reasons.
 */
export function taskSensitivity(t) {
    const reasons = [];
    if (t.risk === "high")
        reasons.push("high-risk");
    for (const g of t.allowedPaths ?? [])
        if (SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g))
            reasons.push(`path: ${g}`);
    const text = [t.title, t.goal, t.readFirst, t.acceptance, t.outOfScope].filter(Boolean).join("\n");
    const words = new Set();
    const scans = t.kind === "design" ? [SECURITY_WORDS] : [SECURITY_WORDS, SECURITY_CONTEXT_WORDS];
    for (const re of scans)
        for (const m of text.matchAll(new RegExp(re.source, "gi")))
            words.add(m[0].trim().toLowerCase());
    for (const w of words)
        reasons.push(`word: ${w}`);
    return { level: reasons.length ? "sensitive" : "clean", reasons: reasons.slice(0, MAX_SENSITIVITY_REASONS) };
}
/**
 * Whether a stored value is a usable {@link TaskSensitivity} (a task file or a newer PC may carry anything).
 *
 * @param v - The value.
 */
export function isTaskSensitivity(v) {
    const s = v;
    return !!s && typeof s === "object" && (s.level === "sensitive" || s.level === "clean") && Array.isArray(s.reasons) && s.reasons.every((r) => typeof r === "string");
}
/** The free service a model id belongs to, when it is one of the free tier's models. */
export const freeProviderOf = (id) => FREE_PROVIDERS.find((p) => p.allowed(id));
/** Whether a model is a free one (the plan's Beam Free or a free service's): it does not count toward the daily cap. */
export const isFreeOpencodeModel = (id) => OPENCODE_FREE_MODELS.includes(id) || !!freeProviderOf(id);
/**
 * The guard for the inbox's automatic runs. A model of a free service's connection (OpenRouter, Z.ai, Cloudflare, Gemini,
 * Mistral, NVIDIA) must be one of its free ones; one of a service that may train on data needs `freeTrainingOk`; the
 * chat-only services never run; other ids are the OpenCode Go plan's own.
 *
 * @param id - The KesherAI model id.
 * @param freeTrainingOk - The user's setting (default false).
 * @param relayOk - This task passed {@link safeForRelay} and the relay is on (default false).
 */
export function inboxModelAllowed(id, freeTrainingOk = false, relayOk = false) {
    // A speech, picture or embedding model never runs a task, whatever service it is on.
    if (!isTextModelId(id) || CHAT_ONLY_PROVIDERS.some((p) => id.startsWith(`${p}/`)))
        return false;
    if (relayProviderOf(id))
        return relayOk;
    const fp = freeProviderOf(id);
    if (fp)
        return !fp.trainsOnData || freeTrainingOk;
    // A model of a free service's connection that is not one of its free models is never allowed (paid ids included).
    return !FREE_PROVIDERS.some((p) => p.id !== OPENCODE_PROVIDER && id.startsWith(`${p.id}/`)) && !isContributorFree(id);
}
// A path limit that is no limit: empty, or a wildcard at the top ("**", "**/*", "*/**", "./**") reaches every folder.
const UNLIMITED_PATH = /^(\.?\/)?(\*|$)/;
/**
 * A security-sensitive file a relay or a service that may train must not change (checked on the real files at commit,
 * not only on the task's path patterns).
 *
 * @param path - A changed file.
 * @returns True when it is one.
 */
export function isSecurityFile(path) {
    // Design boards are mock-up data, never security code (a board named cpu-gate.json was refused on "gate").
    if (/^tools\/design\/scenarios\/[\w.-]+\.json$/.test(path))
        return false;
    return SECURITY_PATH.test(path) || /^\.github(\/|$)|(^|\/)\.env/.test(path);
}
const SECURITY_PATH = /(^|[/._@-])(auth|crypt|key|secret|token|passw|credential|permission|control-reviewer|relay-keys|hub-protocol|pairing|sandbox|gate|updates?|installer|cert|signing)/i;
// Security subjects: always sensitive. Bare "token", "key" and "relay" are not here (design tokens, token savings,
// translation keys, the phone relay); only their security compounds are. A Hebrew word must start a word (no letter
// before it, up to two one-letter prefixes ו ב ה ל מ ש כ), so "מפתחים" (developers) and "יסודי" (thorough) never match.
const SECURITY_WORDS = new RegExp("\\b(?:security|secure|insecure|vulnerab\\w*|exploit\\w*|passwords?|passphrases?|passcodes?|secrets?|encrypt\\w*|decrypt\\w*|cryptograph\\w*|crypto|credentials?|cve(?:-\\d+(?:-\\d+)?)?|2fa|mfa|totp|keyrings?|keychains?|keystores?|private keys?|ssh keys?|signing keys?|encryption keys?|access keys?|secret keys?|jwts?|csrf|xss|sql injection|prompt injection|(?:token|key|secret|credential|data|privacy) leak\\w*|leak guard|privacy guard)\\b" +
    "|(?:\\b|_)api[ _-]?keys?\\b|\\b(?:access|auth|api|bearer|refresh|session|login|oauth|pairing|github|gh|npm|personal access) tokens?\\b" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:אבטח|מאובטח|סיסמ|סיסמא|הצפנ|מוצפ|פענוח)" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:סוד|סודות|סודי|סודיים|סודית|סודיות|פגיעות|פרצת|פרצות)(?![\u05D0-\u05EA])" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:מפתח|מפתחות)[ -](?:API|הצפנה|גישה|פרטי|סודי|חתימה|SSH)(?![\u05D0-\u05EA])" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:טוקן|טוקנים)[ -](?:גישה|API|הזדהות|התחברות)(?![\u05D0-\u05EA])", "i");
// Security-near subjects: sensitive for code and research, not for a design-board task (mock-up JSON only).
const SECURITY_CONTEXT_WORDS = new RegExp("\\b(?:auth|authenticat\\w*|authori[sz]\\w*|oauth|login|permissions?|sandbox\\w*|pairing|sealing|installer|signing|code signing)\\b" +
    "|(?<![\u05D0-\u05EA])[ובהלמשכ]{0,2}(?:הרשא|הזדהות)", "i");
/**
 * Whether a task may be sent to a free service that may train on its prompts (Gemini free, Mistral, NVIDIA, OpenCode
 * Contributor): only a low-risk, small code task that stays away from anything security-sensitive. It never reads
 * files; the caller also runs the privacy scan on the prompt it sends.
 *
 * @param t - The task (its limits and text).
 * @param sizes - The sizes the service takes (default S only; Gemini code also takes M).
 * @returns `ok`, or `why` (English) it must stay with the other free options.
 */
export function safeForTrainingProvider(t, sizes = ["S"]) {
    if (t.kind === "research")
        return { ok: false, why: "research and report tasks stay off training services" };
    if (t.risk !== "low")
        return { ok: false, why: "only low-risk tasks go to services that may train" };
    if (!sizes.includes(t.size ?? ""))
        return { ok: false, why: sizes.length === 1 && sizes[0] === "S" ? "only small (S) tasks go to services that may train" : `only ${sizes.join("/")} tasks go to this service that may train` };
    const paths = t.allowedPaths ?? [];
    if (!paths.length)
        return { ok: false, why: "the task has no path limit" };
    const bad = paths.find((g) => SECURITY_PATH.test(g) || /^\.github(\/|$)|(^|\/)\.env/.test(g) || UNLIMITED_PATH.test(g));
    // `!== undefined`: an empty path ("") is found too, and it is falsy.
    if (bad !== undefined)
        return { ok: false, why: `its paths touch a sensitive or unlimited area (${bad || "an empty path"})` };
    const mark = storedSensitivity(t);
    if (mark.level === "sensitive")
        return { ok: false, why: `it is marked sensitive (${mark.reasons.join(", ").slice(0, 120)})` };
    return { ok: true };
}
/**
 * The free service models to try for a small task, in order: each connected service's picks, skipping the ones that may
 * train on data unless allowed. Only what each connection lists now.
 *
 * @param listed - Per connection id, the models it lists (`<connection>/<model>`); absent: not connected.
 * @param freeTrainingOk - The user's setting.
 */
export function freeModelsFor(listed, freeTrainingOk = false) {
    // Text models only: a speech, picture or embedding model in a connection's list can never run a code task.
    return FREE_PROVIDERS.filter((p) => (freeTrainingOk || !p.trainsOnData) && listed[p.id]).flatMap((p) => p.pick(textModelsOnly(listed[p.id])));
}
/**
 * The free models to try first: on unless turned off, and only those the connection lists now (the offer is "for a
 * limited time"; an empty or unknown list means none).
 *
 * @param s - The OpenCode Go settings.
 * @param listed - The models the connection lists.
 */
export function opencodeFreeFirst(s, listed) {
    return s.useFree === false ? [] : OPENCODE_FREE_MODELS.filter((m) => listed.includes(m));
}
export const OPENCODE_FALLBACKS = ["opencode-go/mimo-v2.6-flash", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-pro"];
/** What the Go plan ($10) allows a month, per model (approximate, 2026-11-22), shown in the OpenCode card. */
export const OPENCODE_MONTHLY_REQUESTS = [
    { id: "opencode-go/beam-free", name: "Beam Free", requests: Infinity },
    { id: "opencode-go/kimi-k3", name: "Kimi K3", requests: 98 },
    { id: "opencode-go/mimo-v2.6-pro", name: "MiMo-V2.6-Pro", requests: 3260 },
    { id: "opencode-go/glm-5.3", name: "GLM-5.3", requests: 2640 },
    { id: "opencode-go/mimo-v2.6-flash", name: "MiMo-V2.6-Flash", requests: 30100 },
    { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", requests: 43300 },
];
/**
 * The models OpenCode Go may use for a task, in order: the configured small and strong, then the fallbacks. No
 * duplicates; kimi appears only when configured.
 *
 * @param s - The OpenCode Go settings.
 */
export function opencodeModelOrder(s) {
    return [...new Set([s.small || OPENCODE_DEFAULTS.small, s.strong || OPENCODE_DEFAULTS.strong, ...OPENCODE_FALLBACKS])];
}
/**
 * The first model that is not cooling down. `first` (the task's own pick) is tried before the order; `skip` models
 * (one that just answered 429) are never returned.
 *
 * @param order - The models in order (opencodeModelOrder).
 * @param until - Each model's cooldown end (ms since epoch); absent or past means free.
 * @param now - Now (ms).
 * @param first - The model to prefer, when free.
 * @param skip - Models to leave out.
 * @returns The model id, or undefined when all are cooling down.
 */
export function opencodeFreeModel(order, until, now, first, skip = []) {
    const free = (m) => !skip.includes(m) && (until[m] ?? 0) <= now;
    if (first && free(first))
        return first;
    return order.find(free);
}
/**
 * The model the user set for a task (the picker or the task file), or undefined. While it is set nothing switches it: the
 * task waits or stops with a reason. `@low` / `@medium` / `@high` alone is Codex's effort, not a model.
 *
 * @param t - The task.
 */
export const pinnedModel = (t) => (t.model && !t.model.startsWith("@") && t.model !== "ghostcli/*" ? t.model : undefined);
/**
 * The reason a task with a set model stopped or waits, in Hebrew and English.
 *
 * @param model - The set model.
 * @param he - Why, in Hebrew.
 * @param en - Why, in English.
 */
export const pinnedReason = (model, he, en) => `המודל ${model} נקבע ידנית למשימה, ולכן היא לא עוברת למודל אחר: ${he}. / The model ${model} was set by hand for this task, so it is not switched: ${en}.`;
/** A model id without its connection (`opencode-go/kimi-k3` → `kimi-k3`), for cards. */
export const opencodeModelName = (id) => id.replace(new RegExp(`^(${OPENCODE_PROVIDER}|openrouter|mistral|nvidia-nim|zai)/`), "");
/** How many stop reasons a task keeps. */
export const STOPS_KEPT = 10;
/**
 * The inbox's `lastError` when the git program cannot be started (not installed, or not on PATH). The page shows its
 * own Hebrew and English text for it instead of the raw system message (on Windows, cmd.exe's "is not recognized").
 */
export const INBOX_GIT_MISSING = "Git for Windows is not installed / not found: install it from git-scm.com (or `winget install Git.Git`) and restart KesherAI.";
/**
 * The 3-hour band (0–7) a time falls in, on the local day of a fixed timezone offset. No host timezone is read, so the
 * result is the same on every machine.
 *
 * @param at - When it happened (ms).
 * @param tzOffsetMinutes - The timezone offset as `Date.getTimezoneOffset()` returns it: minutes west of UTC (Israel
 *   in winter = -120).
 * @returns 0 for 00–03, up to 7 for 21–24, in that timezone.
 */
export function relayHourBand(at, tzOffsetMinutes) {
    const h = new Date(at - tzOffsetMinutes * 60_000).getUTCHours();
    return Math.floor(h / 3);
}
/** Tries a band needs before it can be called good or weak (runs, or {@link WEAK_PROBES} probes when it has few runs). */
export const HOUR_MIN_TRIES = 3;
/** Probes a band without enough runs needs before it can be called weak. */
export const WEAK_PROBES = 8;
/** A band is weak below this success share, good from {@link GOOD_SHARE}. */
export const WEAK_SHARE = 0.3;
export const GOOD_SHARE = 0.5;
/** Per day, every count is multiplied by this, so old weeks weigh less (Roee, 29.11). */
export const HOUR_DECAY = 0.97;
/**
 * Whether a band works well, from its counts. The share is runs ok / runs when the band has at least
 * {@link HOUR_MIN_TRIES} runs, else probes answered / probes. Weak: at least 3 runs (or, with fewer runs, 8 probes)
 * and a share under 0.3. Good: at least 3 tries and a share of 0.5 or more. Anything else is unknown, and an unknown
 * band is allowed, so it keeps learning.
 *
 * @param b - The band's counts (may be fractional after the daily decay).
 */
export function relayHourVerdict(b) {
    const byRuns = b.runs >= HOUR_MIN_TRIES;
    const n = byRuns ? b.runs : b.probes;
    if (n < HOUR_MIN_TRIES)
        return "unknown";
    const share = (byRuns ? b.ok : b.probesOk) / n;
    if (n >= (byRuns ? HOUR_MIN_TRIES : WEAK_PROBES) && share < WEAK_SHARE)
        return "weak";
    return share >= GOOD_SHARE ? "good" : "unknown";
}
/** Eight empty bands. */
export function emptyRelayHours() {
    return Array.from({ length: 8 }, (_, band) => ({ band, probes: 0, probesOk: 0, runs: 0, ok: 0 }));
}
/**
 * The durable per-band counts: the report's bands from the attempts the log still holds (the one-time migration).
 *
 * @param log - The attempts, oldest first.
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 */
export function relayHoursFromLog(log, tzOffsetMinutes) {
    return relayReport(log, tzOffsetMinutes).byHour;
}
/**
 * Adds one finished attempt to the bands (returns new bands).
 *
 * @param bands - The 8 bands.
 * @param at - When it ended (ms).
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 * @param what - A probe (`probe`) or a task run, and whether it worked.
 */
export function addRelayHour(bands, at, tzOffsetMinutes, what) {
    const i = relayHourBand(at, tzOffsetMinutes);
    return bands.map((b) => {
        if (b.band !== i)
            return b;
        return what.probe ? { ...b, probes: b.probes + 1, probesOk: b.probesOk + (what.ok ? 1 : 0) } : { ...b, runs: b.runs + 1, ok: b.ok + (what.ok ? 1 : 0) };
    });
}
/** Every count times {@link HOUR_DECAY} to the power of `days` (the slow forgetting, one step per day). */
export function decayRelayHours(bands, days = 1) {
    const f = HOUR_DECAY ** Math.max(0, days);
    return bands.map((b) => ({ band: b.band, probes: b.probes * f, probesOk: b.probesOk * f, runs: b.runs * f, ok: b.ok * f }));
}
/**
 * Which bands GhostCLI may start tasks in. The manual list wins when it names any band; else the learned one (every
 * band that is not weak); when the stats call every band weak it falls back to all bands, so it can keep learning.
 *
 * @param bands - The durable stats.
 * @param manual - The manual list (0–7), if any.
 */
export function allowedRelayBands(bands, manual) {
    const verdicts = Array.from({ length: 8 }, (_, i) => (bands[i] ? relayHourVerdict(bands[i]) : "unknown"));
    const picked = [...new Set((manual ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < 8))];
    if (picked.length)
        return { allowed: Array.from({ length: 8 }, (_, i) => picked.includes(i)), source: "manual", verdicts };
    const learned = verdicts.map((v) => v !== "weak");
    return learned.some(Boolean) ? { allowed: learned, source: verdicts.includes("weak") ? "learned" : "all", verdicts } : { allowed: learned.map(() => true), source: "all", verdicts };
}
/**
 * When the next allowed band starts, if the current one is not allowed.
 *
 * @param allowed - Per band, 8 entries.
 * @param at - Now (ms).
 * @param tzOffsetMinutes - The PC's timezone offset (minutes west of UTC).
 * @returns Undefined when the current band is allowed (or none is); else the band and its start (ms).
 */
export function nextAllowedBand(allowed, at, tzOffsetMinutes) {
    const cur = relayHourBand(at, tzOffsetMinutes);
    if (allowed[cur] !== false || !allowed.some(Boolean))
        return undefined;
    const BAND = 3 * 3_600_000;
    const intoBand = (((at - tzOffsetMinutes * 60_000) % BAND) + BAND) % BAND;
    for (let i = 1; i <= 8; i++) {
        const band = (cur + i) % 8;
        if (allowed[band])
            return { band, start: at - intoBand + i * BAND };
    }
    return undefined;
}
/** The allowed bands as ranges for the card: [true at 4,5,6,7] gives "12–24"; neighbours join, "18–21, 03–06" otherwise. */
export function formatBandRanges(allowed) {
    const hh = (h) => String(h).padStart(2, "0");
    const out = [];
    for (let i = 0; i < 8; i++) {
        if (!allowed[i])
            continue;
        let j = i;
        while (allowed[j + 1] && j < 7)
            j++;
        out.push(`${hh(i * 3)}–${hh((j + 1) * 3)}`);
        i = j;
    }
    return out.join(", ");
}
/** Relay task runs in a row that must fail before the 15-minute availability checks start again (Roee, 27.11). */
export const RELAY_FAILS_BEFORE_PROBE = 3;
/**
 * Whether the relay's small availability check should run (Roee, 27.11: GhostCLI answers reliably now, so stop
 * checking it all the time and check again only after it failed several times in a row). It runs when nothing is
 * known yet, while the last check said it does not answer (until it answers again), or after
 * {@link RELAY_FAILS_BEFORE_PROBE} task runs in a row ended failed or rate-limited.
 *
 * @param log - The attempts, oldest first.
 * @param health - The last check, if any.
 * @returns True when a check should run (the caller still spaces checks 15 minutes apart).
 */
export function relayNeedsProbe(log, health) {
    if (!health || !health.ok)
        return true;
    const runs = log.filter((r) => r.status !== "probe-ok" && r.status !== "probe-failed" && r.at > health.at);
    const tail = runs.slice(-RELAY_FAILS_BEFORE_PROBE);
    return tail.length === RELAY_FAILS_BEFORE_PROBE && tail.every((r) => r.status === "failed" || r.status === "rate-limited");
}
/**
 * Each task once, by its best outcome across its attempts (see `RelayReport.byTask`).
 *
 * @param runs - The attempts (check messages are skipped).
 * @returns The per-task counts.
 */
export function relayTaskOutcomes(runs) {
    const by = new Map();
    for (const r of runs) {
        if (r.status === "probe-ok" || r.status === "probe-failed")
            continue;
        const list = by.get(r.id);
        if (list)
            list.push(r);
        else
            by.set(r.id, [r]);
    }
    const out = { tasks: by.size, done: 0, failed: 0, stopped: 0, server: 0, limited: 0, handedOff: 0 };
    for (const list of by.values()) {
        if (list.some((r) => r.status === "done" || r.status === "partial"))
            out.done++;
        else if (list.some((r) => !!r.why && r.why !== "server"))
            out.stopped++;
        else if (list.some((r) => (r.status === "failed" || r.status === "declined") && !r.why))
            out.failed++;
        else if (list.some((r) => r.why === "server"))
            out.server++;
        else if (list.some((r) => r.status === "handed-off"))
            out.handedOff++;
        else
            out.limited++;
    }
    return out;
}
/**
 * GhostCLI's success in percent, by task: done ÷ (done + failed + server + limited); KesherAI's stops do not count.
 *
 * @param b - The per-task counts.
 * @returns The percent, or undefined when no task ended either way on GhostCLI's side.
 */
export function relaySuccessPct(b) {
    const n = b.done + b.failed + b.server + b.limited;
    return n ? Math.round((b.done / n) * 100) : undefined;
}
/**
 * Sums one day of relay attempts (check messages already left out).
 *
 * @param runs - The day's attempts.
 * @returns Attempts by outcome, failures on GhostCLI's side only, and the tasks once each.
 */
export function relayDay(runs) {
    const failedish = (r) => r.status === "failed" || r.status === "declined";
    const byTask = relayTaskOutcomes(runs);
    const pct = relaySuccessPct(byTask);
    return {
        runs: runs.length,
        done: runs.filter((r) => r.status === "done").length,
        partial: runs.filter((r) => r.status === "partial").length,
        failed: runs.filter((r) => failedish(r) && (!r.why || r.why === "server")).length,
        stopped: runs.filter((r) => failedish(r) && !!r.why && r.why !== "server").length,
        rateLimited: runs.filter((r) => r.status === "rate-limited").length,
        byTask,
        ...(pct !== undefined ? { successPct: pct } : {}),
    };
}
/**
 * Sums relay attempts into the trial report.
 *
 * @param log - The attempts, oldest first.
 * @param tzOffsetMinutes - The viewer's timezone offset (minutes west of UTC, as `Date.getTimezoneOffset()`), for the
 *   results by hour band; omitted = the host's own offset.
 * @param dayStart - When today began (ms): the report then also holds `today`.
 * @returns The report.
 */
export function relayReport(log, tzOffsetMinutes = new Date().getTimezoneOffset(), dayStart) {
    const probes = log.filter((r) => r.status === "probe-ok" || r.status === "probe-failed");
    const tasks = log.filter((r) => r.status !== "probe-ok" && r.status !== "probe-failed");
    const finished = tasks.filter((r) => r.status === "done" || r.status === "partial");
    const limited = tasks.filter((r) => r.status === "rate-limited");
    const byHour = Array.from({ length: 8 }, (_, band) => ({ band, probes: 0, probesOk: 0, runs: 0, ok: 0 }));
    for (const r of log) {
        const b = byHour[relayHourBand(r.at, tzOffsetMinutes)];
        if (r.status === "probe-ok" || r.status === "probe-failed") {
            b.probes++;
            if (r.status === "probe-ok")
                b.probesOk++;
        }
        else {
            b.runs++;
            if (r.status === "done" || r.status === "partial")
                b.ok++;
        }
    }
    const byTask = relayTaskOutcomes(tasks);
    const todays = dayStart === undefined ? [] : tasks.filter((r) => r.at >= dayStart);
    return {
        probes: probes.length,
        probesOk: probes.filter((r) => r.status === "probe-ok").length,
        runs: tasks.length,
        done: tasks.filter((r) => r.status === "done").length,
        partial: tasks.filter((r) => r.status === "partial").length,
        failed: tasks.filter((r) => (r.status === "failed" || r.status === "declined") && !r.why).length,
        handedOff: tasks.filter((r) => r.status === "handed-off").length,
        stopped: tasks.filter((r) => (r.status === "failed" || r.status === "declined") && !!r.why && r.why !== "server").length,
        server: tasks.filter((r) => r.why === "server").length,
        rateLimited: limited.length,
        byTask,
        ...(byTask.done + byTask.failed ? { taskSuccessPct: Math.round((byTask.done / (byTask.done + byTask.failed)) * 100) } : {}),
        ...(relaySuccessPct(byTask) !== undefined ? { taskSuccessPctAll: relaySuccessPct(byTask) } : {}),
        ...(limited.length ? { lastRateLimitAt: limited[limited.length - 1].at } : {}),
        ...(finished.length ? { avgMinutes: Math.round(finished.reduce((n, r) => n + r.ms, 0) / finished.length / 6_000) / 10 } : {}),
        ...(tasks.length ? { since: tasks[0].at } : {}),
        recent: tasks.slice(-20).reverse(),
        byHour,
        ...(dayStart !== undefined && todays.length ? { today: relayDay(todays) } : {}),
    };
}
/** What the PC answers (HTTP 409) when Run is pressed on an Antigravity task while another one runs. */
export const BUSY_RUN_TEXT = { he: "משימה רצה, אין להריץ עד שתסתיים", en: "A task is running; do not run another until it ends" };
/** An Antigravity reading without a reset time is trusted this long (ms). */
export const AG_READING_TRUST_MS = 6 * 3600_000;
/**
 * Whether an Antigravity quota reading is too old to say anything (r-20261227-166): its own reset time has passed (all
 * of them, when it gives some), or it has none and is older than 6 hours, or an Antigravity run ended well after it.
 *
 * @param q - The reading.
 * @param now - The clock (ms).
 * @param okAt - When the last successful Antigravity run ended (ms), when known.
 * @returns True when the reading must not show as "out" nor stop a start.
 */
export function antigravityReadingStale(q, now, okAt) {
    if (okAt !== undefined && okAt > q.at)
        return true;
    const resets = q.models.map((m) => m.resetAt).filter((r) => typeof r === "number" && r > 0);
    return resets.length ? Math.max(...resets) <= now : now - q.at > AG_READING_TRUST_MS;
}
/** When the last Antigravity task ended well (ms), from the inbox's tasks. */
export function lastAntigravityOkAt(tasks) {
    let at;
    for (const t of tasks)
        if (t.runBy === "antigravity" && t.status === "done" && t.endedAt && (at === undefined || t.endedAt > at))
            at = t.endedAt;
    return at;
}
/** A short summary for a line: the best model's share left and, when all are used up, the earliest reset. */
export function antigravityQuotaSummary(q) {
    const left = Math.max(0, ...q.models.map((m) => m.left));
    const resets = q.models.filter((m) => m.left <= 0 && m.resetAt).map((m) => m.resetAt);
    return { left, ...(left <= 0 && resets.length ? { resetAt: Math.min(...resets) } : {}) };
}
