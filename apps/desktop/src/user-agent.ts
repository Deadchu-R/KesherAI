/**
 * The browser pane's user agent. Electron's default names the app and "Electron/x.y.z"; Google's sign-in refuses
 * such embedded browsers ("This browser or app may not be secure"), so the pane presents the plain Chrome user agent
 * of the Chromium it really runs: honest about the engine and its version, without the app's own tokens.
 */

/**
 * Removes Electron's and the app's own tokens from a Chromium user agent.
 *
 * @param ua - Electron's default user agent (`session.getUserAgent()`).
 * @returns The same agent as Chrome of the same version shows it.
 * @example
 * chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) kesher/0.6.1 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36")
 * // "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36"
 */
export function chromeUserAgent(ua: string): string {
  return ua
    .replace(/ Electron\/\S+/g, "")
    .replace(/\(KHTML, like Gecko\)(?: (?!Chrome\/)\S+\/\S+)+ Chrome\//, "(KHTML, like Gecko) Chrome/");
}
