import type { EventId, MoveToken, PhaseSplit, SolveMeta } from "../../shared/types";
import { applyAlgToSolved, CubeState, type FaceLetter } from "./cubeState";
import { getEvent } from "./events";
import { parseMove, tokenizeAlg } from "./notation";

export const PAUSE_THRESHOLD_MS = 450;

/* ------------------------------------------------------------------ */
/* Phase predicates                                                    */
/* ------------------------------------------------------------------ */

const U = 0;
const R = 1;
const F = 2;
const D = 3;
const L = 4;
const B = 5;

function at(s: CubeState, face: number, r: number, c: number, color: number): boolean {
  return s.colorAt(face, r, c) === color;
}

/** True when the entire D cross is solved and oriented. */
export function isCrossDone(s: CubeState): boolean {
  return (
    at(s, D, 0, 1, D) &&
    at(s, F, 2, 1, F) &&
    at(s, D, 1, 0, D) &&
    at(s, L, 2, 1, L) &&
    at(s, D, 1, 2, D) &&
    at(s, R, 2, 1, R) &&
    at(s, D, 2, 1, D) &&
    at(s, B, 2, 1, B)
  );
}

/** Which of the four F2L slots are solved: FR, FL, BR, BL. */
export function solvedF2LSlots(s: CubeState): { FR: boolean; FL: boolean; BR: boolean; BL: boolean } {
  const frCorner = at(s, D, 0, 2, D) && at(s, F, 2, 2, F) && at(s, R, 2, 0, R);
  const frEdge = at(s, F, 1, 2, F) && at(s, R, 1, 0, R);
  const flCorner = at(s, D, 0, 0, D) && at(s, F, 2, 0, F) && at(s, L, 2, 2, L);
  const flEdge = at(s, F, 1, 0, F) && at(s, L, 1, 2, L);
  const brCorner = at(s, D, 2, 2, D) && at(s, R, 2, 2, R) && at(s, B, 2, 0, B);
  const brEdge = at(s, R, 1, 2, R) && at(s, B, 1, 0, B);
  const blCorner = at(s, D, 2, 0, D) && at(s, L, 2, 0, L) && at(s, B, 2, 2, B);
  const blEdge = at(s, L, 1, 0, L) && at(s, B, 1, 2, B);
  return {
    FR: frCorner && frEdge,
    FL: flCorner && flEdge,
    BR: brCorner && brEdge,
    BL: blCorner && blEdge,
  };
}

export function isF2LDone(s: CubeState): boolean {
  const slots = solvedF2LSlots(s);
  return slots.FR && slots.FL && slots.BR && slots.BL;
}

export function isOLLDone(s: CubeState): boolean {
  if (!isF2LDone(s)) return false;
  for (let i = 0; i < 9; i++) {
    if (s.f[i] !== U) return false;
  }
  return true;
}

export function isFirstLayer2x2(s: CubeState): boolean {
  for (let i = 0; i < 4; i++) if (s.f[D * 4 + i] !== D) return false;
  const sideCheck = (face: number) => {
    const row = [s.colorAt(face, 1, 0), s.colorAt(face, 1, 1)];
    return row.every((c) => c === face);
  };
  return sideCheck(F) && sideCheck(R) && sideCheck(B) && sideCheck(L);
}

export function isOLL2x2(s: CubeState): boolean {
  for (let i = 0; i < 4; i++) if (s.f[U * 4 + i] !== U) return false;
  return isFirstLayer2x2(s);
}

export function centersDone(s: CubeState): boolean {
  const n = s.n;
  for (let face = 0; face < 6; face++) {
    for (let r = 1; r < n - 1; r++) {
      for (let c = 1; c < n - 1; c++) {
        if (s.colorAt(face, r, c) !== face) return false;
      }
    }
  }
  return true;
}

interface PhaseCheck {
  name: string;
  done: (s: CubeState) => boolean;
}

