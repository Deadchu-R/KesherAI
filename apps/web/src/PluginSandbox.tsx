import { useCallback, useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { closePanel, openSurface } from "./ArtifactPanel";
import { networkWords, sandboxBadge, type PluginSandboxInfo } from "./plugin-sandbox-view";
import { signatureBadge, type ExtSignature } from "./mcpb-signature-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./PluginSandbox.page.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server says about the sandbox on this computer (`GET /api/claude-plugins/sandbox`). */
interface SandboxState {
  on: boolean;
  status?: { active: boolean; tool?: string; reason?: string };
}

/** The part of a plugin the sandbox views need. */
interface PluginRow {
  name: string;
  enabled: boolean;
  sandbox: PluginSandboxInfo;
}

/**
 * The badge of one plugin: a pill ("Sandboxed" / "Not sandboxed") and, under it, why. Nothing for a plugin that brings
 * no program. Long words wrap inside the card at 390 px (`.sandbox-why`).
 *
 * @param props - `info`: the plugin's (or extension's) `sandbox` field; `kind`: whose it is (default a plugin).
 */
export function SandboxBadge({ info, kind = "plugin" }: { info: PluginSandboxInfo; kind?: "plugin" | "extension" }) {
  const b = sandboxBadge(info, kind);
  if (!b) return null;
  return (
    <div className="sandbox-line">
      <span className={`pill ${b.tone}`} data-sandbox={info.state}>{L(b.he, b.en)}</span>
      <span className="muted small sandbox-why" dir="auto">{L(b.whyHe, b.whyEn)}</span>
    </div>
  );
}

/**
 * The publisher signature line of an extension: a pill and why, wrapping inside the card on a 390 px phone.
 *
 * @param props - `sig`: the extension's signature field (nothing is drawn when it is missing).
 */
export function SignatureBadge({ sig }: { sig?: ExtSignature }) {
  const b = signatureBadge(sig);
  if (!b) return null;
  return (
    <div className="sandbox-line" data-signature={sig!.status}>
      <span className={`pill ${b.tone}`}>{L(b.he, b.en)}</span>
      <span className="muted small sandbox-why" dir="auto" title={sig!.fingerprint ? `SHA-256 ${sig!.fingerprint}` : undefined}>{L(b.whyHe, b.whyEn)}</span>
    </div>
  );
}

/**
 * The per-plugin network switch: closed until the user opens it. Only the PC changes it; the phone sees it.
 *
 * @param props - `name`: the plugin; `info`: its sandbox field; `onChange`: reload after a change; `url`: where the
 *   switch posts (default the plugin's network route; an extension passes `/api/extensions/<id>/network`).
 */
export function NetworkSwitch({ name, info, onChange, url }: { name: string; info: PluginSandboxInfo; onChange: () => void; url?: string }) {
  if (info.state === "none") return null;
  const w = networkWords(info.network);
  return (
    <label className="row small sandbox-network">
      <input
        type="checkbox"
        checked={info.network}
        disabled={isRemote()}
        onChange={(e) => void api(url ?? `/api/claude-plugins/${encodeURIComponent(name)}/network`, { method: "POST", body: { network: e.target.checked } }).then(onChange, (err: Error) => toast(err.message))}
      />
      <span dir="auto">{L(w.he, w.en)} <span className="muted">{L("(חל בחיבור הבא)", "(applies at the next connect)")}</span></span>
    </label>
  );
}

/**
 * The setting "run plugin programs in an OS sandbox", with what this computer can do.
 *
 * @param props - `state`: what the server says; `onChange`: reload after a change.
 */
export function SandboxSetting({ state, onChange }: { state: SandboxState | null; onChange: () => void }) {
  if (!state) return null;
  const st = state.status;
  const note = st?.active
    ? L(`פעיל (${st.tool}).`, `Active (${st.tool}).`)
    : st?.reason === "unsupported-os"
      ? L("אין בידוד כזה ב-Windows עדיין: התוכנות יסומנו ״לא בארגז חול״.", "There is no such isolation on Windows yet: programs are marked 'Not sandboxed'.")
      : st?.reason === "no-tool"
        ? L("לא נמצא כלי בידוד שעובד (bwrap או sandbox-exec): התוכנות יסומנו ״לא בארגז חול״.", "No working isolation tool (bwrap or sandbox-exec) was found: programs are marked 'Not sandboxed'.")
        : L("כבוי: התוכנות רצות עם ההרשאות שלך.", "Off: the programs run with your permissions.");
  return (
    <div className="stack sandbox-setting">
      <label className="row" style={{ minHeight: 44, gap: 10 }}>
        <input
          type="checkbox"
          checked={state.on}
          disabled={isRemote()}
          onChange={(e) => void api("/api/claude-plugins/sandbox", { method: "PUT", body: { on: e.target.checked } }).then(onChange, (err: Error) => toast(err.message))}
        />
        <span dir="auto">{L("להריץ תוכנות של תוספים בארגז חול של המערכת", "Run plugin programs in an OS sandbox")}</span>
      </label>
      <p className="muted small sandbox-why" dir="auto">{note} {L("אין גישה ל-SSH, ל-Claude ולנתוני KesherAI; האינטרנט חסום אלא אם התרתם.", "No access to SSH, Claude or KesherAI's data; the network is blocked unless you allow it.")}</p>
    </div>
  );
}

/** The part of a `.mcpb` extension the sandbox views need (older servers send no `sandbox`). */
interface ExtensionRow {
  id: string;
  displayName: string;
  sandbox?: PluginSandboxInfo;
  signature?: ExtSignature;
}

/** Reads the setting and the plugins' and extensions' sandbox fields (also from the phone). */
function useSandbox() {
  const [state, setState] = useState<SandboxState | null>(null);
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [extensions, setExtensions] = useState<Array<ExtensionRow & { sandbox: PluginSandboxInfo }>>([]);
  const load = useCallback(async () => {
    const [s, p, x] = await Promise.all([
      api<SandboxState>("/api/claude-plugins/sandbox").catch(() => null),
      api<{ plugins: PluginRow[] }>("/api/claude-plugins").catch(() => null),
      api<{ extensions: ExtensionRow[] }>("/api/extensions").catch(() => null),
    ]);
    if (s) setState(s);
    if (p) setPlugins(p.plugins);
    if (x) setExtensions(x.extensions.filter((e): e is ExtensionRow & { sandbox: PluginSandboxInfo } => !!e.sandbox));
  }, []);
  useEffect(() => void load(), [load]);
  return { state, plugins, extensions, load };
}

/** The setting and every plugin's and extension's badge: the panel's body. */
function SandboxBody() {
  const { state, plugins, extensions, load } = useSandbox();
  const withCode = plugins.filter((p) => p.sandbox.state !== "none");
  return (
    <div className="stack sandbox-body">
      <SandboxSetting state={state} onChange={() => void load()} />
      {withCode.length === 0 && extensions.length === 0 && <p className="muted small">{L("אין תוספים או הרחבות שמביאים תוכנות.", "No plugin or extension brings a program.")}</p>}
      {withCode.map((p) => (
        <div key={p.name} className="mcp-row">
          <strong dir="auto">{p.name}</strong>
          <SandboxBadge info={p.sandbox} />
          <NetworkSwitch name={p.name} info={p.sandbox} onChange={() => void load()} />
        </div>
      ))}
      {extensions.map((x) => (
        <div key={x.id} className="mcp-row">
          <strong dir="auto">{x.displayName} <span className="muted small">{L("הרחבה", "extension")}</span></strong>
          <SignatureBadge sig={x.signature} />
          <SandboxBadge info={x.sandbox} kind="extension" />
          <NetworkSwitch name={x.id} info={x.sandbox} url={`/api/extensions/${encodeURIComponent(x.id)}/network`} onChange={() => void load()} />
        </div>
      ))}
    </div>
  );
}

/**
 * The chat's card for the plugin sandbox (the `plugin_sandbox_status` tool): how many plugin programs run isolated and
 * how many are not, live; Open shows each plugin in the side panel.
 *
 * @param props - `item`: the item the tool made.
 */
export function SandboxCard({ item }: SurfaceCardProps) {
  const { plugins, extensions } = useSandbox();
  const withCode = [...plugins.filter((p) => p.sandbox.state !== "none"), ...extensions];
  const open = withCode.filter((p) => p.sandbox.state !== "on").length;
  const sub = withCode.length === 0 ? L("אין תוספים עם תוכנות", "No plugin with programs") : open ? L(`${open} מתוך ${withCode.length} לא בארגז חול`, `${open} of ${withCode.length} not sandboxed`) : L(`כולם בארגז חול (${withCode.length})`, `All sandboxed (${withCode.length})`);
  return (
    <button type="button" className="item-card sandbox-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("ארגז חול לתוספים", "Plugin sandbox")}`}>
      <span className="item-card-icon" aria-hidden="true">🧱</span>
      <span className="item-card-text" dir="auto"><strong>{L("ארגז חול לתוספים", "Plugin sandbox")}</strong><small>{sub}</small></span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * The side panel: the setting and every plugin's badge and network switch, acting directly (no model turn).
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function SandboxPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf sandbox-panel">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🧱 {L("ארגז חול לתוספים", "Plugin sandbox")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><SandboxBody /></div>
    </div>
  );
}
