import { ArrowRight, BarChart3, Bluetooth, Camera, Clock3, Film, Keyboard, Star, Trash2, Usb } from "lucide-react";
import type { Solve } from "../../shared/types";
import { formatDateTime, formatMs, formatRelative, formatSolveTime } from "../lib/format";
import { effectiveMs } from "../lib/stats";

const SOURCE_META: Record<Solve["source"], { label: string; icon: React.ReactNode }> = {
  smartcube: { label: "Bluetooth", icon: <Bluetooth size={12} /> },
  serial: { label: "USB", icon: <Usb size={12} /> },
  bridge: { label: "Puente", icon: <Bluetooth size={12} /> },
  manual: { label: "Manual", icon: <Keyboard size={12} /> },
  video: { label: "Video", icon: <Film size={12} /> },
  vision: { label: "Cámara", icon: <Camera size={12} /> },
};

export function SourceBadge({ source }: { source: Solve["source"] }) {
  const meta = SOURCE_META[source] || SOURCE_META.manual;
  return (
    <span className={`source-badge source-${source}`}>
      {meta.icon} {meta.label}
    </span>
  );
}

interface SolveHistoryProps {
  solves: Solve[];
  bestId?: string;
  limit?: number;
  onSelect: (solve: Solve) => void;
  onDelete: (solve: Solve) => void;
  onViewAll?: () => void;
  title?: string;
}

export function SolveHistory({ solves, bestId, limit = 8, onSelect, onDelete, onViewAll, title = "Historial reciente" }: SolveHistoryProps) {
  const shown = solves.slice(0, limit);
  return (
    <section className="card history-card">
      <header className="card-head">
        <div>
          <h3 className="card-title">{title}</h3>
          <p className="card-sub">{solves.length} solves en esta sesión · pulsa una fila para revisar la reconstrucción</p>
        </div>
        {onViewAll && (
          <button className="btn ghost sm" onClick={onViewAll}>
            <BarChart3 size={14} /> Ver estadísticas <ArrowRight size={14} />
          </button>
        )}
      </header>
      {shown.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <Clock3 size={22} />
          </div>
          <h4>Aún no hay solves</h4>
          <p>Conecta tu cubo por Bluetooth o USB, o pulsa Start y resuelve. Cada solve se guarda con su scramble, movimientos y análisis.</p>
        </div>
      ) : (
        <div className="table-scroll">
          <table className="solve-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Tiempo</th>
                <th>Movs</th>
                <th>TPS</th>
                <th>Pausas</th>
                <th>Fuente</th>
                <th>Cuándo</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const index = solves.indexOf(s);
                const number = solves.length - index;
                const meta = s.meta;
                return (
                  <tr key={s.id} onClick={() => onSelect(s)} className="clickable">
                    <td className="mono muted">{number}</td>
                    <td className="mono time-cell">
                      {s.id === bestId && (
                        <span className="best-star" title="Mejor de la sesión">
                          <Star size={11} fill="currentColor" />
                        </span>
                      )}
                      <span className={s.penalty === "DNF" ? "danger" : ""}>{formatSolveTime(s)}</span>
                    </td>
                    <td className="mono">{meta?.htm ?? s.moves.length}</td>
                    <td className="mono">{meta?.tps !== undefined ? meta.tps.toFixed(2) : "—"}</td>
                    <td className="mono">{meta?.pauseCount ?? "—"}</td>
                    <td>
                      <SourceBadge source={s.source} />
                    </td>
                    <td className="muted small" title={formatDateTime(s.createdAt)}>
                      {formatRelative(s.createdAt)}
                    </td>
                    <td className="row-actions">
                      <button
                        className="icon-btn danger-hover"
                        title="Eliminar solve"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDelete(s);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function bestSolveId(solves: Solve[]): string | undefined {
  let best: Solve | undefined;
  for (const s of solves) {
    if (s.penalty === "DNF") continue;
    if (!best || effectiveMs(s) < effectiveMs(best)) best = s;
  }
  return best?.id;
}

export { formatMs };
