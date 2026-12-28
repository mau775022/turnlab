import type { CalibrationFace, Face, MoveToken } from "../../shared/types";
import { CubeState, FACE_RGB, FACE_INDEX } from "./cubeState";
import { applyAlgToSolved } from "./cubeState";
import { tokenizeAlg } from "./notation";

/**
 * Beta video move tracker.
 *
 * The user marks three visible faces of a 2x2/3x3 cube in the video. For every sampled
 * frame we read the 3×3 (or 2×2) sticker colours, compare them with the cube state we are
 * tracking from the scramble, and look for the single (or pair of) face turn(s) that
 * explain the new colours. It only sees calibrated faces, so turns on hidden faces and
 * camera cuts cannot be detected: the UI reports those as "lost" for manual correction.
 */

export type RGB = [number, number, number];
export type Quad = [number, number][];

export function bilinear(quad: Quad, u: number, v: number): [number, number] {
  const [p0, p1, p2, p3] = quad;
  const topX = p0[0] + (p1[0] - p0[0]) * u;
  const topY = p0[1] + (p1[1] - p0[1]) * u;
  const botX = p3[0] + (p2[0] - p3[0]) * u;
  const botY = p3[1] + (p2[1] - p3[1]) * u;
  return [topX + (botX - topX) * v, topY + (botY - topY) * v];
}

/** Samples the average RGB of every cell of a face quad from an ImageData buffer. */
export function sampleFaceRGB(
  image: ImageData,
  quad: Quad,
  n: number,
): RGB[] {
  const w = image.width;
  const h = image.height;
  const data = image.data;
  const out: RGB[] = [];
  // Estimate cell size in pixels from the quad's average edge length.
  const edge = (a: [number, number], b: [number, number]) => Math.hypot((b[0] - a[0]) * w, (b[1] - a[1]) * h);
  const cellPx = (edge(quad[0], quad[1]) + edge(quad[3], quad[2])) / (2 * n);
  const radius = Math.max(1, Math.min(6, Math.floor(cellPx * 0.18)));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const u = (c + 0.5) / n;
      const v = (r + 0.5) / n;
      const [cx, cy] = bilinear(quad, u, v);
      const px = Math.round(cx * w);
      const py = Math.round(cy * h);
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const y = py + dy;
        if (y < 0 || y >= h) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const x = px + dx;
          if (x < 0 || x >= w) continue;
          const i = (y * w + x) * 4;
          sr += data[i];
          sg += data[i + 1];
          sb += data[i + 2];
          count++;
        }
      }
      out.push(count ? [sr / count, sg / count, sb / count] : [0, 0, 0]);
    }
  }
  return out;
}

export type FaceRawSamples = Partial<Record<Face, RGB[]>>;

export function sampleCalibrationRGB(
  image: ImageData,
  faces: CalibrationFace[],
  n: number,
): FaceRawSamples {
  const out: FaceRawSamples = {};
  for (const f of faces) {
    if (f.quad.length === 4) out[f.face] = sampleFaceRGB(image, f.quad, n);
  }
  return out;
}

/**
 * Builds a 6-colour palette adapted to the video's white balance, using the expected
 * scramble state and the first sampled frame as reference.
 */
export function calibratePalette(
  n: number,
  faces: CalibrationFace[],
  scrambledState: CubeState,
  raw: FaceRawSamples,
): RGB[] {
  const sums: number[][] = Array.from({ length: 6 }, () => [0, 0, 0, 0]);
  for (const f of faces) {
    const samples = raw[f.face];
    if (!samples) continue;
    const fi = FACE_INDEX[f.face];
    for (let i = 0; i < n * n; i++) {
      const expected = scrambledState.colorAt(fi, Math.floor(i / n), i % n);
      const rgb = samples[i];
      if (!rgb) continue;
      // Ignore near-black pixels (occluded / outside the cube).
      if (rgb[0] + rgb[1] + rgb[2] < 60) continue;
      sums[expected][0] += rgb[0];
      sums[expected][1] += rgb[1];
      sums[expected][2] += rgb[2];
      sums[expected][3] += 1;
    }
  }
  const palette: RGB[] = FACE_RGB.map((c) => [...c] as RGB);
  const present: number[] = [];
  for (let c = 0; c < 6; c++) {
    if (sums[c][3] > 0) {
      palette[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
      present.push(c);
    }
  }
  if (present.length === 0) return palette;
  // Estimate a per-channel gain from the colours that are visible, and apply it to
  // the colours that were not present in the first frame.
  const gain = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    let total = 0;
    for (const c of present) total += palette[c][ch] / Math.max(1, FACE_RGB[c][ch]);
    gain[ch] = Math.min(2.2, Math.max(0.35, total / present.length));
  }
  for (let c = 0; c < 6; c++) {
    if (!present.includes(c)) {
      palette[c] = [
        Math.min(255, FACE_RGB[c][0] * gain[0]),
        Math.min(255, FACE_RGB[c][1] * gain[1]),
        Math.min(255, FACE_RGB[c][2] * gain[2]),
      ];
    }
  }
  return palette;
}

