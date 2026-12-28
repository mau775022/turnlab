import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EventId, MoveToken, Penalty, Solve, SolveMeta } from "../../shared/types";
import { analyzeMoves } from "../lib/analysis";
import { applyAlgToSolved } from "../lib/cubeState";
import { getEvent } from "../lib/events";
import { uid } from "../lib/format";
import { parseMove, tokenizeAlg } from "../lib/notation";
import { playBeep } from "./useSettings";

export type TimerPhase = "idle" | "inspection" | "running";
export type LocalSource = "smartcube" | "serial" | "manual" | "vision";

export const INSPECTION_MS = 15_000;
export const INSPECTION_PLUS2_MS = 17_000;

export interface SolverCallbacks {
  /** Called once the timer is stopped with the finished solve (sessionId is filled by the caller). */
  onSolve?: (solve: Solve) => void;
  onStart?: (info: { event: EventId; scramble: string }) => void;
  onMove?: (move: string, t: number) => void;
  onStop?: (timeMs: number) => void;
  onReset?: () => void;
  /** Called right before a run starts so the visual cube can be reset to the scrambled state. */
  onBegin?: () => void;
}

interface SolverOptions {
  event: EventId;
  scramble: string;
  inspection: boolean;
  sound: boolean;
  callbacks: SolverCallbacks;
}

const EMPTY_META: SolveMeta = {
  htm: 0,
  etm: 0,
  rotations: 0,
  slices: 0,
  doubles: 0,
  tps: 0,
  pauseCount: 0,
  pauseTotal: 0,
  longestPause: 0,
  pauses: [],
  faceCounts: {},
  phases: [],
};

