import type { CalibrationFace, MoveToken } from "../../shared/types";
import {
  DOUBTFUL_CONFIDENCE,
  analyzeFaces,
  presenceSample,
  readoutCells,
  type CellRead,
  type ColorProfile,
  type FrameReadout,
  type Illumination,
  type Lab,
} from "./color";
import { PresenceGate, type PresenceState, type PresenceTuning } from "./presence";
import {
  CubeTracker,
  type PauseReason,
  type TrackerOptions,
  type TrackerPhase,
  type TrackerStep,
} from "./cubeTracker";
import {
  CubeScanSession,
  SCAN_ORDER,
  buildCubePayload,
  decodeFacelets,
  type CubeScanPayload,
  type FaceAddResult,
} from "./cubeScan";
import { FACE_INDEX, FACES, type FaceLetter } from "./cubeState";
import type { Quad } from "./vision";

/**
 * Live cube pipeline used by the phone camera.
 *
 * One call per sampled frame:
 *   1. CIELAB colour readout with exposure/white-balance compensation and glare masking;
 *   2. presence gate with debounce (NO_CUBE / LOW_CONFIDENCE never paint nor mutate);
 *   3. either live turn tracking (`CubeTracker`) or the optional 6-face scan session.
 *
 * The class is framework-free so every rule is unit-testable with synthetic ImageData frames.
 */

export type LiveSurfaceState =
  | "no_cube"
  | "low_confidence"
  | "paused_resync"
  | "tracking"
  | "scanning"
  | "scan_ready"
  | "scan_invalid";

export interface LiveCubeOptions {
  n: number;
  /** Faces visible on the live guide (tracked during a solve). */
  faces: FaceLetter[];
  scramble: string;
  profile: ColorProfile;
  tracker?: TrackerOptions;
  presence?: PresenceTuning;
  now?: () => number;
}

export interface LiveFrameInput {
  image: ImageData;
  /** Guide faces (U/F/R quads) for tracking mode. */
  faces: CalibrationFace[];
  /** Timestamp (ms). */
  now: number;
  /** Single square quad (normalised 0..1) used while scanning faces one by one. */
  scanQuad?: Quad;
}

export interface LiveFrameResult {
  presence: PresenceState;
  /** Presence quality score 0..1. */
  confidence: number;
  /** Mean classification confidence of the locked readout (0..1). */
  readConfidence: number;
  /** Surface state shared with the computer. */
  state: LiveSurfaceState;
  trackerPhase: TrackerPhase;
  /** Locked readout; null when presence is not LOCKED (do not paint). */
  readout: FrameReadout | null;
  /** Cells for the overlay (colour digits, -1 unknown); null when not locked. */
  paint: Partial<Record<FaceLetter, number[]>> | null;
  /** Doubtful cells of the readout (colour + confidence). */
  cells: Partial<Record<FaceLetter, CellRead[]>> | null;
  step: TrackerStep | null;
  /** Accepted moves (face turns and/or whole-cube rotations) of this frame. */
  moves: MoveToken[];
  /** True when the tracker state changed (move, rotation or correction). */
  stateChanged: boolean;
  solved: boolean;
  /** Scan mode: face being read and fusion outcome of this frame. */
  scanTarget: FaceLetter | null;
  scanAdded: FaceAddResult | null;
  /** Scan mode: faces already captured. */
  scanDone: FaceLetter[];
  /** Extra diagnostics for the UI. */
  message: string;
  payload: CubeScanPayload;
}

function emptyPayload(n: number, source: "scan" | "tracker"): CubeScanPayload {
  return {
    source,
    n,
    s: "x".repeat(6 * n * n),
    c: [0, 0, 0, 0, 0, 0],
    d: Array.from({ length: 6 * n * n }, (_, i) => i),
    complete: false,
    valid: false,
    summary: "",
    errors: [],
  };
}