export function classifyRGB(rgb: RGB, palette: RGB[]): number {
  if (rgb[0] + rgb[1] + rgb[2] < 45) return -1;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const d = (rgb[0] - p[0]) ** 2 + (rgb[1] - p[1]) ** 2 + (rgb[2] - p[2]) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  // Euclidean distance threshold: rejects fingers, shadows and background.
  return bestDist <= 110 * 110 ? best : -1;
}

export function classifyFaceSamples(raw: FaceRawSamples, palette: RGB[]): Partial<Record<Face, number[]>> {
  const out: Partial<Record<Face, number[]>> = {};
  for (const face of Object.keys(raw) as Face[]) {
    const samples = raw[face];
    if (samples) out[face] = samples.map((s) => classifyRGB(s, palette));
  }
  return out;
}

/**
 * Every face turn is a candidate, even turns of hidden faces: a U/F/R camera still
 * sees part of the stickers moved by D, L and B, so the observed colours identify them.
 */
const CANDIDATE_FACES = ["U", "R", "F", "D", "L", "B"] as const;

function expectedFaceLabels(state: CubeState, face: Face, n: number): number[] {
  return state.faceColors(FACE_INDEX[face]);
}

export interface TrackerOptions {
  /** Maximum sticker mismatches still accepted as a match (noise). */
  tolerance?: number;
  /** How many consecutive identical observations are required before accepting a change. */
  stableFrames?: number;
}

export interface TrackerStep {
  moves: MoveToken[];
  lost: boolean;
  matched: boolean;
  mismatch: number;
}

/**
 * Stateful tracker: feed it classified colour arrays for the calibrated faces.
 */
export class VisionTracker {
  readonly n: number;
  readonly faces: Face[];
  state: CubeState;
  moves: MoveToken[] = [];
  private lastKey: string | null = null;
  private stable = 0;
  private lostFrames = 0;
  lost = false;
  private tolerance: number;
  private stableFrames: number;
  constructor(n: number, faces: Face[], scramble: string, options: TrackerOptions = {}) {
    this.n = n;
    this.faces = faces;
    this.state = applyAlgToSolved(n, tokenizeAlg(scramble));
    this.tolerance = options.tolerance ?? (n === 2 ? 1 : 2);
    this.stableFrames = options.stableFrames ?? 2;
  }

  reset(scramble: string) {
    this.state = applyAlgToSolved(this.n, tokenizeAlg(scramble));
    this.moves = [];
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames = 0;
    this.lost = false;
  }

  private mismatch(observed: Partial<Record<Face, number[]>>, state: CubeState): { mismatches: number; known: number } {
    let mismatches = 0;
    let known = 0;
    const size = this.n * this.n;
    for (const face of this.faces) {
      const obs = observed[face];
      if (!obs) continue;
      const expected = expectedFaceLabels(state, face, this.n);
      for (let i = 0; i < size; i++) {
        if (obs[i] === undefined || obs[i] < 0) continue;
        known++;
        if (obs[i] !== expected[i]) mismatches++;
      }
    }
    return { mismatches, known };
  }

  private observedKey(observed: Partial<Record<Face, number[]>>): string {
    return this.faces.map((f) => (observed[f] || []).map((c) => (c < 0 ? "?" : c)).join("")).join("|");
  }

