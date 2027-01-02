/**
 * Cube presence gate.
 *
 * Decides, with debounce, whether a frame shows a believable cube in the guide:
 * - NO_CUBE: not enough sticker-like, readable cells (empty desk, hand, background…);
 * - LOW_CONFIDENCE: something is there, but glare/blur/mixed colours make the read unreliable;
 * - LOCKED: several consecutive good frames → classification may paint and feed the tracker.
 *
 * Only LOCKED frames are allowed to paint stickers or mutate the cube state. Leaving LOCKED
 * requires several consecutive bad frames (hysteresis), so a single dropped frame or a quick
 * hand pass never flickers the overlay or pauses tracking.
 */

export type PresenceState = "NO_CUBE" | "LOW_CONFIDENCE" | "LOCKED";

export interface PresenceSample {
  known: number;
  total: number;
  /** Mean confidence of the known cells (0..1). */
  confidence: number;
  /** Number of distinct colours read (0..6). */
  diversity: number;
  /** Optional mean glare ratio (0..1), used for diagnostics only. */
  glare?: number;
}

export interface PresenceTuning {
  /** Minimum known-cell ratio for a good (LOCKED-worthy) frame. */
  lockKnown?: number;
  /** Minimum mean confidence for a good frame. */
  lockConfidence?: number;
  /** Minimum distinct colours for a good frame. */
  lockDiversity?: number;
  /** Minimum known-cell ratio for a medium (LOW_CONFIDENCE) frame. */
  lowKnown?: number;
  /** Minimum mean confidence for a medium frame. */
  lowConfidence?: number;
  /** Consecutive good frames required to enter LOCKED. */
  lockFrames?: number;
  /** Consecutive medium frames required to enter LOW_CONFIDENCE. */
  lowFrames?: number;
  /** Consecutive bad frames required to leave LOCKED. */
  loseFrames?: number;
}

export interface PresenceUpdate {
  state: PresenceState;
  confidence: number;
  changed: boolean;
  /** True only in LOCKED: callers must not paint or mutate the cube otherwise. */
  shouldPaint: boolean;
  streak: number;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

export class PresenceGate {
  state: PresenceState = "NO_CUBE";
  confidence = 0;
  private streak = 0;
  private readonly lockKnown: number;
  private readonly lockConfidence: number;
  private readonly lockDiversity: number;
  private readonly lowKnown: number;
  private readonly lowConfidence: number;
  private readonly lockFrames: number;
  private readonly lowFrames: number;
  private readonly loseFrames: number;

  constructor(tuning: PresenceTuning = {}) {
    this.lockKnown = tuning.lockKnown ?? 0.62;
    this.lockConfidence = tuning.lockConfidence ?? 0.56;
    this.lockDiversity = tuning.lockDiversity ?? 2;
    this.lowKnown = tuning.lowKnown ?? 0.4;
    this.lowConfidence = tuning.lowConfidence ?? 0.34;
    this.lockFrames = Math.max(1, tuning.lockFrames ?? 3);
    this.lowFrames = Math.max(1, tuning.lowFrames ?? 2);
    this.loseFrames = Math.max(1, tuning.loseFrames ?? 4);
  }

  reset(): void {
    this.state = "NO_CUBE";
    this.confidence = 0;
    this.streak = 0;
  }

  /** 0..1 quality of a frame (known ratio × confidence × diversity). */
  static score(sample: PresenceSample): number {
    const total = Math.max(1, sample.total);
    const knownRatio = clamp01(sample.known / total);
    const conf = clamp01(sample.confidence);
    const diversity = Math.min(1, Math.max(0, sample.diversity) / 3);
    return clamp01(knownRatio * Math.min(1, conf / 0.7) * (0.4 + 0.6 * diversity));
  }

  update(sample: PresenceSample): PresenceUpdate {
    const total = Math.max(1, sample.total);
    const knownRatio = clamp01(sample.known / total);
    const conf = clamp01(sample.confidence);
    const good =
      knownRatio >= this.lockKnown && conf >= this.lockConfidence && sample.diversity >= this.lockDiversity;
    const medium = knownRatio >= this.lowKnown && conf >= this.lowConfidence && sample.diversity >= 1;
    const prev = this.state;
    this.confidence = PresenceGate.score(sample);

    if (this.state === "LOCKED") {
      if (good) {
        this.streak = 0;
      } else {
        this.streak++;
        if (this.streak >= this.loseFrames) {
          this.state = medium ? "LOW_CONFIDENCE" : "NO_CUBE";
          this.streak = 0;
        }
      }
    } else if (good) {
      this.streak++;
      if (this.streak >= this.lockFrames) {
        this.state = "LOCKED";
        this.streak = 0;
      }
    } else if (medium) {
      if (this.state === "LOW_CONFIDENCE") {
        this.streak = 0;
      } else {
        this.streak++;
        if (this.streak >= this.lowFrames) {
          this.state = "LOW_CONFIDENCE";
          this.streak = 0;
        }
      }
    } else if (this.state === "LOW_CONFIDENCE") {
      this.streak++;
      if (this.streak >= this.lowFrames) {
        this.state = "NO_CUBE";
        this.streak = 0;
      }
    } else {
      this.streak = 0;
    }

    return {
      state: this.state,
      confidence: this.confidence,
      changed: this.state !== prev,
      shouldPaint: this.state === "LOCKED",
      streak: this.streak,
    };
  }
}

/** Human readable label + tone for a presence state (shared by phone and computer UI). */
export function presenceLabel(state: PresenceState): { label: string; tone: "on" | "warn" | "off" } {
  if (state === "LOCKED") return { label: "Lock", tone: "on" };
  if (state === "LOW_CONFIDENCE") return { label: "Baja confianza", tone: "warn" };
  return { label: "Sin cubo", tone: "off" };
}