function phaseChecks(eventId: EventId): PhaseCheck[] {
  const cfg = getEvent(eventId);
  if (cfg.phase === "cfop") {
    return [
      { name: "Cross", done: isCrossDone },
      { name: "F2L", done: isF2LDone },
      { name: "OLL", done: isOLLDone },
      { name: "PLL", done: (s) => s.isSolved() },
    ];
  }
  if (cfg.phase === "222") {
    return [
      { name: "Cara", done: isFirstLayer2x2 },
      { name: "OLL", done: isOLL2x2 },
      { name: "PBL", done: (s) => s.isSolved() },
    ];
  }
  if (cfg.phase === "centers") {
    return [{ name: "Centros", done: centersDone }];
  }
  return [];
}

/** Estimates phase splits by replaying the solve from the scrambled state. */
export function detectPhases(
  moves: MoveToken[],
  eventId: EventId,
  scramble: string,
  timeMs: number,
): PhaseSplit[] {
  const cfg = getEvent(eventId);
  const checks = phaseChecks(eventId);
  if (!cfg.n || checks.length === 0 || moves.length === 0) return [];
  const state = applyAlgToSolved(cfg.n, tokenizeAlg(scramble));
  const reached: { name: string; atMs: number; moveIndex: number }[] = [];
  let checkIdx = 0;
  for (let i = 0; i < moves.length && checkIdx < checks.length; i++) {
    state.apply(moves[i].move);
    while (checkIdx < checks.length && checks[checkIdx].done(state)) {
      reached.push({ name: checks[checkIdx].name, atMs: Math.round(moves[i].t), moveIndex: i + 1 });
      checkIdx++;
    }
  }
  if (reached.length === 0) return [];
  const phases: PhaseSplit[] = [];
  let prevMoveIndex = 0;
  for (const r of reached) {
    phases.push({
      name: r.name,
      atMs: r.atMs,
      moves: Math.max(0, r.moveIndex - prevMoveIndex),
    });
    prevMoveIndex = r.moveIndex;
  }
  // If the solver stopped the timer manually before the last phase predicate matched,
  // append a final marker so the timeline accounts for the remaining moves.
  if (cfg.phase === "cfop" || cfg.phase === "222") {
    if (reached[reached.length - 1].moveIndex < moves.length) {
      phases.push({
        name: "Final",
        atMs: Math.round(timeMs),
        moves: Math.max(0, moves.length - prevMoveIndex),
      });
    }
  }
  return phases;
}

/* ------------------------------------------------------------------ */
/* Generic move analysis                                               */
/* ------------------------------------------------------------------ */

function faceKeyForToken(token: string): string {
  const clean = token.trim().replace(/’/g, "'");
  if (!clean) return "?";
  if (clean === "/") return "/";
  if (clean.startsWith("(")) return "R/L";
  if (/^[xyz]/i.test(clean) && /^[xyz](2'?|'|2)?$/.test(clean)) return "Rot";
  const m = /^(\d+)?([A-Za-z])/.exec(clean);
  if (!m) return "?";
  return m[2].toUpperCase();
}

function isRotation(token: string): boolean {
  return /^[xyz](2'?|'|2)?$/.test(token.trim().replace(/’/g, "'"));
}

