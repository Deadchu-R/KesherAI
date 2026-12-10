/**
 * Desktop Chromium/Electron editor UI with floating Contextual Task Bar and layer inspector.
 * Renders a professional-grade picture editor layout driven by active selection state.
 */

import { useEffect, useMemo, useState } from "react";
import { getLocale, he$ } from "./i18n";
import type { SurfacePanelProps } from "./surfaces";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A layer in the stack. */
interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  blendMode: string;
  kind: "pixel" | "adjustment" | "text" | "shape";
}

/** Properties of the selected layer or region. */
interface SelectionProps {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
}

/** Actions available in the contextual task bar for the current selection. */
interface ContextAction {
  id: string;
  label: string;
  icon: string;
  primary?: boolean;
}

const SAMPLE_LAYERS: Layer[] = [
  { id: "bg", name: "Background", visible: true, locked: true, opacity: 100, blendMode: "Normal", kind: "pixel" },
  { id: "adj1", name: "Curves Adjustment", visible: true, locked: false, opacity: 100, blendMode: "Normal", kind: "adjustment" },
  { id: "txt1", name: "Title Text", visible: true, locked: false, opacity: 90, blendMode: "Overlay", kind: "text" },
  { id: "shp1", name: "Accent Shape", visible: false, locked: false, opacity: 75, blendMode: "Multiply", kind: "shape" },
];

const CONTEXT_ACTIONS_NONE: ContextAction[] = [
  { id: "select-all", label: "Select All", icon: "⊞" },
  { id: "paste", label: "Paste", icon: "📋" },
];

const CONTEXT_ACTIONS_LAYER: ContextAction[] = [
  { id: "mask", label: "Add Mask", icon: "◐" },
  { id: "blend", label: "Blend Mode", icon: "◑" },
  { id: "fx", label: "Layer Style", icon: "✦" },
  { id: "delete", label: "Delete", icon: "🗑" },
];

const CONTEXT_ACTIONS_REGION: ContextAction[] = [
  { id: "gen-fill", label: "Generative Fill", icon: "✨", primary: true },
  { id: "crop", label: "Crop to Selection", icon: "⬒" },
  { id: "copy", label: "Copy Merged", icon: "📄" },
  { id: "invert", label: "Invert Selection", icon: "⇄" },
];

/** The layer stack inspector panel. */
function LayerInspector({ layers, selectedId, onSelect }: { layers: Layer[]; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <aside className="editor-layer-inspector" aria-label={L("שכבות", "Layers")}>
      <header className="editor-panel-header">
        <span>{L("שכבות", "Layers")}</span>
        <button type="button" className="icon-btn" aria-label={L("הוסף שכבה", "Add layer")}>＋</button>
      </header>
      <ul className="layer-list">
        {layers.map((layer) => (
          <li
            key={layer.id}
            className={`layer-row${selectedId === layer.id ? " selected" : ""}${!layer.visible ? " hidden" : ""}`}
            onClick={() => onSelect(layer.id)}
          >
            <button
              type="button"
              className={`visibility-toggle${layer.visible ? "" : " off"}`}
              aria-label={layer.visible ? L("הסתר", "Hide") : L("הצג", "Show")}
              title={layer.visible ? L("הסתר", "Hide") : L("הצג", "Show")}
            >
              {layer.visible ? "👁" : "–"}
            </button>
            <span className="layer-kind" aria-hidden="true">
              {layer.kind === "pixel" ? "🖼" : layer.kind === "adjustment" ? "◐" : layer.kind === "text" ? "T" : "◆"}
            </span>
            <span className="layer-name">{layer.name}</span>
            <span className="layer-meta muted">{Math.round(layer.opacity)}%</span>
            {layer.locked && <span className="layer-lock" aria-label={L("נעול", "Locked")}>🔒</span>}
          </li>
        ))}
      </ul>
      <div className="layer-blend-row">
        <label className="muted" htmlFor="blend-mode">{L("מצב ערבוב", "Blend")}</label>
        <select id="blend-mode" defaultValue="Normal">
          <option>Normal</option>
          <option>Multiply</option>
          <option>Screen</option>
          <option>Overlay</option>
        </select>
        <label className="muted" htmlFor="layer-opacity">{L("אטימות", "Opacity")}</label>
        <input id="layer-opacity" type="range" min="0" max="100" defaultValue="100" />
      </div>
    </aside>
  );
}

