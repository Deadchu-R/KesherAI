/**
 * Phone bottom sheet for the next edit (CD-13, c-35 §4.3).
 *
 * Pure string helpers for the 390 px action sheet over the code page:
 * Accept, Skip and Why. Strings are Hebrew and English (L(he, en)).
 * The React component lives in NextEditSheetPhone.tsx.
 */

export type NextEditPhoneAction = "accept" | "skip" | "why";

export interface NextEditPhoneStrings {
  accept: string;
  skip: string;
  why: string;
  title: string;
  whyText: string;
}

export const NEXT_EDIT_PHONE_HE: NextEditPhoneStrings = {
  accept: "קבל",
  skip: "דלג",
  why: "למה?",
  title: "העריכה הבאה",
  whyText: "המודל מציע עריכה זו כי היא ממשיכה את הקוד הקיים.",
};

export const NEXT_EDIT_PHONE_EN: NextEditPhoneStrings = {
  accept: "Accept",
  skip: "Skip",
  why: "Why?",
  title: "Next edit",
  whyText: "The model suggests this edit because it continues the existing code.",
};

/** Returns the phone sheet strings for the given language. */
export function nextEditPhoneStrings(lang: "he" | "en"): NextEditPhoneStrings {
  return lang === "he" ? NEXT_EDIT_PHONE_HE : NEXT_EDIT_PHONE_EN;
}
