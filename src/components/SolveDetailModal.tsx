import { useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Copy,
  Film,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Trash2,
} from "lucide-react";
import type { Penalty, Solve, VideoRecord } from "../../shared/types";
import { getEvent } from "../lib/events";
import { formatDateTime, formatMs, formatSolveTime } from "../lib/format";
import { tokenizeScramble } from "../lib/notation";
import { analyzeMoves } from "../lib/analysis";
import { Cube3D, type Cube3DHandle } from "./Cube3D";
import { Modal } from "./Modal";
import { MoveStream, MoveTimeline, PhaseBreakdown } from "./Moves";
import { PuzzleArt } from "./PuzzleArt";
import { SourceBadge } from "./SolveHistory";

interface SolveDetailModalProps {
  solve: Solve;
  sessionName?: string;
  video?: VideoRecord | null;
  onClose: () => void;
  onUpdate: (id: string, patch: Partial<Solve>) => void;
  onDelete: (solve: Solve) => void;
  onOpenVideo?: (solve: Solve) => void;
  toast: (kind: "success" | "error" | "info", title: string, message?: string) => void;
}

const SPEEDS = [0.5, 1, 2, 4];

export function SolveDetailModal({
  solve,
  sessionName,
  video,
  onClose,
  onUpdate,
  onDelete,
  onOpenVideo,
  toast,
}: SolveDetailModalProps) {
  const cfg = getEvent(solve.event);
  const meta = useMemo(
    () => solve.meta ?? analyzeMoves(solve.moves, solve.event, solve.timeMs, solve.scramble),
    [solve],
  );
  const phases = meta.phases?.length ? meta.phases : solve.phases || [];
  const scrambleTokens = useMemo(
    () => (cfg.cubic ? tokenizeScramble(solve.scramble, solve.event).filter((t) => /[URFDLB]/.test(t)) : []),
    [solve.scramble, solve.event, cfg.cubic],
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [notes, setNotes] = useState(solve.notes || "");
  const cubeRef = useRef<Cube3DHandle>(null);
  const appliedRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const moves = solve.moves;
  const hasMoves = moves.length > 0;

  // Initial reconstruction setup.
  useEffect(() => {
    setIndex(0);
    setPlaying(false);
    appliedRef.current = 0;
    if (cfg.cubic && cubeRef.current) {
      cubeRef.current.setSequence(scrambleTokens, []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solve.id, cfg.id]);

  // Apply moves whenever the replay index changes.
  useEffect(() => {
    if (!cfg.cubic || !cubeRef.current) return;
    const target = Math.max(0, Math.min(moves.length, index));
    if (target === appliedRef.current + 1 && target > 0) {
      cubeRef.current.applyMove(moves[target - 1].move, true);
    } else {
      cubeRef.current.setSequence(
        scrambleTokens,
        moves.slice(0, target).map((m) => m.move),
      );
    }
    appliedRef.current = target;
  }, [index, cfg.cubic, moves, scrambleTokens]);

  // Playback scheduler.
  useEffect(() => {
    if (!playing) return;
    if (index >= moves.length) {
      setPlaying(false);
      return;
    }
    const prevT = index > 0 ? moves[index - 1].t : 0;
    const nextT = moves[index].t;
    const delay = Math.max(35, Math.min(1800, index === 0 ? 220 : (nextT - prevT) / speed));
    const timer = setTimeout(() => setIndex((i) => Math.min(moves.length, i + 1)), delay);
    return () => clearTimeout(timer);
  }, [playing, index, moves, speed]);

  const togglePlay = () => {
    if (!hasMoves || !cfg.cubic) return;
    if (!playing && index >= moves.length) setIndex(0);
    setPlaying((p) => !p);
  };

  const applyPenalty = (penalty: Penalty) => onUpdate(solve.id, { penalty });

  const copyReconstruction = async () => {
    const text = `Scramble: ${solve.scramble}\nSolution: ${moves.map((m) => m.move).join(" ")}`;
    try {
      await navigator.clipboard.writeText(text);
      toast("success", "Reconstrucción copiada", "Scramble y solución en el portapapeles.");
    } catch {
      toast("error", "No se pudo copiar", "Tu navegador bloqueó el portapapeles.");
    }
  };

  const currentTime = index === 0 ? 0 : moves[Math.min(index, moves.length) - 1]?.t ?? 0;
  const faceEntries = Object.entries(meta.faceCounts || {}).sort((a, b) => b[1] - a[1]);
  const maxFace = Math.max(1, ...faceEntries.map(([, v]) => v));
  const pauses = [...(meta.pauses || [])].sort((a, b) => b.duration - a.duration).slice(0, 5);
  const effective = solve.penalty === "DNF" ? null : solve.timeMs + (solve.penalty === "+2" ? 2000 : 0);
  const seconds = effective ? effective / 1000 : solve.timeMs / 1000;
  const tpsWithPenalty = seconds > 0 ? meta.htm / seconds : 0;
  const scrambleText = solve.scramble;

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      accent={cfg.accent}
      title={
        <span className="detail-title">
          <span className="event-pill" style={{ background: cfg.accent }}>
            {cfg.short}
          </span>
          <span>Solve · {formatSolveTime(solve)}</span>
        </span>
      }
      subtitle={
        <span className="detail-sub">
          <Calendar size={12} /> {formatDateTime(solve.createdAt)}
          <span className="dot-sep">·</span>
          <SourceBadge source={solve.source} />
          {sessionName && (
            <>
              <span className="dot-sep">·</span>
              {sessionName}
            </>
          )}
        </span>
      }
    >
      <div className="detail-topbar">
        <div className="penalty-group">
          <span className="mini-label">Penalización</span>
          <div className="segmented">
            {(["OK", "+2", "DNF"] as Penalty[]).map((p) => (
              <button key={p} className={solve.penalty === p ? "on" : ""} onClick={() => applyPenalty(p)}>
                {p === "OK" ? "Válido" : p}
              </button>
            ))}
          </div>
          {solve.penalty === "+2" && <span className="penalty-note">Bruto {formatMs(solve.timeMs)} → {formatSolveTime(solve)}</span>}
        </div>
        <div className="detail-actions">
          {video && (
            <button className="btn ghost sm" onClick={() => onOpenVideo?.(solve)}>
              <Film size={14} /> Abrir en Video Lab
            </button>
          )}
          <button className="btn ghost sm" onClick={copyReconstruction}>
            <Copy size={14} /> Copiar reconstrucción
          </button>
          <button
            className="btn danger-ghost sm"
            onClick={() => {
              if (window.confirm("¿Eliminar este solve definitivamente?")) onDelete(solve);
            }}
          >
            <Trash2 size={14} /> Eliminar
          </button>
        </div>
      </div>

      <div className="detail-grid">
        <div className="detail-left">
          <div className="replay-box">
            {cfg.cubic && hasMoves ? (
              <>
                <div className="replay-viewport">
                  <Cube3D ref={cubeRef} n={cfg.n!} autoRotate={false} />
                  <div className="replay-overlay-top">
                    <span className="vp-badge">{cfg.short}</span>
                    <span className="replay-time">
                      {formatMs(currentTime)} <small>/ {formatMs(solve.timeMs)}</small>
                    </span>
                  </div>
                  {index > 0 && (
                    <div className="replay-current-move">
                      <span className="mini-label">Movimiento {index}</span>
                      <span>{moves[index - 1]?.move}</span>
                    </div>
                  )}
                </div>
                <div className="replay-controls">
                  <button className="icon-btn" onClick={() => { setPlaying(false); setIndex(0); }} title="Al inicio">
                    <SkipBack size={16} />
                  </button>
                  <button className="icon-btn" onClick={() => { setPlaying(false); setIndex((i) => Math.max(0, i - 1)); }} title="Movimiento anterior">
                    <SkipBack size={16} style={{ transform: "scale(0.8)" }} />
                  </button>
                  <button className="replay-play" onClick={togglePlay} title={playing ? "Pausar" : "Reproducir"}>
                    {playing ? <Pause size={18} /> : <Play size={18} />}
                  </button>
                  <button className="icon-btn" onClick={() => { setPlaying(false); setIndex((i) => Math.min(moves.length, i + 1)); }} title="Siguiente movimiento">
                    <SkipForward size={16} style={{ transform: "scale(0.8)" }} />
                  </button>
                  <button className="icon-btn" onClick={() => { setPlaying(false); setIndex(moves.length); }} title="Al final">
                    <SkipForward size={16} />
                  </button>
                  <input
                    className="replay-slider"
                    type="range"
                    min={0}
                    max={moves.length}
                    value={index}
                    onChange={(e) => {
                      setPlaying(false);
                      setIndex(Number(e.target.value));
                    }}
                    aria-label="Posición de la reconstrucción"
                  />
                  <button
                    className="speed-btn"
                    onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])}
                    title="Velocidad de reproducción"
                  >
                    {speed}x
                  </button>
                </div>
              </>
            ) : (
              <div className="replay-placeholder">
                {cfg.cubic ? (
                  <>
                    <div className="empty-icon">
                      <Play size={22} />
                    </div>
                    <h4>Sin movimientos registrados</h4>
                    <p>Este solve se guardó solo con el tiempo. Puedes añadir movimientos desde Video Lab o usando el pad durante el solve.</p>
                  </>
                ) : (
                  <>
                    <div style={{ width: 220, height: 220 }}>
                      <PuzzleArt kind={cfg.puzzle} accent={cfg.accent} />
                    </div>
                    <h4>Replay 3D no disponible para {cfg.short}</h4>
                    <p>El registro de movimientos, pausas y estadísticas sigue disponible en el panel derecho.</p>
                  </>
                )}
              </div>
            )}
          </div>

          <section className="detail-section">
            <div className="section-label">
              <span>Reconstrucción</span>
              <span className="section-hint">toca un movimiento para saltar</span>
            </div>
            <div className="recon-block">
              <div className="recon-row">
                <span className="recon-label">Scramble</span>
                <code>{scrambleText || "—"}</code>
              </div>
              <div className="recon-row">
                <span className="recon-label">Solución</span>
                <MoveStream
                  moves={moves}
                  activeIndex={index - 1}
                  showTimes
                  autoScroll={false}
                  onMoveClick={(i) => {
                    setPlaying(false);
                    setIndex(i + 1);
                  }}
                  emptyText="Sin movimientos."
                />
              </div>
            </div>
          </section>

          {video && (
            <section className="detail-section">
              <div className="section-label">
                <span>Video del solve</span>
                <span className="section-hint">{video.name}</span>
              </div>
              <video
                ref={videoRef}
                className="detail-video"
                src={video.url}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={() => {
                  if (videoRef.current && solve.videoStart !== undefined) {
                    videoRef.current.currentTime = Math.max(0, solve.videoStart);
                  }
                }}
              />
            </section>
          )}
        </div>

        <div className="detail-right">
          <div className="detail-metrics">
            <div className="dm">
              <span>TPS</span>
              <b>{tpsWithPenalty.toFixed(2)}</b>
            </div>
            <div className="dm">
              <span>HTM</span>
              <b>{meta.htm}</b>
            </div>
            <div className="dm">
              <span>ETM</span>
              <b>{meta.etm}</b>
            </div>
            <div className="dm">
              <span>Pausas</span>
              <b>{meta.pauseCount}</b>
            </div>
            <div className="dm">
              <span>Pausa máx.</span>
              <b>{meta.longestPause ? formatMs(meta.longestPause) : "—"}</b>
            </div>
            <div className="dm">
              <span>Pausa total</span>
              <b>{meta.pauseTotal ? formatMs(meta.pauseTotal) : "—"}</b>
            </div>
            <div className="dm">
              <span>Rotaciones</span>
              <b>{meta.rotations}</b>
            </div>
            <div className="dm">
              <span>Dobles</span>
              <b>{meta.doubles}</b>
            </div>
          </div>

          {moves.length > 0 && (
            <section className="detail-section">
              <div className="section-label">
                <span>Timeline</span>
                <span className="section-hint">{phases.length ? cfg.phaseLabel : "ticks = movimientos"}</span>
              </div>
              <MoveTimeline moves={moves} totalMs={solve.timeMs} phases={phases} />
            </section>
          )}

          {phases.length > 0 && (
            <section className="detail-section">
              <div className="section-label">
                <span>Fases</span>
                <span className="section-hint">{cfg.phaseLabel}</span>
              </div>
              <PhaseBreakdown phases={phases} timeMs={solve.timeMs} />
              {(solve.event === "333" || solve.event === "333oh") && (
                <p className="fine-print">Detección automática sobre tu estado real. Si usas Roux, ZZ u otro método, tómalo como referencia.</p>
              )}
            </section>
          )}

          {faceEntries.length > 0 && (
            <section className="detail-section">
              <div className="section-label">
                <span>Distribución de giros</span>
                <span className="section-hint">por cara / tipo</span>
              </div>
              <div className="face-bars">
                {faceEntries.map(([face, count]) => (
                  <div className="face-bar-row" key={face}>
                    <span className={`face-tag face-${face}`}>{face}</span>
                    <div className="face-bar-track">
                      <div className="face-bar-fill" style={{ width: `${(count / maxFace) * 100}%` }} />
                    </div>
                    <span className="mono small">{count}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {pauses.length > 0 && (
            <section className="detail-section">
              <div className="section-label">
                <span>Mayores pausas</span>
                <span className="section-hint">≥ 0.45 s</span>
              </div>
              <div className="pause-table">
                {pauses.map((p, i) => (
                  <div className="pause-row" key={i}>
                    <span className="pause-dur">{formatMs(p.duration)}</span>
                    <span className="pause-info">
                      en {formatMs(p.atMs)} · tras {p.beforeMove} → {p.nextMove}
                    </span>
                    {cfg.cubic && (
                      <button
                        className="mini-link"
                        onClick={() => {
                          setPlaying(false);
                          setIndex(p.afterMove);
                        }}
                      >
                        ir
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="detail-section">
            <div className="section-label">
              <span>Notas</span>
              <span className="section-hint">se guardan al salir del campo</span>
            </div>
            <textarea
              className="input notes-input"
              rows={3}
              placeholder="Ej.: fallé el reconocimiento de la G-perm, probar lookahead en el segundo par…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => {
                if (notes !== (solve.notes || "")) onUpdate(solve.id, { notes });
              }}
            />
          </section>
        </div>
      </div>

      {solve.inspectionMs !== undefined && solve.inspectionMs > 0 && (
        <div className="detail-footnote">
          Inspección usada: {formatMs(solve.inspectionMs)} · Tiempo bruto: {formatMs(solve.timeMs)} · Penalización: {solve.penalty}
        </div>
      )}
    </Modal>
  );
}