export class LiveCubeSession {
  readonly n: number;
  readonly faces: FaceLetter[];
  readonly tracker: CubeTracker;
  readonly presence: PresenceGate;
  readonly scan: CubeScanSession;
  profile: ColorProfile;
  /** Scan order for the optional 6-face scan. */
  scanOrder: FaceLetter[] = SCAN_ORDER.slice();
  /** Confidence per facelet (6·n²), maintained from the latest locked readout. */
  private conf: number[];
  /** Scan mode: a single face can legitimately show one colour only, so diversity is not required. */
  private readonly scanGate: PresenceGate;
  /** Scan mode: latest white-anchored illumination reused when a face has no white sticker. */
  private scanIllumination: Illumination | null = null;
  /** Scan mode: explicit face chosen by the user (overrides centre-colour auto-detection). */
  private scanOverride: FaceLetter | null = null;
  private scanTarget: FaceLetter | null = null;
  private scanActive = false;
  private needsAlign = true;
  private alignFails = 0;
  private lastPresence: PresenceState = "NO_CUBE";
  private lastConfidence = 0;
  private lastReadConf = 0;
  private lastMessage = "";
  private lastStateChanged = false;
  private lastStep: TrackerStep | null = null;
  private lastRaw: FrameReadout | null = null;
  /** Optional callback fired for locked readouts (also while still aligning). */
  onReadout?: (readout: FrameReadout, now: number) => void;

  constructor(opts: LiveCubeOptions) {
    this.n = opts.n;
    this.faces = opts.faces.slice();
    this.profile = opts.profile;
    this.tracker = new CubeTracker(opts.n, this.faces, opts.scramble, opts.tracker);
    this.presence = new PresenceGate(opts.presence);
    // Scan mode photographs one face at a time: a monochrome face is expected and the
    // colour may sit far from the standard palette (different cube brand, white balance…).
    // The gate only checks that the square holds nine readable stickers; the scan editor
    // and validation catch any misread afterwards.
    this.scanGate = new PresenceGate({
      ...opts.presence,
      lockKnown: 0.66,
      lockConfidence: 0.2,
      lockDiversity: 1,
      lowKnown: 0.45,
      lowConfidence: 0.1,
      lockFrames: 2,
      lowFrames: 1,
    });
    this.scan = new CubeScanSession(opts.n);
    this.conf = new Array(6 * opts.n * opts.n).fill(0.8);
  }

  /** Replaces the colour profile (auto-calibration, fine tuning, preset). */
  setProfile(profile: ColorProfile): void {
    this.profile = profile;
  }

  /** Replaces the initial state (new scramble) and forgets alignment. */
  resetTracking(scramble: string): void {
    this.tracker.reset(scramble);
    this.needsAlign = true;
    this.alignFails = 0;
    this.lastMessage = "";
    this.lastStep = null;
    // Rotations must not be counted as face turns by the tracker; the initial state is the
    // canonical scramble and any orientation of the held cube is emitted as x/y/z moves.
    this.conf = new Array(6 * this.n * this.n).fill(0.8);
  }

  get mode(): "track" | "scan" {
    return this.scanActive ? "scan" : "track";
  }

  get scanning(): boolean {
    return this.scanActive;
  }

  get target(): FaceLetter | null {
    return this.scanActive ? this.scanTarget : null;
  }

  get aligning(): boolean {
    return !this.scanActive && this.needsAlign;
  }

  /** Latest diagnostic / status message produced by the session. */
  get message(): string {
    return this.lastMessage;
  }

  /**
   * Latest frame readout even when the presence gate is not LOCKED. Used only as a
   * fallback for one-tap auto-calibration (centres are read regardless of classification).
   */
  get rawReadout(): FrameReadout | null {
    return this.lastRaw;
  }

  get stateName(): LiveSurfaceState {
    if (this.scanActive) {
      if (!this.scan.complete()) return "scanning";
      return this.scan.validation().ok ? "scan_ready" : "scan_invalid";
    }
    if (this.tracker.phase === "PAUSED_RESYNC") return "paused_resync";
    if (this.lastPresence === "NO_CUBE") return "no_cube";
    if (this.lastPresence === "LOW_CONFIDENCE") return "low_confidence";
    if (this.needsAlign) return "low_confidence";
    return "tracking";
  }

