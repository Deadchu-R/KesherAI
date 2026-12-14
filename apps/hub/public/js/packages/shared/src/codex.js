/** The defaults: off, 20 tasks a day, Codex's own model, no large tasks, takes from the queue once it is on. */
export const CODEX_DEFAULTS = { enabled: false, dailyCap: 20, model: "", takeHeavy: false, pull: true };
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
    return { enabled: o.enabled === true, dailyCap: cap, model, takeHeavy: o.takeHeavy === true, pull: o.pull !== false };
}
