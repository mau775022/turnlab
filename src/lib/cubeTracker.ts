import type { CalibrationFace, MoveToken } from "../../shared/types";
import { CubeState, FACE_INDEX, applyAlgToSolved, permutationForMove, rotationPermutation, type FaceLetter } from "./cubeState";
import type { CellRead } from "./color";
import { parseMove, tokenizeAlg } from "./notation";

/**
 * Authoritative live turn tracker.
 *
 * The cube state starts from the scramble and is only mutated when a candidate sequence of
 * face turns and whole-cube reorientations (U/U'/U2 … F/L/D/B and x/y/z) explains the
 * observed stickers clearly better than noise. Safeguards against false positives:
 * - a candidate must win on `hysteresis` consecutive sampled frames before it is applied;
 * - accepted moves are separated by `cooldownMs` (a real turn cannot finish faster);
 * - a candidate must explain the frame with residual ≤ tolerance and a minimum gain;
 * - low-confidence / occluded frames are ignored without mutating anything;
 * - unexplained observations move the tracker to PAUSED_RESYNC after `lostAfter` frames,
 *   keeping the last valid state untouched until the user resumes or resyncs.
 */

export type TrackerPhase = "TRACKING" | "PAUSED_RESYNC" | "LOW_CONFIDENCE";
export type PauseReason = "none" | "user" | "lost" | "resync";

export interface TrackerOptions {
  /** Maximum sticker mismatches still accepted as noise. */
  tolerance?: number;
  /** Consecutive frames the same candidate must explain before accepting it. */
  hysteresis?: number;
  /** Minimum time between accepted moves. */
  cooldownMs?: number;
  /** Consecutive unexplained frames before entering PAUSED_RESYNC. */
  lostAfter?: number;
  /** 1 = single turns/rotations, 2 = + pairs, 3 = + triples of face turns. */
  maxDepth?: 1 | 2 | 3;
  /** Fraction of tracked cells that must be readable to process a frame. */
  minKnownRatio?: number;
  /** Mean confidence of readable cells below which the frame is ignored. */
  minConfidence?: number;
}

export interface TrackerStep {
  phase: TrackerPhase;
  /** Accepted moves (face turns and/or whole-cube rotations) in execution order. */
  moves: MoveToken[];
  lost: boolean;
  matched: boolean;
  mismatch: number;
  known: number;
  /** Confidence of the accepted move (or of the pending candidate) 0..1. */
  confidence: number;
  solved: boolean;
  best?: number;
  /** Candidate being confirmed (hysteresis) when no move was accepted yet. */
  candidate?: string[];
  reason: PauseReason;
}

export interface OrientResult {
  ok: boolean;
  /** Whole-cube rotations that align the state with the view (empty if already aligned). */
  rotation: string[];
  moves: MoveToken[];
  mismatch: number;
  known: number;
}

const FACE_TURNS = ["U", "R", "F", "D", "L", "B"] as const;
const ROTATIONS = ["x", "y", "z"] as const;

function candidateMoves(): { name: string; rotation: boolean }[] {
  const out: { name: string; rotation: boolean }[] = [];
  for (const f of FACE_TURNS) for (const suffix of ["", "'", "2"]) out.push({ name: `${f}${suffix}`, rotation: false });
  for (const r of ROTATIONS) for (const suffix of ["", "'", "2"]) out.push({ name: `${r}${suffix}`, rotation: true });
  return out;
}

/* 24 whole-cube orientations, generated once per cube size. */
const orientCache = new Map<number, { alg: string[]; perm: Int32Array }[]>();

function fullOrientations(n: number): { alg: string[]; perm: Int32Array }[] {
  const cached = orientCache.get(n);
  if (cached) return cached;
  const len = 6 * n * n;
  const gens: { name: string; perm: Int32Array }[] = [];
  for (const r of ROTATIONS) {
    const perm = rotationPermutation(n, r);
    if (perm) gens.push({ name: r, perm });
  }
  const identity = new Int32Array(len);
  for (let i = 0; i < len; i++) identity[i] = i;
  const out: { alg: string[]; perm: Int32Array }[] = [{ alg: [], perm: identity }];
  const seen = new Set<string>([identity.join(",")]);
  for (let head = 0; head < out.length; head++) {
    const cur = out[head];
    for (const g of gens) {
      // Apply generator g after the current orientation: new[dest] = cur[g[dest]].
      const composed = new Int32Array(len);
      for (let d = 0; d < len; d++) composed[d] = cur.perm[g.perm[d]];
      const key = composed.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ alg: [...cur.alg, g.name], perm: composed });
      if (out.length >= 24) break;
    }
    if (out.length >= 24) break;
  }
  orientCache.set(n, out);
  return out;
}