  /** Current transport payload (scan session while scanning, tracker state otherwise). */
  payload(): CubeScanPayload {
    if (this.scanActive) {
      const p = this.scan.payload("scan", { target: this.scanTarget });
      const validation = this.scan.validation();
      return { ...p, complete: validation.complete, valid: validation.ok, summary: validation.summary, errors: validation.errors.slice(0, 4).map((e) => e.slice(0, 140)) };
    }
    const facelets = Array.from(this.tracker.state.f) as (number | null)[];
    const p = buildCubePayload(this.n, facelets, this.conf, {
      source: "tracker",
      scan: { done: this.scan.faces().join("") },
    });
    const payload: CubeScanPayload = {
      ...p,
      summary: this.lastMessage || p.summary,
      errors: this.needsAlign && this.alignFails > 0 ? ["El cubo no coincide con el scramble en ninguna orientación."] : p.errors,
    };
    return payload;
  }

  /* ------------------------------------------------------------------ */
  /* 6-face scan                                                         */
  /* ------------------------------------------------------------------ */

  startScan(): void {
    this.scanActive = true;
    this.scan.reset();
    this.scanGate.reset();
    this.scanIllumination = null;
    this.scanOverride = null;
    this.scanTarget = this.scanOrder[0] ?? "U";
    this.lastMessage = "";
  }

  cancelScan(): void {
    this.scanActive = false;
    this.scanTarget = null;
    this.scanOverride = null;
    this.lastMessage = "";
  }

  /**
   * Selects the face being scanned. With `null` the session clears any manual override and
   * lets the centre sticker of each frame decide which face is captured.
   */
  setScanTarget(face: FaceLetter | null): void {
    this.scanActive = true;
    if (face) {
      this.scanOverride = face;
      this.scanTarget = face;
    } else {
      this.scanOverride = null;
      this.scanTarget = this.scan.nextMissing();
    }
  }

  /** Validates the finished scan and adopts it as the tracker state when legal. */
  applyScan(): { ok: boolean; summary: string; moves: MoveToken[] } {
    const validation = this.scan.validation();
    if (!validation.ok) {
      this.lastMessage = validation.summary;
      return { ok: false, summary: validation.summary, moves: [] };
    }
    const state = this.scan.state();
    if (!state) {
      const msg = "El escaneo está incompleto: faltan pegatinas.";
      this.lastMessage = msg;
      return { ok: false, summary: msg, moves: [] };
    }
    // Scan faces are read in a fixed orientation relative to the camera (face upright), so
    // the validated state already matches the canonical scheme.
    this.tracker.reset(state);
    const size = this.n * this.n;
    for (let f = 0; f < 6; f++) {
      for (let i = 0; i < size; i++) this.conf[f * size + i] = this.scan.cellConfidence()[f * size + i] ?? 0.9;
    }
    this.needsAlign = false;
    this.alignFails = 0;
    this.scanActive = false;
    this.scanTarget = null;
    this.scanOverride = null;
    this.lastMessage = "Estado del cubo cargado desde el escaneo de 6 caras.";
    return { ok: true, summary: this.lastMessage, moves: [] };
  }

  /* ------------------------------------------------------------------ */
  /* Corrections                                                         */
  /* ------------------------------------------------------------------ */

  /**
   * One-click correction of a doubtful facelet. In scan mode it edits the scan session
   * (and re-validates); in tracking mode it edits the authoritative tracker state.
   */
  correctCell(face: FaceLetter, index: number, color: number, now = 0): boolean {
    const size = this.n * this.n;
    if (index < 0 || index >= size || color < 0 || color > 5) return false;
    if (this.scanActive) {
      this.scan.correct(face, index, color);
      if (this.scanTarget && this.scan.has(this.scanTarget)) {
        // Keep the target on the first face that still needs attention.
        this.scanTarget = this.scan.nextMissing() ?? this.scanTarget;
      }
      this.lastMessage = this.scan.validation().summary;
      return true;
    }
    const ok = this.tracker.correctCell(face, index, color, now);
    if (ok) {
      this.conf[FACE_INDEX[face] * size + index] = 1;
      this.needsAlign = false;
      this.lastMessage = "Pegatina corregida a mano.";
    }
    return ok;
  }

