import { useEffect, useMemo, useRef, useState } from "react";
import type { McpAppRef } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { appDocument, openLinkTarget, type AppCsp } from "./mcp-app-doc";
import { appThemeCss, McpAppHostBridge } from "./mcp-app-bridge";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Sites a person let a connector's view open in this session (`server` + " " + origin); asked once per pair. */
const allowedLinks = new Set<string>();

/**
 * A tool's own view inside the chat (MCP Apps, protocol 2026-01-26): a sandboxed frame (scripts only: no access to
 * KesherAI's page, cookies or storage), talking to KesherAI over postMessage. The view is given the tool's input and
 * result; it may call the tools its own server declared for it (one that changes things asks first), open https links
 * in the browser, and put text in the message box. Its messages go through McpAppHostBridge (mcp-app-bridge.ts).
 */
export function McpAppView({ app, onMessage }: { app: McpAppRef; onMessage?: (text: string) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<{ html: string; csp: AppCsp; border: boolean; tools: string[] } | null>(null);
  const [error, setError] = useState("");
  const [height, setHeight] = useState(320);
  // The frame's document is rebuilt when the theme or the direction changes (the frame reloads, so the view reads
  // its tokens again): the Claude/MCP tokens of the current theme, right-to-left for Hebrew.
  const dir = getLocale() === "he" ? "rtl" : "ltr";
  const theme = matchMedia("(prefers-color-scheme: dark)").matches || document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const doc = useMemo(
    () => page && { html: appDocument(page.html, page.csp, { style: appThemeCss({ theme, dir }), dir }), border: page.border, tools: page.tools },
    [page, theme, dir],
  );

  useEffect(() => {
    let off = false;
    void api<{ html: string; csp: AppCsp; prefersBorder: boolean; tools?: string[] }>(`/api/mcp/servers/${encodeURIComponent(app.server)}/ui?uri=${encodeURIComponent(app.uri)}`).then(
      // `tools`: what the server declared for its view (an older PC sends none: the view may then call no tool).
      (r) => !off && setPage({ html: r.html, csp: r.csp, border: r.prefersBorder, tools: r.tools ?? [] }),
      (e: Error) => !off && setError(e.message),
    );
    return () => {
      off = true;
    };
  }, [app.server, app.uri]);

  useEffect(() => {
    if (!doc) return;
    const win = () => frame.current?.contentWindow;
    const send = (m: object) => win()?.postMessage({ jsonrpc: "2.0", ...m }, "*");
    const appCall = (body: object) => api(`/api/mcp/servers/${encodeURIComponent(app.server)}/app-call`, { method: "POST", body });
    // The JSON-RPC router (mcp-app-bridge.ts): validates each message, answers ui/initialize, and forwards tools/call
    // only for the tools this view's server declared for it.
    const bridge = new McpAppHostBridge({
      tools: doc.tools,
      context: () => ({
        theme: matchMedia("(prefers-color-scheme: dark)").matches || document.documentElement.dataset.theme === "dark" ? "dark" : "light",
        locale: getLocale() === "he" ? "he-IL" : "en-US",
        platform: matchMedia("(pointer: coarse)").matches ? "mobile" : "desktop",
      }),
      initialized: () => {
        send({ method: "ui/notifications/tool-input", params: { arguments: app.input ?? {} } });
        send({ method: "ui/notifications/tool-result", params: app.result ?? {} });
      },
      size: setHeight,
      message: (text) => onMessage?.(text),
      callTool: async (name, args) => {
        const body = { name, arguments: args };
        try {
          return await appCall(body);
        } catch (err) {
          if (!/needs-confirm/.test((err as Error).message)) throw err;
          // A tool that changes things: the person says yes here first.
          if (!confirm(L(`האפליקציה בצ'אט רוצה להפעיל את "${name}". לאשר?`, `The app in the chat wants to run "${name}". Allow?`))) throw new Error("The user declined.");
          return appCall({ ...body, confirmed: true });
        }
      },
      openLink: async (url) => {
        const target = openLinkTarget(url);
        if ("error" in target) throw new Error(target.error);
        // Per connector: the person says yes to each new site this connector's view wants to open.
        const key = `${app.server} ${target.origin}`;
        if (!allowedLinks.has(key)) {
          if (!confirm(L(`האפליקציה בצ'אט ("${app.server}") רוצה לפתוח קישור:\n${target.href}\nלפתוח?`, `The app in the chat ("${app.server}") wants to open a link:\n${target.href}\nOpen it?`))) throw new Error("The user declined.");
          allowedLinks.add(key);
        }
        // In the desktop app this opens in the person's browser (the window's open handler).
        window.open(target.href, "_blank", "noopener,noreferrer");
      },
    });
    const onMsg = async (e: MessageEvent) => {
      // Only this frame's messages (a sandboxed frame has an opaque origin, so its window is the check).
      if (e.source !== win()) return;
      const answer = await bridge.handle(e.data);
      if (answer) win()?.postMessage(answer, "*");
    };
    addEventListener("message", onMsg);
    return () => {
      removeEventListener("message", onMsg);
      // Teardown: the view gets a moment to save before the frame goes.
      send({ id: Date.now(), method: "ui/resource-teardown", params: {} });
    };
  }, [doc, app, onMessage]);

  if (error) return <p className="muted small">{L("אי אפשר להציג את התצוגה של הכלי", "The tool's view could not be shown")}: {error}</p>;
  if (!doc) return <p className="muted small">…</p>;
  return (
    <iframe
      ref={frame}
      className={`mcp-app${doc.border ? " bordered" : ""}`}
      title={L("תצוגה של כלי", "Tool view")}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc.html}
      style={{ height }}
    />
  );
}
