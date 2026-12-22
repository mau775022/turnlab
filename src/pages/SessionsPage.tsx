import { useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Award,
  CalendarClock,
  FileJson,
  FileSpreadsheet,
  FolderPlus,
  History,
  Pencil,
  Plus,
  Sigma,
  Target,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { EventId, Penalty, Session, Solve } from "../../shared/types";
import type { Settings } from "../hooks/useSettings";
import { analyzeMoves } from "../lib/analysis";
import { EVENTS, getEvent } from "../lib/events";
import { formatDate, formatDateTime, formatMs, formatRelative, formatSolveTime, formatTotalMs, parseTimeInput, uid } from "../lib/format";
import { tokenizeAlg } from "../lib/notation";
import { solvesToCsv, sortByDate, type SessionStats } from "../lib/stats";
import type { ToastFn } from "../lib/ui";
import { api } from "../lib/api";
import { DistributionChart, TimeChart } from "../components/Charts";
import { Modal } from "../components/Modal";
import { SourceBadge, bestSolveId } from "../components/SolveHistory";

export interface LogSolveInput {
  event: EventId;
  timeMs: number;
  penalty: Penalty;
  scramble: string;
  moves: string[];
  notes: string;
}

interface SessionsPageProps {
  event: EventId;
  cfg: ReturnType<typeof getEvent>;
  sessions: Session[];
  solvesBySession: Record<string, number>;
  activeSession: Session | null;
  solves: Solve[];
  stats: SessionStats;
  settings: Settings;
  onSelectEvent: (ev: EventId) => void;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onRenameSession: (id: string, name: string) => void;
  onDeleteSession: (id: string) => void;
  onOpenSolve: (s: Solve) => void;
  onDeleteSolve: (s: Solve) => void;
  onUpdateSolve: (id: string, patch: Partial<Solve>) => void;
  onLogSolve: (input: LogSolveInput) => Promise<boolean>;
  onImport: (data: unknown) => Promise<void>;
  toast: ToastFn;
}

function fmtAvg(v: number | null | undefined): string {
  if (v === undefined) return "—";
  if (v === null) return "DNF";
  return formatMs(v);
}

function downloadFile(name: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function SessionsPage(props: SessionsPageProps) {
  const {
    event,
    cfg,
    sessions,
    solvesBySession,
    activeSession,
    solves,
    stats,
    settings,
    onSelectEvent,
    onSelectSession,
    onCreateSession,
    onRenameSession,
    onDeleteSession,
    onOpenSolve,
    onDeleteSolve,
    onUpdateSolve,
    onLogSolve,
    onImport,
    toast,
  } = props;

  const [logOpen, setLogOpen] = useState(false);
  const [onlyValid, setOnlyValid] = useState(false);
  const [ascending, setAscending] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  const eventSessions = useMemo(
    () => sessions.filter((s) => s.event === event).sort((a, b) => b.createdAt - a.createdAt),
    [sessions, event],
  );
  const bestId = useMemo(() => bestSolveId(solves), [solves]);

  const sortedAsc = useMemo(() => sortByDate(solves), [solves]);
  const tableRows = useMemo(() => {
    let rows = [...solves].sort((a, b) => (ascending ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
    if (onlyValid) rows = rows.filter((s) => s.penalty !== "DNF");
    return rows;
  }, [solves, ascending, onlyValid]);

  const exportCsv = () => {
    if (!solves.length) {
      toast("info", "No hay solves que exportar");
      return;
    }
    const csv = solvesToCsv(sortByDate(solves));
    downloadFile(`turnlab-${event}-${new Date().toISOString().slice(0, 10)}.csv`, "\ufeff" + csv, "text/csv;charset=utf-8");
    toast("success", "CSV exportado", `${solves.length} solves de ${cfg.name}.`);
  };

  const exportJson = async () => {
    try {
      const data = await api.exportDb();
      downloadFile(`turnlab-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), "application/json");
      toast("success", "Backup JSON exportado");
    } catch {
      toast("error", "No se pudo exportar", "El servidor no está disponible. Exportación JSON requiere conexión.");
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || typeof data !== "object" || (!Array.isArray(data.solves) && !Array.isArray(data.sessions))) {
        throw new Error("El archivo no parece un backup de TurnLab.");
      }
      await onImport(data);
      toast("success", "Datos importados", "Los solves y sesiones nuevos se han fusionado con los existentes.");
    } catch (err) {
      toast("error", "No se pudo importar", err instanceof Error ? err.message : "JSON no válido.");
    }
  };

  return (
    <div className="page sessions-page" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      <header className="page-head">
        <div>
          <div className="eyebrow">
            <History size={13} /> Historial y progreso
          </div>
          <h1 className="page-title">Sesiones</h1>
        </div>
        <div className="page-head-actions">
          <button className="btn ghost" onClick={() => importRef.current?.click()}>
            <Upload size={15} /> Importar
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImportFile(f);
              e.target.value = "";
            }}
          />
          <button className="btn ghost" onClick={exportJson} title="Backup completo (sesiones, solves y metadatos)">
            <FileJson size={15} /> JSON
          </button>
          <button className="btn ghost" onClick={exportCsv}>
            <FileSpreadsheet size={15} /> CSV
          </button>
          <button className="btn primary" onClick={() => setLogOpen(true)}>
            <Plus size={16} /> Registrar solve
          </button>
        </div>
      </header>

      <div className="sessions-layout">
        {/* ---------- Sessions sidebar ---------- */}
        <aside className="card sessions-side">
          <div className="side-block">
            <label className="mini-label" htmlFor="sessions-event">
              Evento WCA
            </label>
            <select id="sessions-event" className="input select" value={event} onChange={(e) => onSelectEvent(e.target.value as EventId)}>
              {EVENTS.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name} ({ev.short})
                </option>
              ))}
            </select>
          </div>
          <div className="side-block">
            <div className="side-block-head">
              <span className="mini-label">Sesiones de {cfg.short}</span>
              <button className="icon-btn" onClick={onCreateSession} title="Nueva sesión">
                <FolderPlus size={16} />
              </button>
            </div>
            <div className="session-list">
              {eventSessions.length === 0 && (
                <div className="session-empty">
                  Aún no hay sesiones de {cfg.name}. Crea una o empieza a resolver: la primera se crea automáticamente.
                </div>
              )}
              {eventSessions.map((s) => {
                const active = s.id === activeSession?.id;
                const count = solvesBySession[s.id] || 0;
                return (
                  <div key={s.id} className={`session-item ${active ? "active" : ""}`}>
                    <button className="session-item-main" onClick={() => onSelectSession(s.id)}>
                      <span className="session-item-name">{s.name}</span>
                      <span className="session-item-meta">
                        {count} {count === 1 ? "solve" : "solves"} · {formatRelative(s.createdAt)}
                      </span>
                    </button>
                    <div className="session-item-actions">
                      <button
                        className="icon-btn"
                        title="Renombrar sesión"
                        onClick={() => {
                          const name = window.prompt("Nuevo nombre de la sesión:", s.name);
                          if (name && name.trim()) onRenameSession(s.id, name.trim().slice(0, 60));
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        className="icon-btn danger-hover"
                        title="Eliminar sesión"
                        onClick={() => {
                          if (window.confirm(`¿Eliminar la sesión «${s.name}» y sus ${count} solves? Esta acción no se puede deshacer.`)) {
                            onDeleteSession(s.id);
                          }
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <button className="btn ghost sm full" onClick={onCreateSession}>
              <FolderPlus size={14} /> Nueva sesión
            </button>
          </div>
          <div className="side-block side-summary">
            <span className="mini-label">Resumen</span>
            <div className="mini-stats">
              <div>
                <span>Total</span>
                <b>{stats.count}</b>
              </div>
              <div>
                <span>Válidos</span>
                <b>{stats.validCount}</b>
              </div>
              <div>
                <span>+2</span>
                <b>{stats.plus2Count}</b>
              </div>
              <div>
                <span>DNF</span>
                <b className={stats.dnfCount > 0 ? "danger" : ""}>{stats.dnfCount}</b>
              </div>
              <div>
                <span>Tiempo total</span>
                <b>{formatTotalMs(stats.totalTimeMs)}</b>
              </div>
              <div>
                <span>Desv. típica</span>
                <b>{stats.stdDev !== undefined ? formatMs(stats.stdDev) : "—"}</b>
              </div>
            </div>
          </div>
        </aside>

        {/* ---------- Main ---------- */}
        <div className="sessions-main">
          {activeSession ? (
            <div className="session-banner card">
              <div className="session-banner-main">
                <span className="event-pill" style={{ background: cfg.accent }}>
                  {cfg.short}
                </span>
                <div>
                  <h2>{activeSession.name}</h2>
                  <p>
                    Creada el {formatDate(activeSession.createdAt)} · {stats.count} solves · {stats.dnfCount} DNF
                  </p>
                </div>
              </div>
              <div className="session-banner-best">
                <span className="mini-label">
                  <Award size={12} /> Mejor solve
                </span>
                <b>{stats.best ? formatSolveTime(stats.best) : "—"}</b>
              </div>
            </div>
          ) : (
            <div className="card empty-banner">
              <Target size={22} />
              <div>
                <h3>Sin sesión activa para {cfg.name}</h3>
                <p>Crea una sesión nueva o registra un solve para empezar a acumular estadísticas.</p>
              </div>
              <button className="btn primary" onClick={onCreateSession}>
                <FolderPlus size={15} /> Crear sesión
              </button>
            </div>
          )}

          <div className="stat-cards">
            <StatCard label="Mejor" value={stats.best ? formatSolveTime(stats.best) : "—"} icon={<Award size={14} />} accent />
            <StatCard label="Media" value={stats.mean !== undefined ? formatMs(stats.mean) : "—"} icon={<Sigma size={14} />} />
            <StatCard label="Mo3" value={fmtAvg(stats.mo3)} />
            <StatCard label="Ao5" value={fmtAvg(stats.ao5)} danger={stats.ao5 === null} />
            <StatCard label="Ao12" value={fmtAvg(stats.ao12)} danger={stats.ao12 === null} />
            <StatCard label="Ao50" value={fmtAvg(stats.ao50)} danger={stats.ao50 === null} />
            <StatCard label="Ao100" value={fmtAvg(stats.ao100)} danger={stats.ao100 === null} />
            <StatCard label="Peor" value={stats.worst ? formatSolveTime(stats.worst) : "—"} />
          </div>

          <div className="charts-grid">
            <section className="card chart-card">
              <header className="card-head">
                <div>
                  <h3 className="card-title">Progreso de tiempos</h3>
                  <p className="card-sub">Cada punto es un solve · línea discontinua = media móvil ao5</p>
                </div>
              </header>
              <TimeChart solves={solves} height={250} />
            </section>
            <section className="card chart-card">
              <header className="card-head">
                <div>
                  <h3 className="card-title">Distribución</h3>
                  <p className="card-sub">Histograma de solves válidos</p>
                </div>
              </header>
              <DistributionChart solves={solves} />
            </section>
          </div>

          <section className="card solves-card">
            <header className="card-head">
              <div>
                <h3 className="card-title">Todos los solves</h3>
                <p className="card-sub">
                  {activeSession ? activeSession.name : "Selecciona una sesión"} · {tableRows.length} de {solves.length}
                </p>
              </div>
              <div className="card-head-tools">
                <label className="check-label">
                  <input type="checkbox" checked={onlyValid} onChange={(e) => setOnlyValid(e.target.checked)} /> Solo válidos
                </label>
                <button className="btn ghost sm" onClick={() => setAscending((v) => !v)}>
                  {ascending ? <ArrowUpNarrowWide size={14} /> : <ArrowDownWideNarrow size={14} />}
                  {ascending ? "Más antiguos primero" : "Más recientes primero"}
                </button>
              </div>
            </header>
            {tableRows.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <CalendarClock size={22} />
                </div>
                <h4>{solves.length === 0 ? "Esta sesión aún está vacía" : "Ningún solve cumple el filtro"}</h4>
                <p>{solves.length === 0 ? "Resuelve desde la pestaña Solve o registra un solve manualmente." : "Desmarca «Solo válidos» para ver los DNF."}</p>
              </div>
            ) : (
              <div className="table-scroll">
                <table className="solve-table detailed">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Tiempo</th>
                      <th>Movs</th>
                      <th>TPS</th>
                      <th>Pausas</th>
                      <th>Fuente</th>
                      <th>Scramble</th>
                      <th>Fecha</th>
                      <th aria-label="Acciones" />
                    </tr>
                  </thead>
                  <tbody>
                    {tableRows.map((s) => {
                      const idx = sortedAsc.findIndex((x) => x.id === s.id);
                      const number = idx + 1;
                      return (
                        <tr key={s.id} className="clickable" onClick={() => onOpenSolve(s)} title="Abrir análisis del solve">
                          <td className="mono muted">{number}</td>
                          <td className="mono time-cell">
                            {s.id === bestId && (
                              <span className="best-star" title="Mejor de la sesión">
                                <Award size={12} />
                              </span>
                            )}
                            <span className={s.penalty === "DNF" ? "danger" : ""}>{formatSolveTime(s)}</span>
                          </td>
                          <td className="mono">{s.meta?.htm ?? s.moves.length}</td>
                          <td className="mono">{s.meta?.tps !== undefined ? s.meta.tps.toFixed(2) : "—"}</td>
                          <td className="mono">{s.meta?.pauseCount ?? "—"}</td>
                          <td>
                            <SourceBadge source={s.source} />
                          </td>
                          <td className="scramble-cell mono" title={s.scramble}>
                            {s.scramble || "—"}
                          </td>
                          <td className="muted small" title={formatDateTime(s.createdAt)}>
                            {formatDateTime(s.createdAt)}
                          </td>
                          <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                            <button
                              className={`pen-btn ${s.penalty === "+2" ? "on amber" : ""}`}
                              title="Alternar +2"
                              onClick={() => onUpdateSolve(s.id, { penalty: s.penalty === "+2" ? "OK" : "+2" })}
                            >
                              +2
                            </button>
                            <button
                              className={`pen-btn ${s.penalty === "DNF" ? "on red" : ""}`}
                              title="Alternar DNF"
                              onClick={() => onUpdateSolve(s.id, { penalty: s.penalty === "DNF" ? "OK" : "DNF" })}
                            >
                              DNF
                            </button>
                            <button
                              className="icon-btn danger-hover"
                              title="Eliminar solve"
                              onClick={() => {
                                if (!settings.confirmDelete || window.confirm("¿Eliminar este solve?")) onDeleteSolve(s);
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
        </div>
      </div>

      <LogSolveModal
        open={logOpen}
        defaultEvent={event}
        onClose={() => setLogOpen(false)}
        onSubmit={async (input) => {
          const ok = await onLogSolve(input);
          if (ok) setLogOpen(false);
          return ok;
        }}
      />
    </div>
  );
}

function StatCard({ label, value, icon, accent, danger }: { label: string; value: string; icon?: React.ReactNode; accent?: boolean; danger?: boolean }) {
  return (
    <div className={`card stat-card ${accent ? "accent" : ""}`}>
      <span className="stat-card-label">
        {icon} {label}
      </span>
      <span className={`stat-card-value ${danger ? "danger" : ""}`}>{value}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Manual solve logging                                                */
/* ------------------------------------------------------------------ */

function LogSolveModal({
  open,
  defaultEvent,
  onClose,
  onSubmit,
}: {
  open: boolean;
  defaultEvent: EventId;
  onClose: () => void;
  onSubmit: (input: LogSolveInput) => Promise<boolean>;
}) {
  const [event, setEvent] = useState<EventId>(defaultEvent);
  const [time, setTime] = useState("");
  const [penalty, setPenalty] = useState<Penalty>("OK");
  const [scramble, setScramble] = useState("");
  const [moves, setMoves] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cfg = getEvent(event);

  // Reset the event when the modal opens with a new default.
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setEvent(defaultEvent);
      setError(null);
    }
  }

  const submit = async () => {
    const timeMs = parseTimeInput(time);
    if (timeMs === null || timeMs <= 0) {
      setError("Introduce un tiempo válido, por ejemplo 12.34 o 1:02.50");
      return;
    }
    if (timeMs > 24 * 3600 * 1000) {
      setError("El tiempo es demasiado grande.");
      return;
    }
    setSaving(true);
    const ok = await onSubmit({
      event,
      timeMs,
      penalty,
      scramble: scramble.trim(),
      moves: tokenizeAlg(moves),
      notes: notes.trim(),
    });
    setSaving(false);
    if (ok) {
      setTime("");
      setScramble("");
      setMoves("");
      setNotes("");
      setPenalty("OK");
      setError(null);
    } else {
      setError("No se pudo guardar el solve.");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Registrar solve manual"
      subtitle="Guarda un tiempo resuelto en otro lugar o sin cubo conectado. Se añade a la sesión activa del evento."
      size="md"
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            <X size={15} /> Cancelar
          </button>
          <button className="btn primary" onClick={submit} disabled={saving}>
            <Plus size={15} /> {saving ? "Guardando…" : "Guardar solve"}
          </button>
        </>
      }
    >
      <div className="log-form">
        <div className="form-row">
          <label className="field">
            <span>Evento</span>
            <select className="input select" value={event} onChange={(e) => setEvent(e.target.value as EventId)}>
              {EVENTS.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Tiempo</span>
            <input
              className="input mono"
              placeholder="12.34 o 1:02.50"
              value={time}
              autoFocus
              onChange={(e) => {
                setTime(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
            />
          </label>
          <div className="field">
            <span>Penalización</span>
            <div className="segmented">
              {(["OK", "+2", "DNF"] as Penalty[]).map((p) => (
                <button key={p} className={penalty === p ? "on" : ""} onClick={() => setPenalty(p)}>
                  {p === "OK" ? "Válido" : p}
                </button>
              ))}
            </div>
          </div>
        </div>
        <label className="field">
          <span>Scramble (opcional)</span>
          <textarea
            className="input mono"
            rows={2}
            placeholder={cfg.id === "minx" ? "7 líneas de 10 movimientos…" : "R U R' U' …"}
            value={scramble}
            onChange={(e) => setScramble(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Movimientos (opcional, separados por espacios)</span>
          <textarea
            className="input mono"
            rows={2}
            placeholder="R U' R' U R U2 R' …"
            value={moves}
            onChange={(e) => setMoves(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Notas (opcional)</span>
          <input className="input" placeholder="Ej.: 5/7 en Multi-BLD, fallo en la PLL…" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {error && <div className="form-error">{error}</div>}
        <p className="fine-print">
          Los movimientos manuales no tienen marcas de tiempo reales: las pausas no se calcularán, pero sí los giros, el TPS y las fases.
        </p>
      </div>
    </Modal>
  );
}

/** Builds a Solve from manually logged input. Timing of moves is distributed uniformly. */
export function buildManualSolve(input: LogSolveInput): Solve {
  const scramble = input.scramble || "";
  const tokens = input.moves;
  const step = tokens.length > 0 ? input.timeMs / (tokens.length + 1) : 0;
  const moves = tokens.map((move, i) => ({ move, t: Math.round(step * (i + 1)) }));
  const meta = analyzeMoves(moves, input.event, input.timeMs, scramble);
  return {
    id: uid(),
    sessionId: "",
    event: input.event,
    scramble,
    moves,
    timeMs: input.timeMs,
    source: "manual",
    penalty: input.penalty,
    createdAt: Date.now(),
    notes: input.notes || undefined,
    phases: meta.phases,
    meta,
  };
}