  /** Loads a full facelets string (54 chars) into the tracker state (manual editor). */
  setFacelets(encoded: string, now = 0): boolean {
    const facelets = decodeFacelets(encoded, this.n);
    if (facelets.some((c) => c === null)) return false;
    const size = this.n * this.n;
    for (let i = 0; i < facelets.length; i++) {
      this.tracker.state.f[i] = facelets[i] as number;
      this.conf[i] = Math.max(this.conf[i] ?? 0, 0.95);
    }
    this.tracker.pause("none");
    this.tracker.resume();
    this.needsAlign = false;
    this.alignFails = 0;
    this.lastMessage = "Estado editado a mano.";
    void now;
    void size;
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Pause / resume / resync                                             */
  /* ------------------------------------------------------------------ */

  pause(reason: PauseReason = "user"): void {
    this.tracker.pause(reason);
    this.lastMessage = reason === "user" ? "Seguimiento en pausa: el último estado válido se conserva." : this.tracker.phase === "PAUSED_RESYNC" ? "Seguimiento perdido: reorienta el cubo o pulsa Resync." : "";
  }

  /** Blind resume, or resync against the latest locked readout when available. */
  resume(now: number, observed?: Partial<Record<FaceLetter, CellRead[]>> | null, reason: PauseReason = "user"): boolean {
    if (reason === "user" && !observed) {
      this.tracker.resume();
      this.lastMessage = "Seguimiento reanudado con el último estado válido.";
      return true;
    }
    if (!observed) {
      // Resync without a readable cube never blindly resumes: the saved state stays safe.
      this.lastMessage = "Resync sin lectura fiable: mantén el cubo quieto en el cuadrado.";
      return false;
    }
    const res = this.tracker.resync(observed, now);
    if (res.ok) {
      this.needsAlign = false;
      this.alignFails = 0;
      this.lastMessage = res.moves.length ? `Resync correcto tras reorientar el cubo (${res.moves.map((m) => m.move).join(" ")}).` : "Resync correcto: el cubo coincide con el estado guardado.";
    } else {
      this.lastMessage = observed ? "Resync fallido: el cubo no coincide con el estado guardado. Reorienta o pulsa Reiniciar." : "Resync sin lectura fiable: mantén el cubo quieto en el cuadrado.";
    }
    return res.ok;
  }

  /**
   * Re-aligns the tracker state with a fresh `now` timestamp after a user correction or
   * profile change so hysteresis starts clean.
   */
  rearm(): void {
    this.alignFails = 0;
    this.presence.reset();
    this.lastPresence = "NO_CUBE";
  }

  /* ------------------------------------------------------------------ */
  /* Per-frame processing                                                */
  /* ------------------------------------------------------------------ */

  process(input: LiveFrameInput): LiveFrameResult {
    const { image, now } = input;
    const n = this.n;
    const scan = this.scanActive;
    let readout: FrameReadout | null = null;

    if (scan) {
      const quad = input.scanQuad;
      if (quad) {
        const label = this.scanOverride ?? this.scanTarget ?? this.scan.nextMissing() ?? this.scanOrder[0] ?? "U";
        const guide: CalibrationFace = { face: label, quad: quad as [number, number][] };
        // In scan mode only the square is sampled; guide faces are ignored. When the face
        // has no white sticker, reuse the white-anchored gains from previous faces.
        readout = analyzeFaces(image, [guide], n, this.profile, undefined, this.scanIllumination);
      }
    } else {
      readout = analyzeFaces(image, input.faces, n, this.profile);
    }

    if (!readout) {
      // Scan mode without a quad: nothing to read, presence stays as is.
      return this.result({ readout: null, paint: null, cells: null, step: null, moves: [], scanAdded: null, stateChanged: false });
    }
    this.lastRaw = readout;

    const gate = (scan ? this.scanGate : this.presence).update(presenceSample(readout));
    this.lastPresence = gate.state;
    this.lastConfidence = gate.confidence;
    this.lastReadConf = readout.confidence;
    if (scan && readout.illumination.anchor === "white") this.scanIllumination = readout.illumination;

    if (gate.state !== "LOCKED") {
      // Not locked: never paint, never mutate. The tracker still receives an empty
      // observation so it reports LOW_CONFIDENCE without counting lost frames.
      const step = scan ? null : this.tracker.process({}, now);
      this.lastStep = step;
      return this.result({ readout: null, paint: null, cells: null, step, moves: [], scanAdded: null, stateChanged: false });
    }

    if (this.onReadout) this.onReadout(readout, now);

    if (scan) {
      const observed = readout.faces[0]?.cells ?? [];
      const mid = Math.floor(n / 2) * n + Math.floor(n / 2);
      const center = observed[mid];
      // On a valid cube the centre sticker is always that face's colour: it identifies the
      // face shown to the camera without asking the user to recalibrate face by face.
      const centerFace = center && center.color >= 0 && center.color <= 5 ? FACES[center.color] : null;
      const face: FaceLetter = this.scanOverride ?? centerFace ?? this.scanTarget ?? this.scan.nextMissing() ?? "U";
      const cells: Partial<Record<FaceLetter, CellRead[]>> = { [face]: observed };
      const paint: Partial<Record<FaceLetter, number[]>> = { [face]: observed.map((c) => c.color) };
      let added: FaceAddResult | null = null;
      // Once all six faces are stored, only an explicit re-scan target can replace one.
      if (!this.scan.complete() || this.scanOverride) {
        added = this.scan.addFace({ face, cells: observed, at: now });
        if (added.accepted && added.reason !== "kept") {
          this.scanOverride = null;
          this.scanTarget = this.scan.nextMissing();
        }
      }
      const missing = this.scan.nextMissing();
      this.lastMessage = this.scan.complete()
        ? this.scan.validation().summary
        : added && added.accepted && added.reason !== "kept"
          ? `Cara ${face} guardada. Gira el cubo y muestra la siguiente cara${missing ? ` (${missing})` : ""}.`
          : `Leyendo cara ${this.scanOverride ?? centerFace ?? missing ?? face}: ${observed.filter((c) => c.color >= 0).length}/${n * n} pegatinas.`;
      return this.result({
        readout,
        paint,
        cells,
        step: null,
        moves: [],
        scanAdded: added,
        stateChanged: Boolean(added && added.accepted && added.reason !== "kept"),
      });
    }

    if (this.tracker.phase === "PAUSED_RESYNC") {
      // Paused (manual or lost): keep the last valid state untouched and do not paint or
      // re-align. Only an explicit resume/resync leaves this state.
      const paused = this.tracker.process({}, now);
      this.lastStep = paused;
      return this.result({ readout, paint: null, cells: null, step: paused, moves: [], scanAdded: null, stateChanged: false });
    }

    const cells = readoutCells(readout);
    const paint: Partial<Record<FaceLetter, number[]>> = {};
    for (const face of Object.keys(cells) as FaceLetter[]) {
      paint[face] = (cells[face] ?? []).map((c) => c.color);
    }

    // ---- tracking mode ----
    const size = n * n;
    for (const face of this.faces) {
      const list = cells[face];
      if (!list) continue;
      const base = FACE_INDEX[face] * size;
      for (let i = 0; i < size; i++) this.conf[base + i] = list[i]?.confidence ?? 0;
    }

    let moves: MoveToken[] = [];
    let stateChanged = false;
    let step: TrackerStep | null = null;

    if (this.needsAlign) {
      const oriented = this.tracker.autoOrient(cells, now);
      if (oriented.ok) {
        this.needsAlign = false;
        this.alignFails = 0;
        moves = oriented.moves;
        stateChanged = moves.length > 0;
        this.lastMessage = moves.length
          ? `Orientación alineada (${moves.map((m) => m.move).join(" ")}). Sigue girando el cubo con normalidad.`
          : "Cubo alineado con el scramble. Gira con normalidad: cada giro se envía al ordenador.";
      } else {
        this.alignFails++;
        this.lastMessage =
          this.alignFails >= 12
            ? "El cubo no coincide con el scramble en ninguna orientación. Comprueba que está mezclado así, escanea 6 caras o pulsa Reiniciar seguimiento."
            : "Alineando el cubo con el scramble… mantén las caras U, F y R visibles.";
        const empty = this.tracker.process({}, now);
        this.lastStep = empty;
        return this.result({ readout, paint, cells, step: empty, moves: [], scanAdded: null, stateChanged: false });
      }
    }

    step = this.tracker.process(cells, now);
    this.lastStep = step;
    if (step.moves.length > 0) {
      moves = step.moves;
      stateChanged = true;
      // Noise baseline: a steady small residual while still widens tolerance slightly.
      if (step.mismatch > 0 && step.best !== undefined) this.tracker.setNoiseBaseline(step.best);
      else if (step.mismatch === 0) this.tracker.setNoiseBaseline(0);
    }
    if (step.confidence !== undefined && step.moves.length === 0 && step.candidate === undefined) {
      this.lastReadConf = Math.max(0, Math.min(1, step.mismatch === 0 ? Math.max(readout.confidence, 0.8) : 1 - Math.min(1, step.mismatch / Math.max(1, step.known))));
    }
    if (step.phase === "PAUSED_RESYNC") {
      // The tracker just lost the cube: keep the state, pause and explain how to recover.
      this.lastMessage = "Seguimiento perdido: reorienta el cubo o pulsa Resync.";
    }
    return this.result({ readout, paint, cells, step, moves, scanAdded: null, stateChanged });
  }

  private result(args: {
    readout: FrameReadout | null;
    paint: Partial<Record<FaceLetter, number[]>> | null;
    cells: Partial<Record<FaceLetter, CellRead[]>> | null;
    step: TrackerStep | null;
    moves: MoveToken[];
    scanAdded: FaceAddResult | null;
    stateChanged: boolean;
  }): LiveFrameResult {
    const solved = !this.scanActive && this.tracker.state.isSolved() && !this.needsAlign;
    return {
      presence: this.lastPresence,
      confidence: this.lastConfidence,
      readConfidence: this.lastReadConf,
      state: this.stateName,
      trackerPhase: this.tracker.phase,
      readout: args.readout,
      paint: args.paint,
      cells: args.cells,
      step: args.step,
      moves: args.moves,
      stateChanged: args.stateChanged,
      solved,
      scanTarget: this.scanActive ? this.scanTarget : null,
      scanAdded: args.scanAdded,
      scanDone: this.scanActive ? this.scan.faces() : [],
      message: this.lastMessage,
      payload: this.payload(),
    };
  }

  /** Whether a cell of the current overlay is doubtful (needs a one-click fix). */
  static doubtful(cell: CellRead | undefined): boolean {
    return !cell || cell.color < 0 || cell.confidence < DOUBTFUL_CONFIDENCE;
  }
}

/** Square scan guide centered in the frame (normalised coordinates for a given aspect). */
export function scanSquareQuad(aspect: number, size = 0.62): Quad {
  const halfW = size / 2;
  const halfH = Math.min(0.46, (size * aspect) / 2);
  return [
    [0.5 - halfW, 0.5 - halfH],
    [0.5 + halfW, 0.5 - halfH],
    [0.5 + halfW, 0.5 + halfH],
    [0.5 - halfW, 0.5 + halfH],
  ];
}

export { emptyPayload };
export type { TrackerPhase, Lab };