/** The properties panel for the active selection or layer. */
function PropertiesPanel({ selection, layer }: { selection: SelectionProps | null; layer: Layer | null }) {
  if (!selection && !layer) {
    return (
      <aside className="editor-properties" aria-label={L("מאפיינים", "Properties")}>
        <header className="editor-panel-header">
          <span>{L("מאפיינים", "Properties")}</span>
        </header>
        <p className="muted editor-empty">{L("בחר שכבה או אזור כדי לערוך מאפיינים.", "Select a layer or region to edit properties.")}</p>
      </aside>
    );
  }
  return (
    <aside className="editor-properties" aria-label={L("מאפיינים", "Properties")}>
      <header className="editor-panel-header">
        <span>{L("מאפיינים", "Properties")}</span>
      </header>
      {layer && (
        <section className="prop-section">
          <h4>{L("שכבה", "Layer")}</h4>
          <dl className="prop-grid">
            <dt>{L("שם", "Name")}</dt>
            <dd><input type="text" defaultValue={layer.name} /></dd>
            <dt>{L("סוג", "Kind")}</dt>
            <dd>{layer.kind}</dd>
            <dt>{L("ערבוב", "Blend")}</dt>
            <dd>{layer.blendMode}</dd>
            <dt>{L("אטימות", "Opacity")}</dt>
            <dd>{Math.round(layer.opacity)}%</dd>
          </dl>
        </section>
      )}
      {selection && (
        <section className="prop-section">
          <h4>{L("בחירה", "Selection")}</h4>
          <dl className="prop-grid">
            <dt>X</dt>
            <dd><input type="number" value={Math.round(selection.x)} readOnly /></dd>
            <dt>Y</dt>
            <dd><input type="number" value={Math.round(selection.y)} readOnly /></dd>
            <dt>W</dt>
            <dd><input type="number" value={Math.round(selection.w)} readOnly /></dd>
            <dt>H</dt>
            <dd><input type="number" value={Math.round(selection.h)} readOnly /></dd>
            <dt>{L("סיבוב", "Rotation")}</dt>
            <dd>{Math.round(selection.rotation)}°</dd>
          </dl>
        </section>
      )}
    </aside>
  );
}

/** Floating contextual task bar anchored near the selection or centered when none. */
function ContextualTaskBar({ selection, hasLayer }: { selection: SelectionProps | null; hasLayer: boolean }) {
  const actions = useMemo(() => {
    if (selection) return CONTEXT_ACTIONS_REGION;
    if (hasLayer) return CONTEXT_ACTIONS_LAYER;
    return CONTEXT_ACTIONS_NONE;
  }, [selection, hasLayer]);

  const style = selection
    ? { left: `${Math.min(90, Math.max(10, (selection.x + selection.w / 2) / 10))}%`, top: `${Math.min(85, Math.max(12, ((selection.y - 40) / 6)))}%` }
    : undefined;

  return (
    <div className={`context-task-bar${selection ? " anchored" : " centered"}`} style={style} role="toolbar" aria-label={L("סרגל משימות", "Contextual Task Bar")}>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className={`context-action${action.primary ? " primary" : ""}`}
          title={action.label}
          aria-label={action.label}
        >
          <span className="context-icon" aria-hidden="true">{action.icon}</span>
          <span className="context-label">{action.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The main desktop editor surface panel. */
export function DesktopEditorPanel({ item }: SurfacePanelProps) {
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(SAMPLE_LAYERS[2]?.id ?? null);
  const [selection, setSelection] = useState<SelectionProps | null>({ x: 320, y: 180, w: 240, h: 160, rotation: 0, opacity: 100 });
  const selectedLayer = useMemo(() => SAMPLE_LAYERS.find((l) => l.id === selectedLayerId) ?? null, [selectedLayerId]);

  useEffect(() => {
    // Simulate selection clearing when no layer is active.
    if (!selectedLayerId) setSelection(null);
  }, [selectedLayerId]);

  return (
    <div className="desktop-editor" data-surface="desktop-editor">
      <LayerInspector layers={SAMPLE_LAYERS} selectedId={selectedLayerId} onSelect={setSelectedLayerId} />
      <main className="editor-canvas-area" aria-label={L("קנבס", "Canvas")}>
        <div className="editor-canvas-frame">
          <div className="editor-canvas-placeholder">
            <span className="muted">{item?.title || L("תמונה", "Picture")}</span>
            <small className="muted">{L("גרור לבחירת אזור · לחץ על שכבה", "Drag to select a region · click a layer")}</small>
          </div>
          {selection && (
            <div
              className="editor-selection-overlay"
              style={{ left: `${(selection.x / 1024) * 100}%`, top: `${(selection.y / 1024) * 100}%`, width: `${(selection.w / 1024) * 100}%`, height: `${(selection.h / 1024) * 100}%` }}
            />
          )}
        </div>
        <ContextualTaskBar selection={selection} hasLayer={!!selectedLayer} />
      </main>
      <PropertiesPanel selection={selection} layer={selectedLayer} />
    </div>
  );
}