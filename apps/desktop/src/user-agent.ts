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

/**
 * The user agent shown on Google's sign-in pages (Google sign-in compatibility, on by default, off in the pane's
 * instance sheet): the Chrome agent without its version ("Chrome/134.0…" → "Chrome"), as Ferdium does for
 * accounts.google.com (its `UserAgent.ts`, `userAgentWithoutChromeVersion`, set after the page has navigated, never
 * during a redirect). Still honest: the same engine and platform, only the version left out.
 *
 * @param ua - The Chrome user agent (`chromeUserAgent`).
 * @returns The same agent without the Chrome version.
 */
export function googleSignInUserAgent(ua: string): string {
  return ua.replace(/Chrome\/[\d.]+/, "Chrome");
}

/**
 * The User-Agent Client Hints headers (`Sec-CH-UA*`) kept in step with the user agent: any "Electron" brand (or the
 * app's own) is taken out, so the headers never name the embedding app while `navigator.userAgent` does not either.
 * The real brands (Chromium and its GREASE brand) stay as Chromium sends them, matching `navigator.userAgentData`.
 *
 * @param headers - A request's headers.
 * @returns The headers to send (the same object when nothing changed).
 */
export function cleanClientHints(headers: Record<string, string>): Record<string, string> {
  let changed = false;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (key === "sec-ch-ua" || key === "sec-ch-ua-full-version-list") {
      const brands = v.split(/,\s*/).filter((b) => !/^"(Electron|kesher|KesherAI)"/i.test(b));
      if (brands.length !== v.split(/,\s*/).length) changed = true;
      out[k] = brands.join(", ");
    } else out[k] = v;
  }
  return changed ? out : headers;
}

/**
 * Whether the app was started with a switch that marks it as automated to web pages (`navigator.webdriver` true, the
 * "controlled by automated software" state). KesherAI never starts with these; the pane warns if one is set.
 *
 * @param has - The app's `app.commandLine.hasSwitch`.
 * @returns The switches found.
 */
export function automationSwitches(has: (name: string) => boolean): string[] {
  return ["enable-automation", "remote-debugging-port", "remote-debugging-pipe", "headless"].filter(has);
}