/** Computes TPS, move counts, pauses, face distribution and phase splits. */
export function analyzeMoves(
  moves: MoveToken[],
  eventId: EventId,
  timeMs: number,
  scramble: string,
): SolveMeta {
  const cfg = getEvent(eventId);
  const n = cfg.n;
  let htm = 0;
  let etm = 0;
  let rotations = 0;
  let slices = 0;
  let doubles = 0;
  const faceCounts: Record<string, number> = {};

  for (const token of moves) {
    const raw = token.move.trim();
    if (!raw) continue;
    const parsed = n ? parseMove(raw, n) : null;
    if (parsed) {
      if (parsed.kind === "rotation") {
        rotations += 1;
        faceCounts.Rot = (faceCounts.Rot || 0) + 1;
        continue;
      }
      htm += parsed.htm;
      if (parsed.kind === "wide") etm += parsed.coords.length;
      else etm += parsed.htm;
      if (parsed.kind === "slice") {
        slices += 1;
        faceCounts[parsed.notation[0]] = (faceCounts[parsed.notation[0]] || 0) + 1;
      } else if (parsed.face) {
        faceCounts[parsed.face] = (faceCounts[parsed.face] || 0) + 1;
      }
      if (parsed.angle === 180) doubles += 1;
    } else {
      // Non-cubic puzzles (megaminx, pyraminx, square-1, clock…).
      if (isRotation(raw)) {
        rotations += 1;
        faceCounts.Rot = (faceCounts.Rot || 0) + 1;
        continue;
      }
      htm += 1;
      etm += 1;
      const key = faceKeyForToken(raw);
      faceCounts[key] = (faceCounts[key] || 0) + 1;
      if (/2/.test(raw) && !raw.startsWith("(") && cfg.puzzle !== "megaminx") doubles += 1;
    }
  }

  const pauses: SolveMeta["pauses"] = [];
  let pauseTotal = 0;
  let longestPause = 0;
  for (let i = 1; i < moves.length; i++) {
    const gap = moves[i].t - moves[i - 1].t;
    if (gap >= PAUSE_THRESHOLD_MS) {
      pauses.push({
        atMs: Math.round(moves[i - 1].t),
        duration: Math.round(gap),
        afterMove: i,
        beforeMove: moves[i - 1].move,
        nextMove: moves[i].move,
      });
      pauseTotal += gap;
      longestPause = Math.max(longestPause, gap);
    }
  }

  const phases = detectPhases(moves, eventId, scramble, timeMs);
  const seconds = Math.max(0.001, timeMs / 1000);

  return {
    htm,
    etm,
    rotations,
    slices,
    doubles,
    tps: htm / seconds,
    pauseCount: pauses.length,
    pauseTotal: Math.round(pauseTotal),
    longestPause: Math.round(longestPause),
    pauses,
    faceCounts,
    phases,
  };
}

/* ------------------------------------------------------------------ */
/* Solve reconstruction steps ("Full solve" view)                      */
/* ------------------------------------------------------------------ */

export type SolveStepKind = "cross" | "f2l" | "oll" | "pll" | "layer" | "pbl" | "centers" | "final" | "all";

export interface SolveStep {
  /** Display name: "Cross", "F2L 1", "OLL", "PLL", "Cara", "PBL", "Centros", "Final" or "Solución". */
  name: string;
  kind: SolveStepKind;
  /** Optional short note, for example the F2L slot solved by this step. */
  detail?: string;
  /** Index of the first move of the step in the original move list (inclusive). */
  from: number;
  /** Index after the last move of the step (exclusive). */
  to: number;
  /** Moves of the step, in order. */
  moves: MoveToken[];
}

const F2L_SLOTS = ["FR", "FL", "BR", "BL"] as const;

/**
 * Splits a solve into contiguous steps so the reconstruction view can list each algorithm
 * separately: Cross, F2L 1…4, OLL and PLL for CFOP; Cara, OLL and PBL for 2x2; Centros for
 * bigger cubes. Steps never overlap and, together, cover every move exactly once.
 */
