/**
 * The hub's required settings, as `GET /api/config` reports them: yes or no per setting, never a value. Read by the hub
 * page (a "what is missing" screen) and by KesherAI's "Build your own hub" wizard.
 */
/** The variable names in the Cloudflare dashboard, in the order they are shown. */
export const HUB_SETUP_NAMES = [
    ["googleClientId", "GOOGLE_CLIENT_ID"],
    ["allowedEmail", "ALLOWED_EMAIL"],
];
/**
 * Reads the `setup` field of `/api/config`.
 *
 * @param value - The field as received.
 * @returns The flags, or undefined for an older hub or anything that is not two booleans.
 */
export function parseHubSetup(value) {
    if (!value || typeof value !== "object")
        return undefined;
    const v = value;
    return typeof v.allowedEmail === "boolean" && typeof v.googleClientId === "boolean" ? { allowedEmail: v.allowedEmail, googleClientId: v.googleClientId } : undefined;
}
/**
 * The names of the required settings that are not set.
 *
 * @param setup - The flags.
 * @returns Their names in the Cloudflare dashboard.
 */
export function missingHubSettings(setup) {
    return HUB_SETUP_NAMES.filter(([key]) => !setup[key]).map(([, name]) => name);
}
