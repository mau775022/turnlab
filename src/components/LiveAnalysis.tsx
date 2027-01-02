import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, Camera, Gauge, Hand, Pause, RotateCcw } from "lucide-react";
import type { MoveToken, Solve, SolveMeta } from "../../shared/types";
import type { CameraPeerState } from "../lib/bridge";
import type { EventConfig } from "../lib/events";
import { formatMs, formatSolveTime } from "../lib/format";
import { MoveStream, MoveTimeline, PhaseBreakdown } from "./Moves";

interface LiveAnalysisProps {
  cfg: EventConfig;
  phase: "idle" | "inspection" | "running";
  finalSolve: Solve | null;
  liveMoves: MoveToken[];
  liveMeta: SolveMeta;
  onPadMove: (move: string) => void;
  onOpenFinal?: () => void;
  cameraConnected?: boolean;
  cameraState?: CameraPeerState;
  cameraScanning?: boolean;
  cameraLastMove?: string;
}

function cameraBannerLabel(state?: CameraPeerState, scanning = false): string {
  if (scanning) return "Cámara móvil escaneando las 6 caras…";
  switch (state) {
    case "tracking":
      return "Cámara móvil analizando en vivo";
    case "no_cube":
      return "Cámara móvil: sin cubo en el encuadre";
    case "low_confidence":
      return "Cámara móvil: baja confianza, estabilizando lectura…";
    case "paused_resync":
      return "Cámara móvil en pausa · pulsa Resync";
    case "calibrating":
      return "Cámara móvil alineando el cubo…";
    case "lost":
      return "Cámara móvil: seguimiento perdido";
    case "idle":
      return "Cámara móvil conectada · actívala en el móvil";
    case "unsupported":
      return "Cámara móvil no disponible";
    default:
      return "Cámara móvil conectada";
  }
}

function cameraBannerTone(state: CameraPeerState | undefined, scanning: boolean): string {
  if (state === "tracking" && !scanning) return "on";
  if (state === "lost" || state === "unsupported" || state === "paused_resync" || state === "low_confidence") return "warn";
  return "";
}

type PadMode = "none" | "prime" | "double";

