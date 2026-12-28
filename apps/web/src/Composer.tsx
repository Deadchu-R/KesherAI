/**
 * The one message composer: the box you write in (with its "/" and "@" menus) and the row under it. An open chat, a
 * new chat, the start screen and the code start all use it, so sending, dictation, inserting and dropping files behave
 * the same everywhere. What only a running chat has (queue, stop, context ring) comes in through `children` and `bar`.
 */
import { useState, type ComponentProps, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { useChatAttach } from "./ChatAttach";
import { ComposerBar } from "./ComposerBar";
import { getLocale, he$ } from "./i18n";
import { PromptTextarea } from "./SlashMenu";

/** The bridge the desktop app gives the page: the path of a dropped file. */
const desktop = () => (globalThis as { kesherDesktop?: { pathOf?: (file: File) => string } }).kesherDesktop;

/**
 * Adds a piece of text on its own line (the + menu, an attachment).
 *
 * @param box - The box's text.
 * @param text - What to add.
 * @returns The new text of the box.
 */
export const appendLine = (box: string, text: string): string => `${box}${box && !box.endsWith("\n") ? "\n" : ""}${text}`;

/**
 * Adds dictated words after what is written.
 *
 * @param box - The box's text.
 * @param words - What was heard.
 * @returns The new text of the box.
 */
export const appendDictation = (box: string, words: string): string => (box ? `${box.trimEnd()} ${words}` : words);

type Box = Pick<ComponentProps<typeof PromptTextarea>, "rows" | "autoFocus" | "placeholder" | "commands" | "at" | "aria-label">;

/**
 * @param props.value - The box's text; `onValue` sets it.
 * @param props.onSend - Enter or the send button; `alt` when Alt was held (a running chat steers with it).
 * @param props.attachments - The + menu's attachments (useChatAttach); dropped files go there too (desktop app).
 * @param props.dictate - Show the microphone.
 * @param props.bar - What this place shows on the row under the box.
 * @param props.className - Added to the form's `composer` class.
 * @param props.above - Above the box (helpers, warnings).
 * @param props.children - Between the text and the row (attached files, the queue).
 */
export function Composer({ value, onValue, onSend, attachments, dictate, bar, className, above, children, ...box }: Box & {
  value: string;
  onValue: Dispatch<SetStateAction<string>>;
  onSend: (alt: boolean) => void;
  attachments: Pick<ReturnType<typeof useChatAttach>, "menu" | "attach">;
  dictate: boolean;
  bar: Omit<ComponentProps<typeof ComposerBar>, "attach" | "onInsert" | "onDictate" | "canSend"> & { canSend?: boolean };
  className?: string;
  above?: ReactNode;
  children?: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  // One line at rest on a phone: the long hint ("/" commands, "@" …) would be cut there.
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;
  return (
    <form
      className={`composer${className ? ` ${className}` : ""}${dragging ? " dragging" : ""}`}
      onSubmit={(e) => { e.preventDefault(); onSend(false); }}
      onDragOver={(e) => { if (desktop()?.pathOf) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        const bridge = desktop();
        if (!bridge?.pathOf) return;
        e.preventDefault();
        setDragging(false);
        void attachments.attach([...e.dataTransfer.files].map((f) => bridge.pathOf!(f)).filter(Boolean));
      }}
    >
      {above}
      <div className="box">
        <PromptTextarea
          {...box}
          {...(narrow ? { placeholder: getLocale() === "he" ? he$("כתבו הודעה…") : "Message…" } : {})}
          value={value}
          onValue={onValue}
          onKeyDown={(e) => {
            // Enter sends (a running chat queues it); Alt+Enter steers the running turn at its next step.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend(e.altKey);
            }
          }}
        />
        {children}
        <ComposerBar
          {...bar}
          attach={attachments.menu}
          onInsert={(text) => onValue((v) => appendLine(v, text))}
          {...(dictate ? { onDictate: (words: string) => onValue((v) => appendDictation(v, words)) } : {})}
          canSend={bar.canSend ?? !!value.trim()}
        />
      </div>
    </form>
  );
}
