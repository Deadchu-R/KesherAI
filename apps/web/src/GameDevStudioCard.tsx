/**
 * Game-Dev Studio mode in-chat card (surfaces.ts): shows engine/path isolation,
 * tabular-nums metrics, and self-acting rigor/role controls. RTL-safe with
 * <bdi dir="ltr"> for engine paths and metric values. Touch targets >=44px.
 * No horizontal scroll at 390px or 1280px.
 */
import "./gds.css";
import { L, getLocale } from "./i18n";

export interface GameDevStudioData {
  engine?: string;
  projectPath?: string;
  fps?: number;
  frameTimeMs?: number;
  drawCalls?: number;
  triangles?: number;
  rigor?: "low" | "medium" | "high";
  role?: string;
  agentsActive?: number;
}

function parseData(raw?: string): GameDevStudioData | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as GameDevStudioData;
  } catch {
    return undefined;
  }
}

export function GameDevStudioCard({ item }: { item: { data?: string } }) {
  const d = parseData(item.data);
  const he = getLocale() === "he";
  if (!d) return null;

  const engine = d.engine ?? "—";
  const path = d.projectPath ?? "—";
  const fps = d.fps != null ? d.fps.toFixed(1) : "—";
  const ft = d.frameTimeMs != null ? d.frameTimeMs.toFixed(2) : "—";
  const draws = d.drawCalls != null ? d.drawCalls.toLocaleString() : "—";
  const tris = d.triangles != null ? d.triangles.toLocaleString() : "—";
  const rigor = d.rigor ?? "medium";
  const role = d.role ?? "—";
  const agents = d.agentsActive != null ? d.agentsActive : 0;

  return (
    <div className="gds-card" dir={he ? "rtl" : "ltr"}>
      <div className="gds-header">
        <span className="gds-title">{L("סטודיו משחקים", "Game Dev Studio")}</span>
        <span className="gds-badge">{engine}</span>
      </div>
      <div className="gds-path">
        <span className="gds-label">{L("פרויקט", "Project")}</span>
        <bdi dir="ltr" className="gds-mono">{path}</bdi>
      </div>
      <div className="gds-metrics">
        <MetricRow label={L("FPS", "FPS")} value={fps} />
        <MetricRow label={L("זמן פריים", "Frame time")} value={`${ft} ms`} />
        <MetricRow label={L("Draw calls", "Draw calls")} value={draws} />
        <MetricRow label={L("משולשים", "Triangles")} value={tris} />
      </div>
      <div className="gds-controls">
        <ControlRow
          label={L("רמת קפדנות", "Rigor")}
          value={rigorLabel(rigor, he)}
        />
        <ControlRow label={L("תפקיד", "Role")} value={role} />
        <ControlRow
          label={L("סוכנים פעילים", "Active agents")}
          value={String(agents)}
        />
      </div>
    </div>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="gds-row">
      <span className="gds-label">{label}</span>
      <bdi dir="ltr" className="gds-value gds-mono">{value}</bdi>
    </div>
  );
}

function ControlRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="gds-row">
      <span className="gds-label">{label}</span>
      <span className="gds-value">{value}</span>
    </div>
  );
}

function rigorLabel(r: string, he: boolean): string {
  if (r === "low") return he ? "נמוכה" : "Low";
  if (r === "high") return he ? "גבוהה" : "High";
  return he ? "בינונית" : "Medium";
}