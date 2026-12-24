import { getLocale, he$ } from "../i18n";
import type { InstallView } from "./InstallOffer";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The size the Install window shows.
 *
 * @param info - What the server says about the installable.
 * @returns "~1.2 GB", "120 MB", "nothing to download" (editors), or "shown in Downloads" when the installer does not say.
 */
export function installSize(info: InstallView | null): string {
  if (info?.sizeMb !== undefined) return `${info.sizeMb < 0.1 ? "<0.1" : info.sizeMb} MB`;
  if (info?.sizeGb === undefined) return L("יוצג בהורדות", "shown in Downloads");
  if (info.sizeGb === 0) return L("בלי הורדה", "nothing to download");
  return `${info.approx ? "~" : ""}${info.sizeGb < 1 ? `${Math.max(1, Math.round(info.sizeGb * 1024))} MB` : `${info.sizeGb} GB`}`;
}