  private candidates(): string[] {
    const list: string[] = [];
    for (const face of CANDIDATE_FACES) {
      list.push(face, `${face}'`, `${face}2`);
    }
    return list;
  }

  /** Processes one sampled frame. Returns accepted moves (0, 1 or 2) and diagnostics. */
  process(observed: Partial<Record<Face, number[]>>, timeMs: number): TrackerStep {
    const totalCells = this.faces.length * this.n * this.n;
    const current = this.mismatch(observed, this.state);
    // If more than ~25% of stickers are unknown, the cube is occluded: skip the frame.
    if (current.known < totalCells - Math.max(2, Math.floor(totalCells * 0.25))) {
      return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches };
    }
    if (current.mismatches <= this.tolerance) {
      // Matches the tracked state.
      this.lost = false;
      this.lostFrames = 0;
      this.lastKey = null;
      this.stable = 0;
      return { moves: [], lost: false, matched: true, mismatch: current.mismatches };
    }

    const key = this.observedKey(observed);
    if (key === this.lastKey) this.stable++;
    else {
      this.lastKey = key;
      this.stable = 1;
    }

    if (this.stable < this.stableFrames) {
      return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches };
    }

    const cands = this.candidates();
    // Depth 1.
    let bestScore = Infinity;
    let bestAlg: string[] | null = null;
    let bestState: CubeState | null = null;
    for (const mv of cands) {
      const next = this.state.clone();
      if (!next.apply(mv)) continue;
      const score = this.mismatch(observed, next).mismatches;
      if (score < bestScore) {
        bestScore = score;
        bestAlg = [mv];
        bestState = next;
      }
    }
    // Depth 2 (fast turns / dropped frames).
    if (bestScore > this.tolerance) {
      for (const a of cands) {
        const mid = this.state.clone();
        if (!mid.apply(a)) continue;
        for (const b of cands) {
          const next = mid.clone();
          if (!next.apply(b)) continue;
          const score = this.mismatch(observed, next).mismatches;
          if (score < bestScore) {
            bestScore = score;
            bestAlg = [a, b];
            bestState = next;
          }
          if (bestScore === 0) break;
        }
        if (bestScore === 0) break;
      }
    }

    if (bestAlg && bestState && bestScore <= this.tolerance && current.mismatches - bestScore >= Math.max(3, this.n)) {
      const accepted: MoveToken[] = bestAlg.map((move) => ({ move, t: Math.round(timeMs) }));
      this.state = bestState;
      for (const m of accepted) this.moves.push(m);
      this.lastKey = null;
      this.stable = 0;
      this.lostFrames = 0;
      this.lost = false;
      return { moves: accepted, lost: false, matched: true, mismatch: bestScore };
    }

    // The visible colours changed but no face turn explains them. Could be a camera
    // cut, a rotation, or a move on a hidden face.
    this.lostFrames++;
    if (this.lostFrames >= 4) this.lost = true;
    return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches };
  }
}

/** Default quads roughly matching a classic top-front-right video framing (flat net). */
export function defaultCalibration(n: number): CalibrationFace[] {
  void n;
  return [
    {
      face: "U",
      quad: [
        [0.3, 0.08],
        [0.7, 0.08],
        [0.73, 0.4],
        [0.27, 0.4],
      ],
    },
    {
      face: "F",
      quad: [
        [0.1, 0.46],
        [0.48, 0.44],
        [0.48, 0.9],
        [0.1, 0.92],
      ],
    },
    {
      face: "R",
      quad: [
        [0.52, 0.44],
        [0.9, 0.46],
        [0.9, 0.92],
        [0.52, 0.9],
      ],
    },
  ];
}

/**
 * Default quads for the live phone camera: an isometric view of a cube held with the
 * U, F and R faces visible, meeting at the near top corner (0.50, 0.50).
 * Corner order is clockwise: top-left, top-right, bottom-right, bottom-left.
 */
