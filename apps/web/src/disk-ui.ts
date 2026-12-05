import { getLocale, he$ } from "./i18n";

/** Hebrew or English text for the current language (the Hebrew goes through `he$`, like everywhere else). */
export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
export const GB = 1024 ** 3;
/** Bytes as a short size: "12 GB", "3.4 GB", "250 MB". */
export const size = (b: number) => (b >= 10 * GB ? `${Math.round(b / GB)} GB` : b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`);
