import { NO_DAILY_LIMIT } from "./daily-limit.js";
/** Codex's reasoning levels KesherAI offers (Codex has more; the higher ones cost far more of the plan). */
export const CODEX_EFFORTS = ["low", "medium", "high"];
/** The models Settings offers (Codex's list on 14.12, cheapest family first; any other id may be typed). */
export const CODEX_MODELS = [
    { id: "gpt-6.2-sol", he: "Sol 6.2 (ברירת מחדל, חסכוני)", en: "Sol 6.2 (default, economical)" },
    { id: "gpt-6-luna", he: "Luna 6 (הכי זול, למשימות קטנות)", en: "Luna 6 (cheapest, small tasks)" },
    { id: "gpt-6.1-terra", he: "Terra 6.1", en: "Terra 6.1" },
    { id: "gpt-6.3-astra", he: "Astra 6.3 (הכי חזק, אוכל מכסה מהר)", en: "Astra 6.3 (strongest, uses the plan fast)" },
];
/** The most Codex tasks at once the owner may choose (each one runs checks on this PC). */
export const CODEX_MAX_PARALLEL = 12;
/** The most Codex tasks a day the owner may set. */
export const CODEX_MAX_DAILY = 1000;
/** The defaults: off, 3 at once, 500 tasks a day (the plan's own limit should stop it first), Sol at medium for code and at low for quick answers, no large tasks, takes from the queue once it is on, 300 quick answers a day. */
export const CODEX_DEFAULTS = { enabled: false, dailyCap: 500, parallel: 3, model: "gpt-6.2-sol", effort: "medium", askModel: "", askEffort: "low", takeHeavy: false, pull: true, askCap: 300 };
/** Whether a text is a Codex model id (letters, digits, dots, dashes; e.g. gpt-6.2-sol). */
export function isCodexModel(x) {
    return /^[a-z][\w.:-]{1,60}$/i.test(x);
}
/**
 * A task's model field split into the two choices the task page shows (the parts codexRunChoice reads).
 *
 * @param pick - The task's model field.
 * @returns The model and effort the task chose itself; "" = it leaves that one to the settings.
 */
export function codexPickParts(pick) {
    const m = /^([^@]*)(?:@(low|medium|high))?$/.exec((pick ?? "").trim());
    return { model: m?.[1] && isCodexModel(m[1]) ? m[1] : "", effort: m?.[2] ?? "" };
}
/**
 * The task's model field for a model and effort chosen on the task page.
 *
 * @param model - A Codex model id, or "" for the settings' model.
 * @param effort - A reasoning level, or "" for the settings' level.
 * @returns `<model>`, `<model>@<effort>`, `@<effort>` or "" (both from the settings).
 */
export function codexPickText(model, effort) {
    return effort ? `${model}@${effort}` : model;
}
/**
 * A task's own Codex choice (the task's model field): `<model>`, `<model>@<effort>` or `@<effort>`; the settings fill
 * what it leaves out. Anything else (another provider's model name) is ignored.
 *
 * @param pick - The task's model field.
 * @param s - The Codex settings.
 * @returns The model ("" = Codex's default) and effort for the run.
 */
export function codexRunChoice(pick, s) {
    const m = /^([^@]*)(?:@(low|medium|high))?$/.exec((pick ?? "").trim());
    const model = m?.[1] && isCodexModel(m[1]) && !m[1].includes("/") ? m[1] : s.model;
    return { model, effort: m?.[2] ?? s.effort };
}
/**
 * The settings as saved, cleaned (anything odd falls back to the default).
 *
 * @param x - What was saved (anything).
 * @returns The settings.
 */
export function codexSettingsOf(x) {
    const o = x && typeof x === "object" ? x : {};
    const cap = typeof o.dailyCap === "number" && Number.isFinite(o.dailyCap) ? (o.dailyCap === NO_DAILY_LIMIT ? NO_DAILY_LIMIT : Math.max(0, Math.min(CODEX_MAX_DAILY, Math.round(o.dailyCap)))) : CODEX_DEFAULTS.dailyCap;
    const model = typeof o.model === "string" && /^[\w.:/-]{0,80}$/.test(o.model.trim()) ? o.model.trim() : CODEX_DEFAULTS.model;
    const askCap = typeof o.askCap === "number" && Number.isFinite(o.askCap) ? (o.askCap === NO_DAILY_LIMIT ? NO_DAILY_LIMIT : Math.max(0, Math.min(2000, Math.round(o.askCap)))) : CODEX_DEFAULTS.askCap;
    const effortOf = (v, d) => (CODEX_EFFORTS.includes(v) ? v : d);
    const askModel = typeof o.askModel === "string" && /^[\w.:/-]{0,80}$/.test(o.askModel.trim()) ? o.askModel.trim() : CODEX_DEFAULTS.askModel;
    const parallel = typeof o.parallel === "number" && Number.isFinite(o.parallel) ? Math.max(1, Math.min(CODEX_MAX_PARALLEL, Math.round(o.parallel))) : CODEX_DEFAULTS.parallel;
    return { parallel, enabled: o.enabled === true, dailyCap: cap, model, effort: effortOf(o.effort, CODEX_DEFAULTS.effort), askModel, askEffort: effortOf(o.askEffort, CODEX_DEFAULTS.askEffort), takeHeavy: o.takeHeavy === true, pull: o.pull !== false, askCap };
}
