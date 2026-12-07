/**
 * The words for a `.mcpb` extension's publisher signature (core `mcpb-signature.ts`), shown on its card and on the
 * approval card. Pure, so the PC, the phone over remote and the chat panel say the same thing.
 */

/** What core sends about a signature (no certificate bytes). */
export interface ExtSignature {
  status: "signed" | "self-signed" | "untrusted" | "invalid" | "unsigned";
  publisher?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  fingerprint?: string;
  reason?: string;
}

/** One badge: its tone (CSS pill class), the label and a one-line reason, in Hebrew and English. */
export interface SignatureBadgeWords {
  tone: "good" | "warn" | "bad";
  he: string;
  en: string;
  whyHe: string;
  whyEn: string;
}

/**
 * The badge for an extension's signature, or undefined when nothing is known (installed from a folder or before
 * signatures were checked). An unsigned or broken signature is always shown, never hidden.
 *
 * @param s - The extension's `signature` field.
 */
export function signatureBadge(s: ExtSignature | undefined): SignatureBadgeWords | undefined {
  if (!s) return undefined;
  const who = s.publisher ?? "?";
  switch (s.status) {
    case "signed":
      return { tone: "good", he: "חתום", en: "Signed", whyHe: `חתום על ידי ${who}, דרך ${s.issuer ?? "רשות מוכרת"}.`, whyEn: `Signed by ${who}, through ${s.issuer ?? "a trusted authority"}.` };
    case "self-signed":
      return { tone: "warn", he: "חתימה עצמית", en: "Self-signed", whyHe: `חתום על ידי ${who} בתעודה שהוא הנפיק לעצמו: אין מי שמאשר שזה הוא.`, whyEn: `Signed by ${who} with a certificate it made itself: no one vouches it is them.` };
    case "untrusted":
      return { tone: "warn", he: "חתימה לא מוכרת", en: "Unknown signer", whyHe: `חתום על ידי ${who}, אבל התעודה לא מובילה לרשות שהמחשב סומך עליה או לא נועדה לחתימת קוד.`, whyEn: `Signed by ${who}, but the certificate does not lead to an authority this computer trusts, or is not for signing code.` };
    case "invalid":
      return { tone: "bad", he: "חתימה שבורה", en: "Broken signature", whyHe: "יש חתימה אבל היא לא מתאימה לקובץ: ייתכן שהוא שונה אחרי החתימה. התקינו רק אם אתם סומכים על המקור.", whyEn: "There is a signature but it does not match the file: it may have been changed after signing. Install only if you trust where it came from." };
    default:
      return { tone: "warn", he: "לא חתום", en: "Unsigned", whyHe: "אין חתימה של המפרסם, אז אי אפשר לדעת מי בנה אותה.", whyEn: "There is no publisher signature, so there is no telling who built it." };
  }
}
