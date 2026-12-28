import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Bluetooth,
  Camera,
  ChevronDown,
  Copy,
  Flag,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Shuffle,
  Square,
  Timer as TimerIcon,
  Usb,
  Zap,
} from "lucide-react";
import type { EventId, MoveToken, Penalty, Session, Solve, SolveMeta } from "../../shared/types";
import type { CameraPeerState, CameraPeerStatus } from "../lib/bridge";
import type { MirrorState } from "../hooks/useRoom";
import type { Settings } from "../hooks/useSettings";
import { INSPECTION_MS, type TimerPhase } from "../hooks/useSolver";
import { analyzeMoves } from "../lib/analysis";
import { applyAlgToSolved } from "../lib/cubeState";
import type { EventConfig } from "../lib/events";
import { getEvent } from "../lib/events";
import { formatMs, formatSolveTime } from "../lib/format";
import { tokenizeAlg, tokenizeScramble } from "../lib/notation";
import type { SessionStats } from "../lib/stats";
import type { ToastFn } from "../lib/ui";
import { Cube3D, type Cube3DHandle } from "../components/Cube3D";
import { CubeStage } from "../components/CubeStage";
import { LiveAnalysis } from "../components/LiveAnalysis";
import { PuzzleArt } from "../components/PuzzleArt";
import { SolveHistory, bestSolveId } from "../components/SolveHistory";
import { StatsStrip } from "../components/StatsStrip";

export interface SolvePageProps {
  cfg: EventConfig;
  scramble: string;
  scrambleLoading: boolean;
  onNewScramble: () => void;
  phase: TimerPhase;
  elapsedMs: number;
  inspectionPenalty: Penalty;
  liveMoves: MoveToken[];
  liveMeta: SolveMeta;
  lastSolve: Solve | null;
  solves: Solve[];
  stats: SessionStats;
  improvement?: number;
  session: Session | null;
  settings: Settings;
  onToggleSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  onStart: () => void;
  onStop: () => void;
  onReset: () => void;
  onPadMove: (move: string) => void;
  onOpenSolve: (solve: Solve) => void;
  onDeleteSolve: (solve: Solve) => void;
  onViewSessions: () => void;
  onOpenEventPicker: () => void;
  connected: boolean;
  cameraConnected?: boolean;
  camera?: LiveCameraInfo;
  connectionLabel?: string;
  connectionKind?: "ble" | "usb" | "bridge" | null;
  deviceName?: string;
  onOpenConnect: () => void;
  cubeRef: RefObject<Cube3DHandle | null>;
  resetNonce: number;
  onPenaltyLast: (penalty: Penalty) => void;
  mirror: MirrorState;
  mirrorRoomCode?: string;
  onSaveMirror: () => void;
  onDismissMirror: () => void;
  toast: ToastFn;
}