export function LiveAnalysis({
  cfg,
  phase,
  finalSolve,
  liveMoves,
  liveMeta,
  onPadMove,
  onOpenFinal,
  cameraConnected = false,
  cameraState,
  cameraScanning = false,
  cameraLastMove,
}: LiveAnalysisProps) {
  const [padMode, setPadMode] = useState<PadMode>("none");
  const [padOpen, setPadOpen] = useState(false);

  useEffect(() => {
    setPadMode("none");
  }, [cfg.id]);

  const showingFinal = phase === "idle" && Boolean(finalSolve);
  const moves: MoveToken[] = showingFinal ? finalSolve!.moves : liveMoves;
  const meta: SolveMeta = showingFinal && finalSolve?.meta ? finalSolve.meta : liveMeta;
  const totalMs = showingFinal
    ? finalSolve!.timeMs
    : Math.max(1, moves.length ? moves[moves.length - 1].t : 1);
  const running = phase === "running";

  const makeMove = (base: string) => {
    if (padMode === "none") return base;
    const printable = /^(?:\d+)?[URFDLBurlfb](?:w)?$/.test(base);
    if (!printable) return base;
    if (padMode === "prime") return `${base}'`;
    if (/^(?:\d+)?[URFDLB](?:w)?$/.test(base)) return `${base}2`;
    return base;
  };

  return (
    <aside className="card live-panel">
      <header className="panel-head">
        <div className="panel-title-row">
          <span className={`live-dot ${running ? "on" : ""}`} />
          <h3>{showingFinal ? "Último solve" : running ? "En vivo" : "Análisis en vivo"}</h3>
        </div>
        {showingFinal && finalSolve ? (
          <div className="panel-head-right">
            <span className="final-time">{formatSolveTime(finalSolve)}</span>
            {onOpenFinal && (
              <button className="btn ghost sm" onClick={onOpenFinal}>
                Detalle <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        ) : (
          <span className="panel-sub">{running ? `${meta.htm} movs · ${formatMs(totalMs)}` : cfg.phaseLabel}</span>
        )}
      </header>

      {cameraConnected && (
        <div className={`live-camera-banner ${cameraBannerTone(cameraState, cameraScanning)}`}>
          <span className="live-camera-icon">
            <Camera size={14} />
          </span>
          <div>
            <b>{cameraBannerLabel(cameraState, cameraScanning)}</b>
            <small>{cameraLastMove ? `Último giro detectado: ${cameraLastMove}` : "Los giros aparecerán aquí en cuanto la cámara los detecte."}</small>
          </div>
        </div>
      )}

      <div className="metric-grid">
        <div className="metric">
          <span className="metric-label">
            <Gauge size={12} /> TPS
          </span>
          <span className="metric-value">{meta.htm > 0 ? meta.tps.toFixed(2) : "—"}</span>
        </div>
        <div className="metric">
          <span className="metric-label">
            <Activity size={12} /> Movs
          </span>
          <span className="metric-value">{meta.htm}</span>
        </div>
        <div className="metric">
          <span className="metric-label">
            <Pause size={12} /> Pausas
          </span>
          <span className="metric-value">{meta.pauseCount}</span>
        </div>
        <div className="metric">
          <span className="metric-label">Pausa máx.</span>
          <span className={`metric-value ${meta.longestPause >= 1500 ? "warn" : ""}`}>
            {meta.longestPause > 0 ? formatMs(meta.longestPause) : "—"}
          </span>
        </div>
        <div className="metric">
          <span className="metric-label">
            <RotateCcw size={12} /> Rotaciones
          </span>
          <span className="metric-value">{meta.rotations}</span>
        </div>
        <div className="metric">
          <span className="metric-label">Dobles</span>
          <span className="metric-value">{meta.doubles}</span>
        </div>
      </div>

      <section className="panel-section">
        <div className="section-label">
          <span>Línea de tiempo</span>
          <span className="section-hint">tall = pausa</span>
        </div>
        <MoveTimeline moves={moves} totalMs={totalMs} phases={meta.phases} />
        {meta.pauses && meta.pauses.length > 0 && (
          <div className="pause-list">
            {[...meta.pauses]
              .sort((a, b) => b.duration - a.duration)
              .slice(0, 3)
              .map((p, i) => (
                <span className="pause-pill" key={i}>
                  <b>{formatMs(p.duration)}</b> en {formatMs(p.atMs)} · antes de {p.nextMove}
                </span>
              ))}
          </div>
        )}
      </section>

      {meta.phases && meta.phases.length > 0 && (
        <section className="panel-section">
          <div className="section-label">
            <span>Fases</span>
            <span className="section-hint">{cfg.phaseLabel}</span>
          </div>
          <PhaseBreakdown phases={meta.phases} timeMs={totalMs} />
        </section>
      )}

      <section className="panel-section">
        <div className="section-label">
          <span>Movimientos</span>
          <span className="section-hint">{moves.length ? `${moves.length} en total` : "sin datos"}</span>
        </div>
        <MoveStream
          moves={moves}
          autoScroll={running}
          showTimes={false}
          emptyText={
            running
              ? cameraConnected
                ? "La cámara móvil está analizando el cubo… los giros aparecerán aquí al detectarse."
                : cfg.cubic
                  ? "Gira el cubo… tus movimientos se registrarán en tiempo real."
                  : "Pulsa los movimientos en el pad para registrarlos."
              : cameraConnected
                ? "Pulsa Start y gira el cubo frente a la cámara móvil: cada giro se registrará aquí en directo."
                : "Conecta tu cubo o pulsa Start y empieza a resolver. Cada giro se analiza al instante."
          }
        />
      </section>

      <section className="panel-section pad-section">
        <button className="pad-toggle" onClick={() => setPadOpen((v) => !v)}>
          <span className="section-label" style={{ margin: 0 }}>
            <span>
              <Hand size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
              Pad de movimientos
            </span>
          </span>
          <span className="section-hint">{padOpen ? "Ocultar" : "Mostrar"}</span>
        </button>
        {padOpen && (
          <>
            <div className="pad-mode-row">
              <span className="pad-hint">{running ? "Toca para añadir al solve actual:" : "Pulsa Start para activar el pad."}</span>
              <div className="segmented small">
                <button className={padMode === "none" ? "on" : ""} onClick={() => setPadMode("none")}>
                  Normal
                </button>
                <button className={padMode === "prime" ? "on" : ""} onClick={() => setPadMode("prime")}>
                  '
                </button>
                <button className={padMode === "double" ? "on" : ""} onClick={() => setPadMode("double")}>
                  2
                </button>
              </div>
            </div>
            <div className="move-pad">
              {cfg.padMoves.map((base) => (
                <button
                  key={base}
                  className="pad-key"
                  disabled={!running}
                  onClick={() => onPadMove(makeMove(base))}
                  title={running ? `Añadir ${makeMove(base)}` : "El pad se activa mientras el timer corre"}
                >
                  {makeMove(base)}
                </button>
              ))}
            </div>
          </>
        )}
      </section>
    </aside>
  );
}
