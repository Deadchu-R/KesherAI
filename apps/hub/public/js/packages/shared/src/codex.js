/** The defaults: off, 20 tasks a day, Codex's own model, no large tasks, takes from the queue once it is on, 300 quick answers a day. */
export const CODEX_DEFAULTS = { enabled: false, dailyCap: 20, model: "", takeHeavy: false, pull: true, askCap: 300 };
/**
 * The settings as saved, cleaned (anything odd falls back to the default).
 *
 * @param x - What was saved (anything).
 * @returns The settings.
 */
export function codexSettingsOf(x) {
    const o = x && typeof x === "object" ? x : {};
    const cap = typeof o.dailyCap === "number" && Number.isFinite(o.dailyCap) ? Math.max(0, Math.min(200, Math.round(o.dailyCap))) : CODEX_DEFAULTS.dailyCap;
    const model = typeof o.model === "string" && /^[\w.:/-]{0,80}$/.test(o.model.trim()) ? o.model.trim() : CODEX_DEFAULTS.model;
    const askCap = typeof o.askCap === "number" && Number.isFinite(o.askCap) ? Math.max(0, Math.min(2000, Math.round(o.askCap))) : CODEX_DEFAULTS.askCap;
    return { enabled: o.enabled === true, dailyCap: cap, model, takeHeavy: o.takeHeavy === true, pull: o.pull !== false, askCap };
}
