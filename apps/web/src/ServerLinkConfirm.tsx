import { useEffect, useId, useRef } from "react";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What ServerLinkConfirm shows and what its two buttons do. */
export interface ServerLinkConfirmProps {
  /** The computer the link points at, shown large and isolated (`host:port`). */
  host: string;
  /** The full address of that computer, shown LTR and wrapping inside the box. */
  endpoint: string;
  /** The link's shared access signature / key, shown only inside the disclosure. */
  sas?: string;
  /**
   * `overlay`: a bottom sheet in the thumb zone on a 390 px phone, the same card as a centered dialog (max 480 px) on
   * a 1280 px desktop; `chat`: the same content as a compact card inside a chat message, with no backdrop.
   */
  variant?: "overlay" | "chat";
  /** Connect to the linked computer (the action the card exists for). */
  onApprove?: () => void;
  /** Do not connect and close the card — the safe choice, the first button, and the one holding the focus. */
  onReject?: () => void;
}

/**
 * The confirm shown when another app opens a `kesherai://connect?server=…` link: the app never switches computers by
 * itself. The address, endpoint and SAS are always inside `<bdi dir="ltr">`, so an RTL page cannot reorder them; the
 * endpoint and SAS sit behind a disclosure, never in the open. Reject is first and holds the focus (an accidental
 * Enter never connects), Approve is never autofocused, and the two are 12 px apart so a thumb cannot hit both.
 * Styling is in styles.css (`.slc-*`), which the test measures in a real browser.
 *
 * @param props - The link's host, endpoint, optional SAS, the variant, and the two callbacks.
 * @returns The card, as a fixed overlay or as an in-chat card.
 */
export function ServerLinkConfirm({
  host,
  endpoint,
  sas,
  variant = "overlay",
  onApprove,
  onReject,
}: ServerLinkConfirmProps) {
  const rejectRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const overlay = variant === "overlay";

  // Esc closes the overlay without connecting (the same as Reject); the in-chat card is in the message flow, no Esc.
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onReject?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay, onReject]);

  return (
    <div
      className={overlay ? "slc-overlay" : "slc-chat"}
      role={overlay ? "dialog" : "group"}
      aria-modal={overlay ? "true" : undefined}
      aria-labelledby={titleId}
      onClick={(e) => {
        // Tapping the dimmed area outside the card is the safe choice too.
        if (overlay && e.target === e.currentTarget) onReject?.();
      }}
    >
      <div className="slc-card">
        <h3 className="slc-title" id={titleId}>
          {L("להתחבר לשרת אחר?", "Connect to another server?")}
        </h3>
        <p className="slc-body">
          {L("קישור מאפליקציה אחרת מבקש ש-KesherAI יתחבר אל:", "A link from another app wants KesherAI to connect to:")}
        </p>
        <div className="slc-host">
          <bdi dir="ltr">{host}</bdi>
        </div>
        <details className="slc-disclosure">
          <summary>{L("כתובת מלאה ומפתח SAS", "Endpoint & SAS")}</summary>
          <dl>
            <dt>{L("כתובת", "Endpoint")}</dt>
            <dd>
              <bdi dir="ltr">{endpoint}</bdi>
            </dd>
            {sas ? (
              <>
                <dt>{L("מפתח SAS", "SAS token")}</dt>
                <dd>
                  <bdi dir="ltr">{sas}</bdi>
                </dd>
              </>
            ) : null}
          </dl>
        </details>
        <div className="slc-actions">
          <button
            type="button"
            className="slc-reject"
            data-testid="server-link-reject"
            ref={rejectRef}
            // The safe choice has the focus: an accidental Enter does not switch computers.
            autoFocus
            onClick={() => onReject?.()}
          >
            {L("דחה", "Reject")}
          </button>
          <button
            type="button"
            className="primary slc-approve"
            data-testid="server-link-approve"
            onClick={() => onApprove?.()}
          >
            {L("אשר", "Approve")}
          </button>
        </div>
      </div>
    </div>
  );
}