export function solveSteps(moves: MoveToken[], eventId: EventId, scramble: string): SolveStep[] {
  if (moves.length === 0) return [];
  const cfg = getEvent(eventId);
  const n = cfg.n;
  const steps: SolveStep[] = [];
  let cursor = 0;
  const push = (name: string, kind: SolveStepKind, to: number, detail?: string) => {
    steps.push({ name, kind, detail, from: cursor, to, moves: moves.slice(cursor, to) });
    cursor = to;
  };

  let state: CubeState | null = null;
  if (n && cfg.phase !== "none") {
    try {
      state = applyAlgToSolved(n, tokenizeAlg(scramble || ""));
    } catch {
      state = null;
    }
  }
  if (!state) {
    push("Solución", "all", moves.length);
    return steps;
  }

  if (cfg.phase === "cfop" && n === 3) {
    let crossDone = isCrossDone(state);
    const initialSlots = solvedF2LSlots(state);
    let slotsPrev: Record<string, boolean> = { ...initialSlots };
    let f2lSolved = F2L_SLOTS.filter((slot) => initialSlots[slot]).length;
    let ollDone = isOLLDone(state);
    let pllDone = state.isSolved();
    for (let i = 0; i < moves.length; i++) {
      state.apply(moves[i].move);
      const at = i + 1;
      const crossNow = !crossDone && isCrossDone(state);
      let newly: string[] = [];
      if (crossDone || crossNow) {
        const slots = solvedF2LSlots(state);
        newly = F2L_SLOTS.filter((slot) => slots[slot] && !slotsPrev[slot]);
        if (newly.length > 0) {
          slotsPrev = { ...slots };
          f2lSolved = F2L_SLOTS.filter((slot) => slots[slot]).length;
        }
      }
      const ollNow = !ollDone && isOLLDone(state);
      const pllNow = !pllDone && state.isSolved();
      // Name the step after the earliest milestone this move completed (a move that solves
      // several milestones at once still produces a single step).
      if (crossNow) {
        push("Cross", "cross", at);
      } else if (newly.length > 0) {
        push(`F2L ${f2lSolved}`, "f2l", at, newly.length === 1 ? `Par ${newly[0]}` : `Pares ${newly.join(" y ")}`);
      } else if (ollNow) {
        push("OLL", "oll", at);
      } else if (pllNow) {
        push("PLL", "pll", at);
      }
      if (crossNow) crossDone = true;
      if (ollNow) ollDone = true;
      if (pllNow) pllDone = true;
    }
  } else if (cfg.phase === "222") {
    let layerDone = isFirstLayer2x2(state);
    let ollDone = isOLL2x2(state);
    let pblDone = state.isSolved();
    for (let i = 0; i < moves.length; i++) {
      state.apply(moves[i].move);
      const at = i + 1;
      const layerNow = !layerDone && isFirstLayer2x2(state);
      const ollNow = !ollDone && isOLL2x2(state);
      const pblNow = !pblDone && state.isSolved();
      if (layerNow) {
        push("Cara", "layer", at);
      } else if (ollNow) {
        push("OLL", "oll", at);
      } else if (pblNow) {
        push("PBL", "pbl", at);
      }
      if (layerNow) layerDone = true;
      if (ollNow) ollDone = true;
      if (pblNow) pblDone = true;
    }
  } else if (cfg.phase === "centers") {
    let centersReached = centersDone(state);
    for (let i = 0; i < moves.length && !centersReached; i++) {
      state.apply(moves[i].move);
      if (centersDone(state)) {
        centersReached = true;
        push("Centros", "centers", i + 1);
      }
    }
  }

  if (cursor < moves.length) {
    if (cursor === 0) push("Solución", "all", moves.length);
    else push("Final", "final", moves.length);
  }
  return steps;
}

/** Total number of tokens that count as moves (excludes rotations). */
export function countTurns(moves: MoveToken[], eventId: EventId): number {
  return analyzeMoves(moves, eventId, 1000, "").htm;
}

/**
 * Checks whether a solve is complete by replaying its moves from the scrambled state.
 * Returns false for non-cubic puzzles where state simulation is unavailable.
 */
export function isSolveComplete(
  eventId: EventId,
  scramble: string,
  moves: MoveToken[],
): boolean {
  const cfg = getEvent(eventId);
  if (!cfg.n) return false;
  const state = applyAlgToSolved(cfg.n, tokenizeAlg(scramble));
  for (const m of moves) state.apply(m.move);
  return state.isSolved();
}

export type { FaceLetter };
