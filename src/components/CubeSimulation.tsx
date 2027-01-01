import { useEffect, useMemo, useRef } from "react";
import { Box as BoxIcon, CheckCircle2, RotateCcw, Timer } from "lucide-react";
import { applyAlgToSolved } from "../lib/cubeState";
import { tokenizeAlg } from "../lib/notation";
import { Cube3D, type Cube3DHandle } from "./Cube3D";

export interface CubeSimulationProps {
  n: number;
  /** Scramble applied before the moves (empty for a solved start). */
  scramble: string;
  /** Moves already applied in the simulated cube state. */
  appliedMoves: string[];
  /** Total moves in the sequence, used for the "Giro k/N" counter. Defaults to appliedMoves.length. */
  totalMoves?: number;
  title?: string;
  /** Small right-aligned caption in the header (for example the video clock). */
  caption?: string;
  /** Live timer readout overlaid on the stage (for example the solve time at the playhead). */
  readout?: string;
  autoRotate?: boolean;
  interactive?: boolean;
  compact?: boolean;
  className?: string;
}

/**
 * Reusable 3D cube simulation: scrambled with `scramble` and then turned by `appliedMoves`.
 * It is used by Video Lab (synced with the video clock), the live phone camera (detected
 * moves) and anywhere a real third-dimension cube preview is needed.
 */
export function CubeSimulation({
  n,
  scramble,
  appliedMoves,
  totalMoves,
  title = "Simulación 3D",
  caption,
  readout,
  autoRotate = false,
  interactive = true,
  compact = false,
  className = "",
}: CubeSimulationProps) {
  const cubeRef = useRef<Cube3DHandle>(null);
  const applied = useMemo(() => appliedMoves.filter(Boolean), [appliedMoves]);
  const appliedKey = applied.join(" ");
  const scrubKey = scramble;

  const seq = useMemo(() => {
    const scrambleTokens = tokenizeAlg(scramble || "");
    const moves = appliedKey ? appliedKey.split(" ") : [];
    let solved: boolean | null = null;
    try {
      solved = applyAlgToSolved(n, [...scrambleTokens, ...moves]).isSolved();
    } catch {
      solved = null;
    }
    return { scrambleTokens, moves, solved };
  }, [n, scrubKey, appliedKey]);

  // Rebuild the cube only when the sequence actually changes (currentTime ticks often).
  const stateKey = `${n}|${scrubKey}|${appliedKey}`;
  useEffect(() => {
    const cube = cubeRef.current;
    if (!cube) return;
    cube.setSequence(seq.scrambleTokens, seq.moves);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey]);

  const total = Math.max(totalMoves ?? 0, applied.length);
  const lastMove = applied.length ? applied[applied.length - 1] : null;
  const tail = applied.slice(-7);
  const hasSequence = Boolean(scrubKey.trim()) || total > 0 || applied.length > 0;
  const solved = seq.solved === true;

  return (
    <div className={`cube-sim ${compact ? "compact" : ""} ${className}`.trim()}>
      <div className="cube-sim-head">
        <span className="cube-sim-title">
          <BoxIcon size={14} /> {title}
        </span>
        <div className="cube-sim-head-right">
          {hasSequence && seq.solved !== null && (
            <span className={`cube-sim-status ${solved ? "solved" : applied.length ? "progress" : "initial"}`}>
              {solved ? (
                <>
                  <CheckCircle2 size={12} /> ¡Cubo resuelto!
                </>
              ) : applied.length ? (
                `En curso · giro ${applied.length}/${total}`
              ) : (
                "Estado del scramble"
              )}
            </span>
          )}
          {caption && <span className="cube-sim-caption mono">{caption}</span>}
        </div>
      </div>
      <div className="cube-sim-stage">
        <Cube3D ref={cubeRef} n={n} autoRotate={autoRotate} interactive={interactive} />
        {lastMove && (
          <div className="cube-sim-move">
            <span>Último giro</span>
            <code>{lastMove}</code>
          </div>
        )}
        {readout && (
          <div className="cube-sim-readout mono" aria-label="Tiempo del solve">
            <Timer size={12} />
            <span>{readout}</span>
          </div>
        )}
        <button
          type="button"
          className="cube-sim-reset"
          onClick={() => cubeRef.current?.resetView()}
          title="Centrar la vista del cubo"
          aria-label="Centrar la vista del cubo"
        >
          <RotateCcw size={13} />
        </button>
      </div>
      <div className="cube-sim-foot">
        {tail.length > 0 ? (
          <>
            <span className="cube-sim-label">Secuencia</span>
            <span className="cube-sim-seq mono">{tail.join(" ")}</span>
          </>
        ) : (
          <span className="cube-sim-label">
            {scrubKey.trim() ? "Cubo mezclado con el scramble; los giros aparecerán aquí." : "Sin giros todavía."}
          </span>
        )}
      </div>
    </div>
  );
}
