/**
 * The "package to send to a student": one short message (Hebrew or English) that a friend, a lecturer or a student
 * can forward on WhatsApp, e-mail or SMS. It says what KesherAI Study does, how to get it (the phone alone, or the
 * computer), and the first three taps, so the student needs nothing else.
 *
 * Pure text: no model, no network and nothing personal in it, so it works the same on the computer and in remote.
 * The only link it holds is the project's public releases page ({@link branding}).
 */
import { branding } from "./branding.config.js";

/** The language of the message. */
export type PackLang = "he" | "en";

/** The student package, ready to show and to send. */
export interface StudentPack {
  /** A short heading for the card and for e-mail subjects. */
  title: string;
  /** The whole message as plain text (line breaks only; no markup), at most {@link MAX_PACK_CHARS} characters. */
  message: string;
  /** The same content as separate lines, for showing it in the interface. */
  steps: string[];
  /** The public page the student downloads from. */
  link: string;
}

/** Longest message: one SMS-friendly screen, and far under any messaging app's limit. */
export const MAX_PACK_CHARS = 900;

/** The public page to download the app from (the latest release). */
export function packLink(): string {
  return `${branding.repositoryUrl}/releases/latest`;
}

const TEXT = {
  he: {
    title: "KesherAI ללימודים",
    intro: "KesherAI עוזר ללמוד: מקליט הרצאות ומסכם אותן, בונה כרטיסיות ובחנים, ועונה על שאלות מהחומר שלך. חינמי, והחומרים נשארים אצלך.",
    steps: [
      "1. מורידים מהקישור: קובץ ההתקנה למחשב, או אפליקציית האנדרואיד לטלפון (הטלפון מספיק, אין צורך במחשב).",
      "2. בפעם הראשונה בוחרים \"סטודנט/ית\".",
      "3. מצלמים את מערכת השעות או כותבים קורס אחד: זה הכול, והמערכת מכינה את השאר.",
    ],
    link: "להורדה",
  },
  en: {
    title: "KesherAI for studying",
    intro: "KesherAI helps you study: it records and summarizes lectures, makes flashcards and quizzes, and answers questions from your own material. It is free, and your material stays with you.",
    steps: [
      "1. Download it from the link: the installer for a computer, or the Android app for a phone (a phone alone is enough, no computer needed).",
      "2. The first time, choose \"Student\".",
      "3. Photograph your timetable or type one course: that is all, it sets up the rest.",
    ],
    link: "Download",
  },
} as const;

/**
 * Builds the student package.
 *
 * @param lang - The message's language.
 * @param note - An optional personal line the sender adds on top (for example "Hi Dana,"); trimmed, control
 *   characters removed and cut to 120 characters, so a pasted blob cannot make the message huge.
 */
export function buildStudentPack(lang: PackLang, note = ""): StudentPack {
  const t = TEXT[lang];
  const link = packLink();
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed here
  const own = note.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120);
  const steps = [t.intro, ...t.steps];
  const lines = [...(own ? [own, ""] : []), t.intro, "", ...t.steps, "", `${t.link}: ${link}`];
  return { title: t.title, message: lines.join("\n").slice(0, MAX_PACK_CHARS), steps, link };
}

/** The WhatsApp link that opens a chat picker with the message filled in (https only; nothing is sent by itself). */
export function whatsappLink(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** The mailto link with the message filled in (the e-mail app opens; the sender picks the address). */
export function mailtoLink(pack: StudentPack): string {
  return `mailto:?subject=${encodeURIComponent(pack.title)}&body=${encodeURIComponent(pack.message)}`;
}
