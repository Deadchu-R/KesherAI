/**
 * The parts left out of the first download that used to be in it: fetched once the app is up (main.tsx), so the
 * service worker keeps them and they open with the computer or the network away, as before. A part moved out of the
 * entry chunk gets a line here, and so does a page that must open with the computer away (Settings).
 */
import { getLocale, loadStrings } from "./i18n";

/** Fetches them all; one that fails is fetched again when it is first opened. */
export async function keepOfflineParts(): Promise<void> {
  await Promise.allSettled([
    loadStrings(getLocale() === "he" ? "en" : "he"),
    import("./pages/InboxPage"),
    import("./pages/Settings"),
    import("./pages/ConsoleMode"),
    import("./PhoneSettingsPanel"),
    import("./Annotator"),
    import("./SaveToCourse"),
    import("./DepInstallCard"),
    import("./chat/InstallOffer"),
  ]);
}