/** Number of facelet positions on the visible faces, in the order the tracker reads them. */
function visibleCells(n: number, faces: FaceLetter[]): Int32Array {
  const size = n * n;
  const cells = new Int32Array(faces.length * size);
  let k = 0;
  for (const face of faces) {
    const base = FACE_INDEX[face] * size;
    for (let i = 0; i < size; i++) cells[k++] = base + i;
  }
  return cells;
}

export class CubeTracker {
  readonly n: number;
  readonly faces: FaceLetter[];
  /** Authoritative state: the last valid cube state. Never mutated on noise. */
  state: CubeState;
  phase: TrackerPhase = "TRACKING";
  reason: PauseReason = "none";
  moves: MoveToken[] = [];
  private tolerance: number;
  private hysteresis: number;
  private cooldownMs: number;
  private lostAfter: number;
  private maxDepth: number;
  private minKnown: number;
  private minConfidence: number;
  private baseline = 0;
  private lastKey: string | null = null;
  private stable = 0;
  private lostFrames = 0;
  private lastAcceptedAt = -Infinity;
  private readonly cells: Int32Array;
  private readonly moveNames: string[];
  private readonly faceCount: number;
  private readonly perms: Int32Array[];
  private readonly singleSrc: Int32Array[];
  private readonly pairSrc: Int32Array[];
  private readonly obs: Int8Array;

  constructor(n: number, faces: FaceLetter[], start: string | CubeState, options: TrackerOptions = {}) {
    this.n = n;
    this.faces = faces.slice();
    this.state = typeof start === "string" ? applyAlgToSolved(n, tokenizeAlg(start)) : start.clone();
    this.tolerance = options.tolerance ?? (n === 2 ? 1 : n === 3 ? 3 : 2);
    this.hysteresis = Math.max(1, options.hysteresis ?? 2);
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 150);
    this.lostAfter = Math.max(1, options.lostAfter ?? 4);
    this.maxDepth = options.maxDepth ?? 3;
    this.minKnown = options.minKnownRatio ?? 0.65;
    this.minConfidence = options.minConfidence ?? 0.3;
    this.cells = visibleCells(n, this.faces);
    this.obs = new Int8Array(this.cells.length);