export function SolvePage(props: SolvePageProps) {
  const {
    cfg,
    scramble,
    scrambleLoading,
    onNewScramble,
    phase,
    elapsedMs,
    inspectionPenalty,
    liveMoves,
    liveMeta,
    lastSolve,
    solves,
    stats,
    improvement,
    session,
    settings,
    onToggleSetting,
    onStart,
    onStop,
    onReset,
    onPadMove,
    onOpenSolve,
    onDeleteSolve,
    onViewSessions,
    onOpenEventPicker,
    connected,
    cameraConnected = false,
    camera,
    connectionLabel,
    connectionKind,
    deviceName,
    onOpenConnect,
    cubeRef,
    resetNonce,
    onPenaltyLast,
    mirror,
    mirrorRoomCode,
    onSaveMirror,
    onDismissMirror,
    toast,
  } = props;

  const running = phase === "running";
  const inspecting = phase === "inspection";
  const bestId = useMemo(() => bestSolveId(solves), [solves]);

  const copyScramble = useCallback(async () => {
    if (!scramble) return;
    try {
      await navigator.clipboard.writeText(scramble);
      toast("success", "Scramble copiado");
    } catch {
      toast("error", "No se pudo copiar", "El navegador bloqueó el portapapeles.");
    }
  }, [scramble, toast]);

  // Apply the scramble to the 3D cube whenever it changes (or a new run begins).
  useEffect(() => {
    if (!cfg.cubic) return;
    const tokens = tokenizeScramble(scramble, cfg.id);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      cubeRef.current?.setSequence(tokens, []);
      raf2 = requestAnimationFrame(() => cubeRef.current?.setAutoRotate(settings.autoRotate));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.id, cfg.n, cfg.cubic, scramble, resetNonce]);

  const netState = useMemo(() => {
    if (!cfg.cubic || !cfg.n) return null;
    const state = applyAlgToSolved(cfg.n, tokenizeAlg(scramble));
    for (const m of liveMoves) state.apply(m.move);
    return state;
  }, [cfg.cubic, cfg.n, scramble, liveMoves]);

  // ---- Timer display ------------------------------------------------------
  let bigTime = "0.00";
  let timerClass = "";
  let timerLabel = "Listo para resolver";
  let timerSub = "";
  if (running) {
    bigTime = formatMs(elapsedMs);
    timerClass = "running";
    timerLabel = "Resolviendo";
    timerSub =
      cfg.cubic && cfg.n
        ? "Auto-stop al completar el cubo"
        : "Pulsa Espacio o el botón para detener";
  } else if (inspecting) {
    const remaining = INSPECTION_MS - elapsedMs;
    timerClass = `inspection ${inspectionPenalty === "OK" ? "" : "penalized"}`;
    if (remaining >= 0) {
      bigTime = formatMs(remaining);
      timerLabel = "Inspección";
      timerSub = "15 segundos reglamentarios";
    } else {
      bigTime = inspectionPenalty === "DNF" ? "DNF" : `+${formatMs(-remaining)}`;
      timerLabel = inspectionPenalty === "DNF" ? "Tiempo agotado" : "Inspección excedida";
      timerSub = inspectionPenalty === "DNF" ? "Pulsa Espacio para iniciar con DNF" : "Se aplicará +2 al iniciar";
    }
  } else if (lastSolve) {
    bigTime = formatSolveTime(lastSolve);
    timerClass = "idle-last";
    timerLabel = "Último solve";
    timerSub =
      lastSolve.penalty === "+2" ? "Con penalización +2" : lastSolve.penalty === "DNF" ? "DNF" : `${lastSolve.moves.length} movimientos registrados`;
  } else {
    timerLabel = "Listo para empezar";
    timerSub = settings.inspection ? "Espacio inicia la inspección de 15 s" : "Pulsa Espacio o toca el reloj";
  }

  const mirrorActive = mirror.active && (mirror.finalMs !== null || mirror.moves.length > 0 || mirror.startedAt !== null);
  if (mirrorActive) {
    return (
      <MirrorView
        mirror={mirror}
        roomCode={mirrorRoomCode}
        onSave={onSaveMirror}
        onDismiss={onDismissMirror}
      />
    );
  }

  const connIcon =
    connectionKind === "usb" ? <Usb size={13} /> : connectionKind === "bridge" ? <Radio size={13} /> : <Bluetooth size={13} />;

  return (
    <div className="page solve-page" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      <header className="page-head solve-head">
        <div className="solve-head-left">
          <div className="eyebrow">
            <Zap size={13} /> Entrenamiento en vivo
          </div>
          <div className="solve-title-row">
            <h1 className="page-title">Solve</h1>
            <button className="event-switch" onClick={onOpenEventPicker} title="Cambiar de evento WCA">
              <span className="event-pill" style={{ background: cfg.accent }}>
                {cfg.short}
              </span>
              <span className="event-switch-name">{cfg.name}</span>
              <ChevronDown size={15} />
            </button>
          </div>
        </div>
        <div className="solve-head-right">
          {session ? (
            <button className="session-chip" onClick={onViewSessions} title="Ver y gestionar sesiones">
              <span className="session-dot" />
              <span className="session-chip-name">{session.name}</span>
              <span className="session-chip-count">{stats.count} solves</span>
            </button>
          ) : (
            <button className="session-chip" onClick={onViewSessions}>
              <span className="session-dot off" />
              <span className="session-chip-name">Sin sesión todavía</span>
              <span className="session-chip-count">se crea al guardar</span>
            </button>
          )}
        </div>
      </header>

      <div className="solve-grid">
        <div className="solve-main">
          {/* ---------------- Timer ---------------- */}
          <section className={`card timer-card ${running ? "is-running" : ""} ${inspecting ? "is-inspecting" : ""}`}>
            <div className="timer-top">
              <div className="timer-status">
                <span className={`status-dot ${running ? "on" : inspecting ? "warn" : ""}`} />
                {running ? "Timer en marcha" : inspecting ? "Inspección" : "Timer listo"}
                <span className="timer-sep">·</span>
                <span className="timer-event-label">
                  {cfg.short} {cfg.phase !== "none" ? `· ${cfg.phaseLabel}` : ""}
                </span>
              </div>
              <div className="timer-tools">
                <button
                  className={`chip-toggle ${settings.inspection ? "on" : ""}`}
                  onClick={() => {
                    if (phase !== "idle") return;
                    onToggleSetting("inspection", !settings.inspection);
                  }}
                  title="Inspección WCA de 15 segundos"
                >
                  <TimerIcon size={13} /> Inspección 15s
                </button>
                <button
                  className={`chip-toggle ${settings.sound ? "on" : ""}`}
                  onClick={() => onToggleSetting("sound", !settings.sound)}
                  title="Sonidos del timer"
                >
                  <span className={`sound-bars ${settings.sound ? "on" : ""}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                  Sonido
                </button>
              </div>
            </div>

            <button
              type="button"
              className={`timer-display ${timerClass}`}
              onClick={() => {
                if (running) onStop();
                else onStart();
              }}
              aria-label={running ? "Detener timer" : inspecting ? "Iniciar solve" : "Iniciar timer"}
            >
              <span className="timer-time">{bigTime}</span>
              {inspecting && inspectionPenalty !== "OK" && (
                <span className={`penalty-float pen-${inspectionPenalty === "DNF" ? "dnf" : "plus2"}`}>{inspectionPenalty}</span>
              )}
              <span className="timer-label">{timerLabel}</span>
            </button>
            <div className="timer-sub">{timerSub}</div>

            <div className="timer-controls">
              <button
                className={`btn timer-primary ${running ? "stop" : inspecting ? "go" : "start"}`}
                onClick={() => {
                  if (running) onStop();
                  else onStart();
                }}
              >
                {running ? <Square size={16} fill="currentColor" /> : inspecting ? <Play size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                {running ? "Detener" : inspecting ? "Empezar solve" : settings.inspection ? "Iniciar inspección" : "Start"}
              </button>
              <button className="btn ghost" onClick={onReset} disabled={phase === "idle" && liveMoves.length === 0 && !lastSolve} title="Descartar el intento actual">
                <RotateCcw size={15} /> Reiniciar
              </button>
              <div className="timer-penalties">
                <button
                  className={`btn ghost sm ${lastSolve?.penalty === "+2" ? "active-amber" : ""}`}
                  disabled={!solves.length}
                  onClick={() => onPenaltyLast(lastSolve?.penalty === "+2" ? "OK" : "+2")}
                  title="Aplicar +2 al último solve (tecla 2)"
                >
                  <Plus size={13} />2
                </button>
                <button
                  className={`btn ghost sm ${lastSolve?.penalty === "DNF" ? "active-red" : ""}`}
                  disabled={!solves.length}
                  onClick={() => onPenaltyLast(lastSolve?.penalty === "DNF" ? "OK" : "DNF")}
                  title="Marcar DNF el último solve (tecla D)"
                >
                  DNF
                </button>
              </div>
              <div className="timer-keys">
                <kbd>Espacio</kbd> iniciar / detener
                <span className="key-sep">·</span>
                <kbd>N</kbd> scramble
              </div>
            </div>
          </section>

          {/* ---------------- Scramble ---------------- */}
          <section className="card scramble-card">
            <header className="scramble-head">
              <div className="scramble-title">
                <span className="scramble-icon">
                  <Shuffle size={15} />
                </span>
                <div>
                  <div className="scramble-name">Scramble · {cfg.name}</div>
                  <div className="scramble-hint">{cfg.scrambleHint}</div>
                </div>
              </div>
              <div className="scramble-actions">
                <button className="icon-btn" onClick={copyScramble} title="Copiar scramble" disabled={!scramble}>
                  <Copy size={15} />
                </button>
                <button className="btn ghost sm" onClick={onNewScramble} disabled={running || inspecting || scrambleLoading}>
                  <RefreshCw size={14} className={scrambleLoading ? "spin" : ""} /> Nuevo scramble
                </button>
              </div>
            </header>
            <div className={`scramble-text ${scrambleLoading && !scramble ? "loading" : ""}`}>
              {scramble ? (
                <ScrambleTokens scramble={scramble} eventId={cfg.id} />
              ) : (
                <span className="scramble-placeholder">{scrambleLoading ? "Generando scramble oficial…" : "Sin scramble"}</span>
              )}
            </div>
          </section>

          {/* ---------------- Cube / puzzle ---------------- */}
          <section className="card cube-card">
            <CubeStage
              cfg={cfg}
              cubeRef={cubeRef}
              state={netState}
              stateVersion={liveMoves.length}
              phase={phase}
              autoRotate={settings.autoRotate}
              connected={connected}
              cameraConnected={cameraConnected}
              deviceName={deviceName || connectionLabel}
              hasScramble={Boolean(scramble)}
            />
          </section>

          {/* ---------------- Stats ---------------- */}
          <StatsStrip stats={stats} improvement={improvement} />
        </div>

        {/* ---------------- Side: live analysis ---------------- */}
        <div className="solve-side">
          <div className="side-conn card">
            {connected ? (
              <>
                <span className="side-conn-icon on">{connIcon}</span>
                <div className="side-conn-text">
                  <b>{deviceName || connectionLabel || "Cubo conectado"}</b>
                  <span>Los giros se registran al pulsar Start</span>
                </div>
                <button className="btn ghost sm" onClick={onOpenConnect}>
                  Gestionar
                </button>
              </>
            ) : cameraConnected ? (
              <>
                <span className="side-conn-icon on">
                  <Camera size={15} />
                </span>
                <div className="side-conn-text">
                  <b>Cámara móvil · {camera?.name || "conectada"}</b>
                  <span>{cameraStatusText(camera?.status?.state, Boolean(camera?.status?.active)).short}</span>
                </div>
                <button className="btn ghost sm" onClick={onOpenConnect}>
                  Gestionar
                </button>
              </>
            ) : (
              <>
                <span className="side-conn-icon">{connIcon}</span>
                <div className="side-conn-text">
                  <b>Modo teclado / pad</b>
                  <span>Conecta un cubo o una cámara móvil</span>
                </div>
                <button className="btn ghost sm" onClick={onOpenConnect}>
                  Conectar
                </button>
              </>
            )}
          </div>
          {cameraConnected && <CameraSensorCard camera={camera} onOpenConnect={onOpenConnect} />}
          <LiveAnalysis
            cfg={cfg}
            phase={phase}
            finalSolve={phase === "idle" ? lastSolve : null}
            liveMoves={liveMoves}
            liveMeta={liveMeta}
            onPadMove={onPadMove}
            onOpenFinal={lastSolve ? () => onOpenSolve(lastSolve) : undefined}
            cameraConnected={cameraConnected}
            cameraState={camera?.status?.state}
            cameraLastMove={camera?.status?.lastMove}
          />
        </div>
      </div>

      <SolveHistory
        solves={solves}
        bestId={bestId}
        limit={8}
        onSelect={onOpenSolve}
        onDelete={onDeleteSolve}
        onViewAll={onViewSessions}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Live phone camera sensor                                            */
/* ------------------------------------------------------------------ */

export interface LiveCameraInfo {
  connected: boolean;
  status: CameraPeerStatus | null;
  frame: string | null;
  name?: string;
}

function cameraStatusText(state?: CameraPeerState, active = false): { short: string; long: string; tone: "on" | "warn" | "off" } {
  switch (state) {
    case "tracking":
      return { short: "Analizando giros en vivo", long: "Detectando cada giro del cubo y enviándolo al timer.", tone: "on" };
    case "calibrating":
      return { short: "Calibrando colores…", long: "Alinea el cubo dentro del recuadro del móvil y no lo muevas.", tone: "warn" };
    case "lost":
      return {
        short: "Seguimiento perdido",
        long: "Reorienta el cubo en el móvil (caras U, F y R visibles) o pulsa «Reiniciar seguimiento» allí.",
        tone: "warn",
      };
    case "unsupported":
      return { short: "Cámara no disponible", long: "Revisa el permiso de cámara y que la página se abra por HTTPS.", tone: "off" };
    case "idle":
      return active
        ? { short: "Cámara activa · esperando Start", long: "Pulsa Start aquí: el scramble se enviará al móvil y empezará a analizar el cubo.", tone: "on" }
        : { short: "Cámara lista", long: "Activa la cámara en el móvil; se sincronizará al pulsar Start aquí.", tone: "on" };
    default:
      return { short: "Cámara conectada", long: "Esperando a que el móvil active la cámara.", tone: "off" };
  }
}

function CameraSensorCard({ camera, onOpenConnect }: { camera?: LiveCameraInfo; onOpenConnect: () => void }) {
  const st = camera?.status;
  const active = Boolean(st?.active);
  const info = cameraStatusText(st?.state, active);
  const name = st?.name || camera?.name;
  return (
    <section className={`card camera-sensor-card tone-${info.tone}`}>
      <div className="camera-sensor-preview">
        {camera?.frame ? (
          <img src={camera.frame} alt="Vista en directo de la cámara móvil" />
        ) : (
          <span className="camera-sensor-empty">
            <ScanLine size={22} />
            <small>{active ? "Esperando imagen…" : "Cámara apagada"}</small>
          </span>
        )}
        <span className={`camera-sensor-live ${active ? "on" : ""}`}>
          <i /> {st?.state === "tracking" ? "EN VIVO" : active ? "CÁMARA" : "EN ESPERA"}
        </span>
      </div>
      <div className="camera-sensor-meta">
        <div className="camera-sensor-title">
          <span className="camera-sensor-icon">
            <Camera size={14} />
          </span>
          <b>Cámara móvil{name ? ` · ${name}` : ""}</b>
        </div>
        <p className={`camera-sensor-state tone-${info.tone}`}>{info.short}</p>
        <p className="camera-sensor-desc">{st?.message && st.state === "unsupported" ? st.message : info.long}</p>
        <div className="camera-sensor-tags">
          <span className="tag">
            <ScanLine size={12} /> {st?.moves ?? 0} giros
          </span>
          {st?.lastMove && (
            <span className="tag mono">
              último: <b>{st.lastMove}</b>
            </span>
          )}
          {!active && <span className="tag">cámara inactiva</span>}
        </div>
      </div>
      <button className="btn ghost sm" onClick={onOpenConnect}>
        Gestionar
      </button>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Scramble tokens                                                     */
/* ------------------------------------------------------------------ */

function ScrambleTokens({ scramble, eventId }: { scramble: string; eventId: string }) {
  const lines = useMemo(() => {
    if (eventId === "minx") {
      return scramble
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => l.split(/\s+/));
    }
    const tokens = tokenizeScramble(scramble, eventId);
    const perLine = eventId === "sq1" ? 8 : 14;
    const out: string[][] = [];
    for (let i = 0; i < tokens.length; i += perLine) out.push(tokens.slice(i, i + perLine));
    return out.length ? out : [[scramble]];
  }, [scramble, eventId]);

  return (
    <div className="sc-lines">
      {lines.map((tokens, i) => (
        <p className="sc-line" key={i}>
          {tokens.map((t, j) => (
            <span className="sc-token" key={j}>
              {t}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Mirror view: the local device is watching a remote room             */
/* ------------------------------------------------------------------ */

function useMirrorClock(mirror: MirrorState): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (mirror.finalMs !== null || mirror.startedAt === null) return;
    let raf = 0;
    const tick = () => {
      setNow(Date.now());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mirror.finalMs, mirror.startedAt]);
  if (mirror.finalMs !== null) return mirror.finalMs;
  if (mirror.startedAt === null) return 0;
  return Math.max(0, now - mirror.startedAt);
}

function MirrorView({
  mirror,
  roomCode,
  onSave,
  onDismiss,
}: {
  mirror: MirrorState;
  roomCode?: string;
  onSave: () => void;
  onDismiss: () => void;
}) {
  const cfg = getEvent(mirror.event);
  const cubeRef = useRef<Cube3DHandle>(null);
  const appliedRef = useRef(0);
  const seqKeyRef = useRef("");
  const elapsed = useMirrorClock(mirror);
  const finished = mirror.finalMs !== null;
  const totalMs = finished ? mirror.finalMs! : elapsed;
  const scrambleTokens = useMemo(
    () => (cfg.cubic ? tokenizeScramble(mirror.scramble, cfg.id).filter((t) => tokenizeAlg(t).length > 0) : []),
    [mirror.scramble, cfg.cubic, cfg.id],
  );
  const meta = useMemo(
    () => analyzeMoves(mirror.moves, cfg.id, totalMs, mirror.scramble),
    [mirror.moves, cfg.id, totalMs, mirror.scramble],
  );

  useEffect(() => {
    if (!cfg.cubic) return;
    const key = `${cfg.id}|${cfg.n}|${mirror.scramble}`;
    const cube = cubeRef.current;
    if (!cube) return;
    if (seqKeyRef.current !== key) {
      seqKeyRef.current = key;
      cube.setSequence(scrambleTokens, mirror.moves.map((m) => m.move));
      appliedRef.current = mirror.moves.length;
      return;
    }
    if (mirror.moves.length === appliedRef.current + 1) {
      cube.applyMove(mirror.moves[mirror.moves.length - 1].move, true);
      appliedRef.current = mirror.moves.length;
    } else if (mirror.moves.length < appliedRef.current) {
      cube.setSequence(scrambleTokens, mirror.moves.map((m) => m.move));
      appliedRef.current = mirror.moves.length;
    }
  }, [cfg.cubic, cfg.id, cfg.n, mirror.moves, mirror.scramble, scrambleTokens]);

  // Re-apply after the 3D scene is (re)mounted or the puzzle size changes.
  useEffect(() => {
    if (!cfg.cubic) return;
    const raf = requestAnimationFrame(() => {
      cubeRef.current?.setSequence(scrambleTokens, mirror.moves.map((m) => m.move));
      appliedRef.current = mirror.moves.length;
      seqKeyRef.current = `${cfg.id}|${cfg.n}|${mirror.scramble}`;
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.id, cfg.n, cfg.cubic]);

  const finalSolve: Solve | null = finished
    ? {
        id: "mirror",
        sessionId: "",
        event: cfg.id,
        scramble: mirror.scramble,
        moves: mirror.moves,
        timeMs: mirror.finalMs!,
        source: "bridge",
        penalty: "OK",
        createdAt: Date.now(),
        phases: meta.phases,
        meta,
      }
    : null;

  return (
    <div className="page solve-page mirror-page" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
      <header className="page-head">
        <div>
          <div className="eyebrow">
            <Radio size={13} className={finished ? "" : "pulse"} /> Transmisión en vivo
          </div>
          <h1 className="page-title">
            Espejo <span className="title-dot">·</span>{" "}
            <span className="mirror-source">{mirror.sourceName || "Fuente remota"}</span>
          </h1>
        </div>
        <div className="mirror-head-actions">
          {roomCode && <span className="room-badge">Sala {roomCode}</span>}
          <span className={`vp-status ${finished ? "idle" : "running"}`}>
            <i /> {finished ? "Finalizado" : "En directo"}
          </span>
        </div>
      </header>

      <div className="solve-grid">
        <div className="solve-main">
          <section className={`card timer-card mirror-timer ${finished ? "is-finished" : "is-running"}`}>
            <div className="timer-top">
              <div className="timer-status">
                <span className={`status-dot ${finished ? "" : "on"}`} />
                {finished ? "Solve completado en la fuente" : "Timer sincronizado"}
                <span className="timer-sep">·</span>
                <span className="timer-event-label">{cfg.short}</span>
              </div>
              <span className="event-pill" style={{ background: cfg.accent }}>
                {cfg.short}
              </span>
            </div>
            <div className={`timer-display readonly ${finished ? "idle-last" : "running"}`}>
              <span className="timer-time">{finished ? formatMs(mirror.finalMs!, 2) : formatMs(elapsed)}</span>
              <span className="timer-label">{finished ? "Tiempo final" : "Resolviendo en remoto"}</span>
            </div>
            <div className="timer-controls">
              <button className="btn primary" onClick={onSave} disabled={mirror.moves.length === 0 && !finished}>
                <Flag size={15} /> Guardar en mi sesión
              </button>
              <button className="btn ghost" onClick={onDismiss}>
                <Pause size={15} /> Dejar de mirar
              </button>
              <div className="timer-keys">
                {mirror.moves.length} movimientos · se guarda como fuente «Puente»
              </div>
            </div>
          </section>

          <section className="card cube-card">
            {cfg.cubic ? (
              <div className="cube-viewport" style={{ "--event-accent": cfg.accent } as React.CSSProperties}>
                <div className="cube3d-layer">
                  <Cube3D ref={cubeRef} n={cfg.n!} autoRotate={false} />
                </div>
                <div className="viewport-badges">
                  <span className="vp-badge">
                    Espejo · {cfg.short} {cfg.n}x{cfg.n}
                  </span>
                  <span className={`vp-status ${finished ? "idle" : "running"}`}>
                    <i /> {finished ? "Finalizado" : "En directo"}
                  </span>
                </div>
              </div>
            ) : (
              <div className="cube-viewport">
                <PuzzleArt kind={cfg.puzzle} accent={cfg.accent} />
              </div>
            )}
          </section>

          <section className="card scramble-card">
            <header className="scramble-head">
              <div className="scramble-title">
                <span className="scramble-icon">
                  <Shuffle size={15} />
                </span>
                <div>
                  <div className="scramble-name">Scramble usado en la fuente</div>
                  <div className="scramble-hint">{cfg.name}</div>
                </div>
              </div>
            </header>
            <div className="scramble-text">
              {mirror.scramble ? <ScrambleTokens scramble={mirror.scramble} eventId={cfg.id} /> : <span className="scramble-placeholder">La fuente no envió scramble.</span>}
            </div>
          </section>
        </div>

        <div className="solve-side">
          <LiveAnalysis
            cfg={cfg}
            phase={finished ? "idle" : "running"}
            finalSolve={finalSolve}
            liveMoves={mirror.moves}
            liveMeta={meta}
            onPadMove={() => {}}
          />
        </div>
      </div>
    </div>
  );
}

export type { EventId };