const LIVE_ISO_QUADS: Quad[] = [
  // U: viewed from above, back row at the top vertex, front row at the centre corner.
  [
    [0.5, 0.1],
    [0.82, 0.31],
    [0.5, 0.5],
    [0.18, 0.31],
  ],
  // F: left face, top-left corner is the far-left corner, top-right the centre corner.
  [
    [0.18, 0.31],
    [0.5, 0.5],
    [0.5, 0.91],
    [0.18, 0.72],
  ],
  // R: right face, top-left is the centre corner, top-right the far-right corner.
  [
    [0.5, 0.5],
    [0.82, 0.31],
    [0.82, 0.72],
    [0.5, 0.91],
  ],
];
const LIVE_FACES: Face[] = ["U", "F", "R"];
const ISO_CENTER: [number, number] = [0.5, 0.56];
/** Half extents of the default guide around ISO_CENTER (x: 0.18..0.82, y: 0.10..0.91). */
const ISO_HALF_W = 0.32;
const ISO_UP = 0.46;
const ISO_DOWN = 0.35;

export const LIVE_GUIDE_SCALE_MIN = 0.5;
export const LIVE_GUIDE_SCALE_MAX = 1.2;

/** Position and size of the on-screen guide, normalized to the camera frame. */
export interface LiveGuide {
  scale: number;
  dx: number;
  dy: number;
}

export const DEFAULT_LIVE_GUIDE: LiveGuide = { scale: 1, dx: 0, dy: 0 };

/** Clamps a guide so every face quad stays inside the video frame. */
export function clampLiveGuide(guide?: Partial<LiveGuide> | null): LiveGuide {
  const rawScale = Number(guide?.scale);
  const scale = Math.min(
    LIVE_GUIDE_SCALE_MAX,
    Math.max(LIVE_GUIDE_SCALE_MIN, Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1),
  );
  const maxDx = Math.max(0, 0.5 - ISO_HALF_W * scale);
  const minDy = ISO_UP * scale - ISO_CENTER[1];
  const maxDy = 1 - ISO_CENTER[1] - ISO_DOWN * scale;
  const rawDx = Number(guide?.dx);
  const rawDy = Number(guide?.dy);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const dx = round(clamp(Number.isFinite(rawDx) ? rawDx : 0, -maxDx, maxDx));
  const dy = round(clamp(Number.isFinite(rawDy) ? rawDy : 0, minDy, maxDy));
  return { scale: round(scale), dx, dy };
}

/**
 * Builds the live-phone guide quads. `scale`, `dx` and `dy` move/resize the guide so the
 * user can frame the cube on screen; all values are in normalized video coordinates.
 */
export function liveCameraCalibration(scale = 1, dx = 0, dy = 0): CalibrationFace[] {
  const guide = clampLiveGuide({ scale, dx, dy });
  const map = ([x, y]: [number, number]): [number, number] => [
    ISO_CENTER[0] + (x - ISO_CENTER[0]) * guide.scale + guide.dx,
    ISO_CENTER[1] + (y - ISO_CENTER[1]) * guide.scale + guide.dy,
  ];
  return LIVE_FACES.map((face, i) => ({
    face,
    quad: LIVE_ISO_QUADS[i].map(map) as Quad,
  }));
}

/** Maps a face cell (row, col) to its normalized position inside the video frame. */
export function faceCellCenter(face: CalibrationFace, n: number, row: number, col: number): [number, number] {
  const u = (col + 0.5) / n;
  const v = (row + 0.5) / n;
  return bilinear(face.quad as Quad, u, v);
}

export interface CalibrationQuality {
  known: number;
  matched: number;
  ratio: number;
  total: number;
}

/** Compares a classified frame against the expected cube state for the sampled faces. */
export function calibrationQuality(
  observed: Partial<Record<Face, number[]>>,
  state: CubeState,
  faces: Face[],
  n: number,
): CalibrationQuality {
  let known = 0;
  let matched = 0;
  const size = n * n;
  for (const face of faces) {
    const obs = observed[face];
    if (!obs) continue;
    const expected = state.faceColors(FACE_INDEX[face]);
    for (let i = 0; i < size; i++) {
      if (obs[i] === undefined || obs[i] < 0) continue;
      known++;
      if (obs[i] === expected[i]) matched++;
    }
  }
  const total = faces.length * size;
  return { known, matched, ratio: known ? matched / known : 0, total };
}
