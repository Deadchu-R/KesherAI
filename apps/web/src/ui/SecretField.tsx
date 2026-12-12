import { useEffect, useState } from "react";
import { clipboardWrite } from "../clipboard";
import { getLocale, he$, t } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The dots shown in place of a secret (its real length is not shown). */
export const SECRET_MASK = "••••••••••••••••";

/**
 * The text a field shows: the value itself, or the mask while a secret is hidden.
 *
 * @param value - The value, when it is known here (a secret fetched on demand is not).
 * @param secret - Whether the value is a secret (masked until Show).
 * @param shown - The secret as fetched by Show, or "" while hidden.
 */
export function secretFieldText(value: string | undefined, secret: boolean, shown: string): string {
  if (!secret) return value ?? "";
  return shown || SECRET_MASK;
}

/**
 * One address or key on its own line, isolated left to right (so 127.0.0.1 and a key never flip inside a Hebrew
 * sentence), with Copy and, for a secret, Show/Hide. A secret is masked until Show. "Copied" is said aloud to a screen
 * reader through a polite live region, and on the button. Fits a 390 px phone: the value wraps, the buttons wrap below.
 *
 * @param p.label - What the value is ("Address", "Connection key"); it also names the buttons for a screen reader.
 * @param p.value - The value when it is already here.
 * @param p.secret - Masks the value until Show (default false).
 * @param p.load - For a secret the page does not hold: fetches it on Show or Copy (null when refused).
 */
export function SecretField(p: { label: string; value?: string; secret?: boolean; load?: () => Promise<string | null> }) {
  const secret = p.secret === true;
  const [shown, setShown] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!said) return;
    const id = setTimeout(() => setSaid(""), 3000);
    return () => clearTimeout(id);
  }, [said]);
  const get = async (): Promise<string | null> => {
    if (p.value !== undefined) return p.value;
    if (!p.load) return null;
    setBusy(true);
    try {
      return await p.load();
    } finally {
      setBusy(false);
    }
  };
  const toggle = async () => {
    if (shown) return setShown("");
    setShown((await get()) ?? "");
  };
  const copy = async () => {
    const text = await get();
    if (text) void clipboardWrite(text).then(() => setSaid(`${p.label}: ${t("copied")}`), () => undefined);
  };
  const hidden = secret && !shown;
  return (
    <div className="row small secret-field" style={{ flexWrap: "wrap", gap: 8, minWidth: 0 }}>
      <span className="muted">{p.label}</span>
      <code dir="ltr" className="bidi-iso" style={{ flex: "1 1 12em", minWidth: 0, overflowWrap: "anywhere" }} aria-label={hidden ? `${p.label}: ${L("מוסתר", "hidden")}` : undefined}>
        {secretFieldText(p.value, secret, shown)}
      </code>
      {secret && (
        <button type="button" disabled={busy} aria-pressed={!!shown} aria-label={`${shown ? L("הסתר", "Hide") : L("הצג", "Show")} ${p.label}`} onClick={() => void toggle()}>
          {shown ? L("הסתר", "Hide") : L("הצג", "Show")}
        </button>
      )}
      <button type="button" disabled={busy} aria-label={`${L("העתק", "Copy")} ${p.label}`} onClick={() => void copy()}>
        {said ? t("copied") : L("העתק", "Copy")}
      </button>
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
}