export function useSolver({ event, scramble, inspection, sound, callbacks }: SolverOptions) {
  const [phase, setPhaseState] = useState<TimerPhase>("idle");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [moves, setMoves] = useState<MoveToken[]>([]);
  const [inspectionPenalty, setInspectionPenalty] = useState<Penalty>("OK");
  const [lastSolve, setLastSolve] = useState<Solve | null>(null);

  const phaseRef = useRef<TimerPhase>("idle");
  const runStartRef = useRef(0);
  const inspectStartRef = useRef(0);
  const movesRef = useRef<MoveToken[]>([]);
  const stateRef = useRef<ReturnType<typeof applyAlgToSolved> | null>(null);
  const sourceRef = useRef<LocalSource>("manual");
  const pendingPenaltyRef = useRef<Penalty>("OK");
  const inspectionMsRef = useRef(0);
  const rafRef = useRef(0);
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks;
  const optsRef = useRef({ event, scramble, inspection, sound });
  optsRef.current = { event, scramble, inspection, sound };

  /* ---------- animation-frame clock ---------- */
  useEffect(() => {
    if (phase === "idle") return;
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const now = performance.now();
      if (phaseRef.current === "running") {
        setElapsedMs(now - runStartRef.current);
      } else if (phaseRef.current === "inspection") {
        const e = now - inspectStartRef.current;
        setElapsedMs(e);
        const pen: Penalty = e > INSPECTION_PLUS2_MS ? "DNF" : e > INSPECTION_MS ? "+2" : "OK";
        if (pen !== pendingPenaltyRef.current) {
          pendingPenaltyRef.current = pen;
          setInspectionPenalty(pen);
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [phase]);

  /* ---------- stop ---------- */
  const stop = useCallback((penaltyOverride?: Penalty) => {
    if (phaseRef.current !== "running") return;
    const current = optsRef.current;
    const timeMs = Math.max(0, Math.round(performance.now() - runStartRef.current));
    phaseRef.current = "idle";
    cancelAnimationFrame(rafRef.current);
    const finalMoves = movesRef.current.slice();
    const pending = pendingPenaltyRef.current;
    const penalty: Penalty = penaltyOverride ?? pending;
    const meta = analyzeMoves(finalMoves, current.event, timeMs, current.scramble);
    const solve: Solve = {
      id: uid(),
      sessionId: "",
      event: current.event,
      scramble: current.scramble,
      moves: finalMoves,
      timeMs,
      inspectionMs: inspectionMsRef.current > 0 ? Math.round(inspectionMsRef.current) : undefined,
      source: sourceRef.current,
      penalty,
      createdAt: Date.now(),
      phases: meta.phases,
      meta,
    };
    setElapsedMs(timeMs);
    setPhaseState("idle");
    setLastSolve(solve);
    cbRef.current.onStop?.(timeMs);
    if (current.sound) playBeep("stop");
    cbRef.current.onSolve?.(solve);
  }, []);

  /* ---------- start run / inspection ---------- */
  const start = useCallback(() => {
    const current = optsRef.current;
    const ph = phaseRef.current;
    if (ph === "idle") {
      if (current.inspection) {
        phaseRef.current = "inspection";
        inspectStartRef.current = performance.now();
        pendingPenaltyRef.current = "OK";
        inspectionMsRef.current = 0;
        setInspectionPenalty("OK");
        setElapsedMs(0);
        setPhaseState("inspection");
        if (current.sound) playBeep("inspect");
        return;
      }
      inspectionMsRef.current = 0;
      pendingPenaltyRef.current = "OK";
    } else if (ph === "inspection") {
      const t = performance.now() - inspectStartRef.current;
      inspectionMsRef.current = t;
      pendingPenaltyRef.current = t > INSPECTION_PLUS2_MS ? "DNF" : t > INSPECTION_MS ? "+2" : "OK";
    } else {
      stop();
      return;
    }
    // Begin a fresh run.
    const cfg = getEvent(current.event);
    phaseRef.current = "running";
    runStartRef.current = performance.now();
    movesRef.current = [];
    sourceRef.current = "manual";
    stateRef.current = cfg.n ? applyAlgToSolved(cfg.n, tokenizeAlg(current.scramble)) : null;
    setMoves([]);
    setElapsedMs(0);
    setPhaseState("running");
    cbRef.current.onBegin?.();
    cbRef.current.onStart?.({ event: current.event, scramble: current.scramble });
    if (current.sound) playBeep("start");
  }, [stop]);

  /* ---------- add a move while running ---------- */
  const addMove = useCallback(
    (rawMove: string, source: LocalSource = "manual", extra?: { t?: number; confidence?: number }): boolean => {
      if (phaseRef.current !== "running") return false;
      const move = rawMove.trim().replace(/’/g, "'").replace(/2'/g, "2");
      if (!move) return false;
      const { event: ev } = optsRef.current;
      const cfg = getEvent(ev);
      const now = performance.now();
      const rawT = extra?.t !== undefined ? Math.max(0, Math.round(extra.t)) : Math.max(0, Math.round(now - runStartRef.current));
      const last = movesRef.current[movesRef.current.length - 1];
      const t = last ? Math.max(last.t, rawT) : rawT;

      let solved = false;
      const st = stateRef.current;
      if (st) {
        const parsed = parseMove(move, st.n);
        if (!parsed) return false;
        if (parsed.kind === "rotation") {
          // Rotations are recorded for analysis but do not change the facelet state.
          solved = st.isSolved();
        } else {
          if (!st.apply(move)) return false;
          solved = st.isSolved();
        }
      }

      if (source !== "manual" && sourceRef.current === "manual") sourceRef.current = source;
      const token: MoveToken = { move, t };
      if (extra?.confidence !== undefined) token.confidence = extra.confidence;
      movesRef.current = [...movesRef.current, token];
      setMoves(movesRef.current);
      cbRef.current.onMove?.(move, t);

      if (solved && cfg.cubic) {
        // Last turn completes the cube: stop the timer right away.
        stop();
      }
      return true;
    },
    [stop],
  );

  /* ---------- reset to idle ---------- */
  const reset = useCallback(() => {
    if (phaseRef.current === "idle" && movesRef.current.length === 0) {
      setElapsedMs(0);
      setLastSolve(null);
      cbRef.current.onReset?.();
      return;
    }
    phaseRef.current = "idle";
    cancelAnimationFrame(rafRef.current);
    movesRef.current = [];
    stateRef.current = null;
    pendingPenaltyRef.current = "OK";
    inspectionMsRef.current = 0;
    setMoves([]);
    setElapsedMs(0);
    setInspectionPenalty("OK");
    setPhaseState("idle");
    setLastSolve(null);
    cbRef.current.onReset?.();
  }, []);

  /** Cancels the current attempt, saves a time-only solve with the elapsed time. */
  const finishManually = useCallback(() => {
    if (phaseRef.current !== "running") return;
    stop();
  }, [stop]);

  // Keep the live meta cheap to recompute.
  const liveMeta = useMemo<SolveMeta>(() => {
    if (moves.length === 0) return EMPTY_META;
    const total = phase === "idle" && lastSolve ? lastSolve.timeMs : Math.max(1, elapsedMs);
    return analyzeMoves(moves, event, total, scramble);
  }, [moves, event, elapsedMs, scramble, phase, lastSolve]);

  // Changing the event cancels any running attempt (the UI guards against it, this is a safety net).
  const lastEventRef = useRef(event);
  useEffect(() => {
    if (lastEventRef.current !== event) {
      lastEventRef.current = event;
      if (phaseRef.current !== "idle") {
        phaseRef.current = "idle";
        cancelAnimationFrame(rafRef.current);
        movesRef.current = [];
        setMoves([]);
        setElapsedMs(0);
        setPhaseState("idle");
        setLastSolve(null);
      }
    }
  }, [event]);

  return {
    phase,
    elapsedMs,
    moves,
    liveMeta,
    lastSolve,
    inspectionPenalty,
    addMove,
    start,
    stop,
    reset,
    finishManually,
    /** Display time in ms: last solve time when idle (if any), else 0. */
    idleDisplayMs: lastSolve ? lastSolve.timeMs : 0,
  };
}

export type SolverApi = ReturnType<typeof useSolver> & {
  beginFromPad?: () => void;
};
