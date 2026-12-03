import { useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The app shell that adapts to two modes: inline (a card inside the chat) and page (full-screen page).
 * Uses container queries to switch layout based on available width.
 * @param props.mode - "inline" for a card in the chat, "page" for a full page.
 * @param props.children - The content to render inside the shell.
 * @param props.title - Optional title shown in page mode.
 * @param props.headerActions - Optional actions shown in the header (page mode only).
 */
export function AppShell({
  mode = "page",
  children,
  title,
  headerActions,
}: {
  mode?: "inline" | "page";
  children: React.ReactNode;
  title?: string;
  headerActions?: React.ReactNode;
}) {
  const [dir, setDir] = useState<"ltr" | "rtl">("ltr");

  useEffect(() => {
    const updateDir = () => {
      const htmlDir = document.documentElement.dir as "ltr" | "rtl";
      setDir(htmlDir || "ltr");
    };
    updateDir();
    const obs = new MutationObserver(updateDir);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["dir"] });
    return () => obs.disconnect();
  }, []);

  const isInline = mode === "inline";

  return (
    <div
      className={`app-shell ${isInline ? "app-shell-inline" : "app-shell-page"}`}
      dir={dir}
      style={{ "--shell-dir": dir } as React.CSSProperties}
    >
      {!isInline && title && (
        <div className="app-shell-header">
          <h1 className="app-shell-title">{title}</h1>
          {headerActions && <div className="app-shell-actions">{headerActions}</div>}
        </div>
      )}
      <div className="app-shell-content">{children}</div>
    </div>
  );
}