    const list = candidateMoves()
      .map((c) => ({
        ...c,
        perm: c.rotation ? rotationPermutation(n, c.name) : permutationForMove(n, c.name),
      }))
      .filter((c): c is { name: string; rotation: boolean; perm: Int32Array } => Boolean(c.perm));
    this.moveNames = list.map((c) => c.name);
    this.perms = list.map((c) => c.perm);
    this.faceCount = list.filter((c) => !c.rotation).length;
    this.singleSrc = this.perms.map((perm) => {
      const src = new Int32Array(this.cells.length);
      for (let j = 0; j < this.cells.length; j++) src[j] = perm[this.cells[j]];
      return src;
    });
    const count = this.moveNames.length;
    this.pairSrc = new Array(count * count);
    for (let a = 0; a < count; a++) {
      for (let b = 0; b < count; b++) {
        const src = new Int32Array(this.cells.length);
        const pa = this.perms[a];
        const pb = this.perms[b];
        for (let j = 0; j < this.cells.length; j++) src[j] = pa[pb[this.cells[j]]];
        this.pairSrc[a * count + b] = src;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* State management                                                  */
  /* ---------------------------------------------------------------- */

  /** Replaces the authoritative state (resync from a validated scan, new scramble…). */
  reset(start: string | CubeState): void {
    this.state = typeof start === "string" ? applyAlgToSolved(this.n, tokenizeAlg(start)) : start.clone();
    this.moves = [];
    this.phase = "TRACKING";
    this.reason = "none";
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames = 0;
    this.baseline = 0;
    this.lastAcceptedAt = -Infinity;
  }

  /** Steady misreads present while the cube is still: widens the noise tolerance a bit. */
  setNoiseBaseline(mismatches: number): void {
    this.baseline = Math.max(0, Math.min(6, Math.round(Number.isFinite(mismatches) ? mismatches : 0)));
  }

  /** Effective noise tolerance; the margin over the baseline stays small so real turns fit. */
  effectiveTolerance(): number {
    return Math.min(8, this.n * this.n, Math.max(this.tolerance, this.baseline + 2));
  }

  pause(reason: PauseReason = "user"): void {
    this.phase = "PAUSED_RESYNC";
    this.reason = reason;
    this.lastKey = null;
    this.stable = 0;
  }

  /** Blind resume: keeps the last valid state and starts accepting turns again. */
  resume(): void {
    if (this.phase !== "PAUSED_RESYNC") return;
    this.phase = "TRACKING";
    this.reason = "none";
    this.lostFrames = 0;
    this.lastKey = null;
    this.stable = 0;
    this.lastAcceptedAt = -Infinity;
  }

  /**
   * Resync from PAUSED_RESYNC. With an observation it only resumes when the stickers
   * match the stored state (directly or after detecting a whole-cube reorientation);
   * otherwise it stays paused and keeps the last valid state intact.
   */
  resync(observed?: Partial<Record<FaceLetter, CellRead[]>>, now = 0): { ok: boolean; moves: MoveToken[]; mismatch: number; rotation: string[] } {
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames = 0;
    if (!observed) {
      this.phase = "TRACKING";
      this.reason = "none";
      this.lastAcceptedAt = -Infinity;
      return { ok: true, moves: [], mismatch: 0, rotation: [] };
    }
    const tol = this.effectiveTolerance();
    this.readObserved(observed);
    const known = this.countKnown();
    if (known < this.minKnownCells()) {
      this.phase = "PAUSED_RESYNC";
      this.reason = "resync";
      return { ok: false, moves: [], mismatch: this.cells.length, rotation: [] };
    }
    const direct = this.mismatchCount();
    if (direct <= tol) {
      this.phase = "TRACKING";
      this.reason = "none";
      this.lastAcceptedAt = -Infinity;
      return { ok: true, moves: [], mismatch: direct, rotation: [] };
    }
    const oriented = this.autoOrient(observed, now, true);
    if (oriented.ok) {
      this.phase = "TRACKING";
      this.reason = "none";
      this.lastKey = null;
      this.stable = 0;
      this.lostFrames = 0;
      this.lastAcceptedAt = -Infinity;
      return { ok: true, moves: oriented.moves, mismatch: oriented.mismatch, rotation: oriented.rotation };
    }
    this.phase = "PAUSED_RESYNC";
    this.reason = "resync";
    return { ok: false, moves: [], mismatch: direct, rotation: [] };
  }

  /**
   * Finds the whole-cube orientation (24 possibilities) that makes the stored state agree
   * with the observation. Used when tracking locks (the user may hold the cube rotated)
   * and by `resync`. Rotations applied are returned as moves so both ends stay in sync.
   */
  autoOrient(observed: Partial<Record<FaceLetter, CellRead[]>>, now = 0, emit = true): OrientResult {
    this.readObserved(observed);
    const known = this.countKnown();
    const result: OrientResult = { ok: false, rotation: [], moves: [], mismatch: this.cells.length, known };
    if (known < this.minKnownCells()) return result;
    const tol = this.effectiveTolerance();
    const initial = this.state.f;
    let bestMismatch = Infinity;
    let bestIndex = -1;
    const cells = this.cells;
    const obs = this.obs;
    const orientations = fullOrientations(this.n);
    for (let o = 0; o < orientations.length; o++) {
      const perm = orientations[o].perm;
      let mm = 0;
      for (let j = 0; j < cells.length; j++) {
        const c = obs[j];
        if (c >= 0 && initial[perm[cells[j]]] !== c) {
          mm++;
          if (mm >= bestMismatch) break;
        }
      }
      if (mm < bestMismatch) {
        bestMismatch = mm;
        bestIndex = o;
        if (mm === 0) break;
      }
    }
    if (bestIndex < 0 || bestMismatch > tol) {
      result.mismatch = Number.isFinite(bestMismatch) ? bestMismatch : this.mismatchCount();
      return result;
    }
    const chosen = orientations[bestIndex];
    const applied: string[] = [];
    for (const mv of chosen.alg) {
      if (this.applyMove(mv)) applied.push(mv);
    }
    const tokens: MoveToken[] = emit
      ? applied.map((move) => ({ move, t: Math.round(now), confidence: 0.9 }))
      : [];
    if (emit && tokens.length) this.moves.push(...tokens);
    result.ok = true;
    result.rotation = applied;
    result.moves = tokens;
    result.mismatch = bestMismatch;
    return result;
  }

  /** One-click correction of a facelet in the authoritative state. */
  correctCell(face: FaceLetter, index: number, color: number, now = 0): boolean {
    const size = this.n * this.n;
    if (index < 0 || index >= size || color < 0 || color > 5) return false;
    this.state.f[FACE_INDEX[face] * size + index] = color;
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames = 0;
    if (this.phase === "PAUSED_RESYNC") {
      this.phase = "TRACKING";
      this.reason = "none";
      this.lastAcceptedAt = now - this.cooldownMs;
    }
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* Observation helpers                                               */
  /* ---------------------------------------------------------------- */

  private minKnownCells(): number {
    const total = this.cells.length;
    const unknownSlack = Math.min(total, Math.max(3, Math.floor(total * (1 - this.minKnown))));
    return total - unknownSlack;
  }

  /** Loads the observation into `this.obs` (unknown = -1). Returns mean confidence of known cells. */
  private readObserved(observed: Partial<Record<FaceLetter, CellRead[]>>): number {
    const size = this.n * this.n;
    let k = 0;
    let confSum = 0;
    let known = 0;
    for (const face of this.faces) {
      const obs = observed[face];
      for (let i = 0; i < size; i++, k++) {
        const cell = obs ? obs[i] : undefined;
        if (!cell || cell.color === undefined || cell.color < 0 || cell.color > 5) {
          this.obs[k] = -1;
          continue;
        }
        this.obs[k] = cell.color;
        known++;
        confSum += Math.max(0, Math.min(1, cell.confidence));
      }
    }
    return known ? confSum / known : 0;
  }

  private countKnown(): number {
    let n = 0;
    for (let j = 0; j < this.obs.length; j++) if (this.obs[j] >= 0) n++;
    return n;
  }

  private mismatchCount(): number {
    const f = this.state.f;
    const obs = this.obs;
    const cells = this.cells;
    let mm = 0;
    for (let j = 0; j < obs.length; j++) if (obs[j] >= 0 && f[cells[j]] !== obs[j]) mm++;
    return mm;
  }

  private score(src: Int32Array, cutoff: number): number {
    const f = this.state.f;
    const obs = this.obs;
    let mm = 0;
    for (let j = 0; j < obs.length; j++) {
      const o = obs[j];
      if (o >= 0 && f[src[j]] !== o) {
        mm++;
        if (mm >= cutoff) break;
      }
    }
    return mm;
  }

  private scoreTriple(permA: Int32Array, permB: Int32Array, permC: Int32Array, cutoff: number): number {
    const f = this.state.f;
    const obs = this.obs;
    const cells = this.cells;
    let mm = 0;
    for (let j = 0; j < obs.length; j++) {
      const o = obs[j];
      if (o >= 0 && f[permA[permB[permC[cells[j]]]]] !== o) {
        mm++;
        if (mm >= cutoff) break;
      }
    }
    return mm;
  }

  private applyMove(mv: string): boolean {
    const pm = parseMove(mv, this.n);
    if (!pm) return false;
    const perm = pm.kind === "rotation" ? rotationPermutation(this.n, mv, pm) : permutationForMove(this.n, mv, pm);
    if (!perm) return false;
    const old = this.state.f.slice();
    for (let dest = 0; dest < perm.length; dest++) this.state.f[dest] = old[perm[dest]];
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* Frame processing                                                  */
  /* ---------------------------------------------------------------- */

  process(observed: Partial<Record<FaceLetter, CellRead[]>>, now: number): TrackerStep {
    const total = this.cells.length;
    const meanConf = this.readObserved(observed);
    const known = this.countKnown();
    const solvedNow = () => this.state.isSolved();
    const base = (phase: TrackerPhase, extra: Partial<TrackerStep> = {}): TrackerStep => ({
      phase,
      moves: [],
      lost: phase === "PAUSED_RESYNC",
      matched: false,
      mismatch: this.mismatchCount(),
      known,
      confidence: meanConf,
      solved: solvedNow(),
      reason: this.reason,
      ...extra,
    });

    if (this.phase === "PAUSED_RESYNC") {
      return base("PAUSED_RESYNC");
    }
    // Unreadable / low-confidence frames never mutate the state and never count as lost.
    if (known < this.minKnownCells() || meanConf < this.minConfidence) {
      return base("LOW_CONFIDENCE", { confidence: meanConf });
    }
    const mismatches = this.mismatchCount();
    if (mismatches === 0) {
      this.lostFrames = 0;
      this.lastKey = null;
      this.stable = 0;
      if (this.phase !== "TRACKING") {
        this.phase = "TRACKING";
        this.reason = "none";
      }
      return base("TRACKING", { matched: true });
    }

    const tol = this.effectiveTolerance();
    const count = this.moveNames.length;
    let bestScore = Infinity;
    let bestAlg: string[] | null = null;
    let depth = 1;
    for (let c = 0; c < count; c++) {
      const score = this.score(this.singleSrc[c], bestScore);
      if (score < bestScore) {
        bestScore = score;
        bestAlg = [this.moveNames[c]];
        if (bestScore === 0) break;
      }
    }
    if (bestScore > tol && this.maxDepth >= 2) {
      depth = 2;
      search: for (let a = 0; a < count; a++) {
        const row = a * count;
        for (let b = 0; b < count; b++) {
          const score = this.score(this.pairSrc[row + b], bestScore);
          if (score < bestScore) {
            bestScore = score;
            bestAlg = [this.moveNames[a], this.moveNames[b]];
            if (bestScore === 0) break search;
          }
        }
      }
    }
    if (bestScore > tol && this.maxDepth >= 3) {
      search3: for (let a = 0; a < this.faceCount; a++) {
        const permA = this.perms[a];
        for (let b = 0; b < this.faceCount; b++) {
          const permB = this.perms[b];
          for (let c = 0; c < this.faceCount; c++) {
            const score = this.scoreTriple(permA, permB, this.perms[c], bestScore);
            if (score < bestScore) {
              bestScore = score;
              bestAlg = [this.moveNames[a], this.moveNames[b], this.moveNames[c]];
              depth = 3;
              if (bestScore === 0) break search3;
            }
          }
        }
      }
    }

    const minGain = depth === 3 ? Math.max(3, this.n) : Math.max(2, this.n - 1);
    const explained = bestAlg !== null && bestScore <= tol && mismatches - bestScore >= minGain;

    if (explained && bestAlg) {
      const key = bestAlg.join(" ");
      if (key === this.lastKey) this.stable++;
      else {
        this.lastKey = key;
        this.stable = 1;
      }
      const estimate = Math.round(Math.max(0, Math.min(1, 1 - bestScore / Math.max(1, known))) * 100) / 100;
      // Hysteresis + cooldown: the turn must persist across sampled frames and respect the
      // minimum time between real turns before anything is applied or published.
      if (this.stable >= this.hysteresis && now - this.lastAcceptedAt >= this.cooldownMs) {
        const accepted: MoveToken[] = [];
        for (const mv of bestAlg) {
          if (!this.applyMove(mv)) continue;
          accepted.push({ move: mv, t: Math.round(now), confidence: estimate });
        }
        if (accepted.length > 0) {
          this.moves.push(...accepted);
          this.lastAcceptedAt = now;
          this.lastKey = null;
          this.stable = 0;
          this.lostFrames = 0;
          this.phase = "TRACKING";
          this.reason = "none";
          return base("TRACKING", {
            moves: accepted,
            matched: true,
            mismatch: bestScore,
            confidence: estimate,
            best: bestScore,
          });
        }
      }
      return base("TRACKING", {
        mismatch: mismatches,
        confidence: estimate,
        best: bestScore,
        candidate: bestAlg,
      });
    }

    // Within tolerance: still the tracked state, just noisy stickers.
    if (mismatches <= tol) {
      this.lostFrames = 0;
      this.lastKey = null;
      this.stable = 0;
      this.phase = "TRACKING";
      this.reason = "none";
      return base("TRACKING", { matched: true, best: Number.isFinite(bestScore) ? bestScore : undefined });
    }

    // Unexplained change: camera cut, reorientation, occluded or wrongly held cube.
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames++;
    if (this.lostFrames >= this.lostAfter) {
      this.phase = "PAUSED_RESYNC";
      this.reason = "lost";
      return base("PAUSED_RESYNC", { best: Number.isFinite(bestScore) ? bestScore : undefined });
    }
    return base("TRACKING", {
      best: Number.isFinite(bestScore) ? bestScore : undefined,
      candidate: undefined,
    });
  }
}

/** Convenience: default live faces on the phone guide (U, F, R). */
export const LIVE_TRACK_FACES: FaceLetter[] = ["U", "F", "R"];

/** The default guide quads only expose these three faces; exported for callers building trackers. */
export type LiveTrackerFaces = CalibrationFace["face"][];
