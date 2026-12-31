import type { CalibrationFace, Face, MoveToken } from "../../shared/types";
import { CubeState, FACE_RGB, FACE_INDEX, permutationForMove } from "./cubeState";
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

/**
 * Maps square coordinates (u, v) ∈ [0,1]² of a face to screen coordinates using the
 * projective transform defined by its four corners (TL, TR, BR, BL). Unlike bilinear
 * interpolation this keeps the 3×3 grid evenly spaced on the cube even when the face is
 * seen in perspective (a tilted phone), which is essential to sample sticker centres.
 */
const quadCache = new WeakMap<Quad, [number, number, number, number, number, number, number, number]>();
function quadTransform(quad: Quad): [number, number, number, number, number, number, number, number] {
  const cached = quadCache.get(quad);
  if (cached) return cached;
  const [p0, p1, p2, p3] = quad;
  const x0 = p0[0];
  const y0 = p0[1];
  const x1 = p1[0];
  const y1 = p1[1];
  const x2 = p2[0];
  const y2 = p2[1];
  const x3 = p3[0];
  const y3 = p3[1];
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  let e: number;
  let f: number;
  let g: number;
  let h: number;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    a = x1 - x0;
    b = x3 - x0;
    c = x0;
    d = y1 - y0;
    e = y3 - y0;
    f = y0;
    g = 0;
    h = 0;
  } else {
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-12) {
      a = x1 - x0;
      b = x3 - x0;
      c = x0;
      d = y1 - y0;
      e = y3 - y0;
      f = y0;
      g = 0;
      h = 0;
    } else {
      g = (dx3 * dy2 - dx2 * dy3) / den;
      h = (dx1 * dy3 - dx3 * dy1) / den;
      a = x1 - x0 + g * x1;
      b = x3 - x0 + h * x3;
      c = x0;
      d = y1 - y0 + g * y1;
      e = y3 - y0 + h * y3;
      f = y0;
    }
  }
  const out: [number, number, number, number, number, number, number, number] = [a, b, c, d, e, f, g, h];
  quadCache.set(quad, out);
  return out;
}

export function quadPoint(quad: Quad, u: number, v: number): [number, number] {
  const [a, b, c, d, e, f, g, h] = quadTransform(quad);
  const w = g * u + h * v + 1;
  return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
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
      const [cx, cy] = quadPoint(quad, u, v);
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
 * scramble state and the first sampled frame as reference. A few refinement passes
 * drop samples that disagree with the expected sticker colour, so a misread cell does
 * not drag the colour reference of the whole cube.
 */
export function calibratePalette(
  n: number,
  faces: CalibrationFace[],
  scrambledState: CubeState,
  raw: FaceRawSamples,
): RGB[] {
  const gather = (onlyInliersOf: RGB[] | null): RGB[][] => {
    const lists: RGB[][] = Array.from({ length: 6 }, () => []);
    for (const f of faces) {
      const samples = raw[f.face];
      if (!samples) continue;
      const fi = FACE_INDEX[f.face];
      for (let i = 0; i < n * n; i++) {
        const rgb = samples[i];
        if (!rgb) continue;
        // Ignore near-black pixels (occluded / outside the cube).
        if (rgb[0] + rgb[1] + rgb[2] < 60) continue;
        const expected = scrambledState.colorAt(fi, Math.floor(i / n), i % n);
        if (onlyInliersOf && classifyRGB(rgb, onlyInliersOf) !== expected) continue;
        lists[expected].push(rgb);
      }
    }
    return lists;
  };
  const fromLists = (lists: RGB[][]): RGB[] => {
    const palette: RGB[] = FACE_RGB.map((c) => [...c] as RGB);
    const present: number[] = [];
    for (let c = 0; c < 6; c++) {
      const group = lists[c];
      if (group.length === 0) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (const rgb of group) {
        r += rgb[0];
        g += rgb[1];
        b += rgb[2];
      }
      palette[c] = [r / group.length, g / group.length, b / group.length];
      present.push(c);
    }
    if (present.length === 0) return palette;
    // Estimate a per-channel gain from the colours that are visible, and apply it to
    // the colours that were not present in the sampled frame.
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
  };

  const initial = gather(null);
  let lists = initial;
  let palette = fromLists(lists);
  for (let pass = 0; pass < 3; pass++) {
    const next = gather(palette);
    // Never let a refinement pass empty a colour that was present in the frame.
    let complete = true;
    for (let c = 0; c < 6; c++) {
      if (lists[c].length > 0 && next[c].length === 0) {
        complete = false;
        break;
      }
    }
    if (!complete) break;
    lists = next;
    palette = fromLists(lists);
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
  // Euclidean distance threshold: rejects fingers, shadows and background. Samples that
  // straddle two stickers (blur, motion, imperfect framing) land far from every palette
  // colour and are left as unknown instead of becoming a random misclassification.
  return bestDist <= 88 * 88 ? best : -1;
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

const CANDIDATE_MOVES: string[] = [];
for (const face of CANDIDATE_FACES) CANDIDATE_MOVES.push(face, `${face}'`, `${face}2`);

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
  /** True when the tracked cube state is fully solved after this frame. */
  solved: boolean;
  /** Diagnostic: best candidate residual found for this frame (undefined when skipped). */
  best?: number;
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
  /** Steady misreads present when calibration locked; widens the noise allowance. */
  private baseline = 0;
  /** Facelet indices (into the full 6·n² state) sampled on the tracked faces. */
  private readonly cells: Int32Array;
  /** Candidate move list (18 quarter/half turns) and their full facelet permutations. */
  private readonly moveNames: string[];
  private readonly perms: Int32Array[];
  /** For every candidate, the source facelet index that lands on each tracked cell. */
  private readonly singleSrc: Int32Array[];
  /** Composed source maps for every ordered pair of candidates (fast turns / dropped frames). */
  private readonly pairSrc: Int32Array[];
  /** Observed sticker colours for the tracked cells (-1 = unknown), reused every frame. */
  private readonly obs: Int8Array;

  constructor(n: number, faces: Face[], scramble: string, options: TrackerOptions = {}) {
    this.n = n;
    this.faces = faces;
    this.state = applyAlgToSolved(n, tokenizeAlg(scramble));
    // Maximum number of mismatched stickers still attributed to noise. A turn of a hidden
    // face can change as few as 3 visible stickers on a 3x3, so only mismatches strictly
    // below the tolerance are accepted immediately as "no change"; see process().
    this.tolerance = options.tolerance ?? (n === 2 ? 1 : n === 3 ? 3 : 2);
    this.stableFrames = options.stableFrames ?? 2;

    const size = n * n;
    this.cells = new Int32Array(faces.length * size);
    let k = 0;
    for (const face of faces) {
      const base = FACE_INDEX[face] * size;
      for (let i = 0; i < size; i++) this.cells[k++] = base + i;
    }
    this.obs = new Int8Array(this.cells.length);

    // Precompute how every candidate turn moves the tracked cells. Scoring a candidate is
    // then a handful of array lookups instead of cloning and mutating the whole cube.
    this.moveNames = [];
    this.perms = [];
    for (const mv of CANDIDATE_MOVES) {
      const perm = permutationForMove(n, mv);
      if (!perm) continue;
      this.moveNames.push(mv);
      this.perms.push(perm);
    }
    this.singleSrc = this.perms.map((perm) => {
      const src = new Int32Array(this.cells.length);
      for (let j = 0; j < this.cells.length; j++) src[j] = perm[this.cells[j]];
      return src;
    });
    const count = this.moveNames.length;
    this.pairSrc = new Array(count * count);
    for (let a = 0; a < count; a++) {
      const permA = this.perms[a];
      for (let b = 0; b < count; b++) {
        const permB = this.perms[b];
        const src = new Int32Array(this.cells.length);
        // Apply a first, then b: new[dest] = mid[permB[dest]] = state[permA[permB[dest]]].
        for (let j = 0; j < this.cells.length; j++) src[j] = permA[permB[this.cells[j]]];
        this.pairSrc[a * count + b] = src;
      }
    }
  }

  reset(scramble: string) {
    this.state = applyAlgToSolved(this.n, tokenizeAlg(scramble));
    this.moves = [];
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames = 0;
    this.lost = false;
    this.baseline = 0;
  }

  /**
   * Tells the tracker how many stickers were misread while the cube was still (the
   * `known - matched` residual of calibration). Imperfect framing or lighting leaves a
   * few permanent misreads; the tolerance grows so real turns on top of them still fit.
   */
  setNoiseBaseline(mismatches: number) {
    this.baseline = Math.max(0, Math.min(6, Math.round(Number.isFinite(mismatches) ? mismatches : 0)));
  }

  /**
   * Mismatches still attributed to noise: base tolerance plus the observed baseline. The
   * margin over the baseline is kept small (2) so steady misreads do not swallow real
   * turns on hidden faces, which on a 3×3 can change as few as 3 visible stickers.
   */
  private effectiveTolerance(): number {
    return Math.min(8, this.n * this.n, Math.max(this.tolerance, this.baseline + 2));
  }

  /** Loads the observed colours into the reusable buffer and counts known/mismatched cells. */
  private readObserved(observed: Partial<Record<Face, number[]>>): { mismatches: number; known: number } {
    const size = this.n * this.n;
    const f = this.state.f;
    let mismatches = 0;
    let known = 0;
    let k = 0;
    for (const face of this.faces) {
      const obs = observed[face];
      const base = FACE_INDEX[face] * size;
      for (let i = 0; i < size; i++, k++) {
        const c = obs ? obs[i] : undefined;
        if (c === undefined || c < 0) {
          this.obs[k] = -1;
          continue;
        }
        this.obs[k] = c;
        known++;
        if (f[base + i] !== c) mismatches++;
      }
    }
    return { mismatches, known };
  }

  /** Number of observed cells that disagree with the colours predicted by the source map. */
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

  /**
   * Scores three turns applied in order (a, then b, then c): `new[dest] = old[permA[permB[permC[dest]]]]`.
   * Avoids allocating a full map for the 5 832 triples and stops as soon as the current
   * best cutoff is reached.
   */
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

  /** Processes one sampled frame. Returns accepted moves (0–3) and diagnostics. */
  process(observed: Partial<Record<Face, number[]>>, timeMs: number): TrackerStep {
    const totalCells = this.cells.length;
    const current = this.readObserved(observed);
    const solvedNow = () => this.state.isSolved();
    // Cells that cannot be classified confidently (glare, fingers, blur) are ignored; if
    // most of the cube is unreadable the frame is skipped without declaring it lost.
    if (current.known < totalCells - Math.max(3, Math.floor(totalCells * 0.35))) {
      return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches, solved: solvedNow() };
    }
    // Identical frame: nothing to explain and no candidate can improve on it.
    if (current.mismatches === 0) {
      this.lost = false;
      this.lostFrames = 0;
      this.lastKey = null;
      this.stable = 0;
      return { moves: [], lost: false, matched: true, mismatch: 0, solved: solvedNow() };
    }

    const tol = this.effectiveTolerance();
    const count = this.moveNames.length;
    // Depth 1: every single face turn scored with the precomputed source map.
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
    // Depth 2 (fast turns / dropped frames).
    if (bestScore > tol) {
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
    // Depth 3: three turns between samples (dropped frames on a phone, very fast sequence).
    // Only reached when no single or pair fits, and it must explain the frame clearly more
    // (see minGain below) to offset the larger search space.
    if (bestScore > tol) {
      search3: for (let a = 0; a < count; a++) {
        const permA = this.perms[a];
        for (let b = 0; b < count; b++) {
          const permB = this.perms[b];
          for (let c = 0; c < count; c++) {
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

    // A turn must reduce the mismatches clearly (a hidden-face turn on a 3×3 can change as
    // few as 3 stickers, one of which may already have been misread) and end within noise.
    const minGain = depth === 3 ? Math.max(3, this.n) : Math.max(2, this.n - 1);
    const explained = bestAlg !== null && bestScore <= tol && current.mismatches - bestScore >= minGain;
    if (explained && bestAlg) {
      // The same candidate move must explain several consecutive frames before it is
      // sent, so a single noisy sample (motion blur, glare) can never fire a false turn.
      const key = bestAlg.join(" ");
      if (key === this.lastKey) this.stable++;
      else {
        this.lastKey = key;
        this.stable = 1;
      }
      if (this.stable >= this.stableFrames) {
        const confidence = Math.round(Math.max(0, Math.min(1, 1 - bestScore / Math.max(1, current.known))) * 100) / 100;
        const accepted: MoveToken[] = bestAlg.map((move) => ({ move, t: Math.round(timeMs), confidence }));
        for (const mv of bestAlg) this.state.apply(mv);
        for (const m of accepted) this.moves.push(m);
        this.lastKey = null;
        this.stable = 0;
        this.lostFrames = 0;
        this.lost = false;
        return { moves: accepted, lost: false, matched: true, mismatch: bestScore, solved: solvedNow(), best: bestScore };
      }
      return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches, solved: solvedNow(), best: bestScore };
    }

    // No candidate explains the frame. Within the noise tolerance the cube is still in the
    // tracked state (e.g. 3 steady misread stickers, or a hidden-face turn of exactly
    // `tolerance` stickers that the search above could not confirm).
    if (current.mismatches <= tol) {
      this.lost = false;
      this.lostFrames = 0;
      this.lastKey = null;
      this.stable = 0;
      return { moves: [], lost: false, matched: true, mismatch: current.mismatches, solved: solvedNow(), best: bestScore };
    }

    // The visible colours changed and no face turn explains them: camera cut, rotation,
    // occluded cube… Report "lost" only after a few consecutive unexplained samples.
    this.lastKey = null;
    this.stable = 0;
    this.lostFrames++;
    if (this.lostFrames >= 4) this.lost = true;
    return { moves: [], lost: this.lost, matched: false, mismatch: current.mismatches, solved: solvedNow(), best: bestScore };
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
 * Live phone camera guide (U, F and R faces meeting at the near top corner).
 *
 * Geometry is defined in "video height" units with the origin at the frame centre, so the
 * three faces keep a true cube-like shape on any video aspect ratio (portrait or
 * landscape). Pixel conversion: x_px = (0.5 + x / aspect) * width, y_px = (0.5 + y) * height.
 *
 * The guide is described by 7 key vertices: the 6 outer corners of the hexagon seen when
 * three cube faces are visible plus the centre junction where they meet. `warp` stores
 * optional per-vertex offsets (found by auto-alignment or by dragging) so the overlay can
 * match the perspective of a real cube, not just a flat isometric net.
 */
const ASPECT_REF = 16 / 9;

const ISO_KEYS: [number, number][] = [
  [0, -0.35], // 0 top vertex (far U corner)
  [0.3031, -0.175], // 1 upper right (U / R)
  [0.3031, 0.175], // 2 lower right (R outer bottom)
  [0, 0.35], // 3 bottom vertex (F / R)
  [-0.3031, 0.175], // 4 lower left (F outer bottom)
  [-0.3031, -0.175], // 5 upper left (U / F)
  [0, 0], // 6 centre junction (nearest cube corner)
];

/** Faces sampled by the live camera, as [face, key indices in quad order TL, TR, BR, BL]. */
const ISO_FACE_KEYS: [Face, [number, number, number, number]][] = [
  ["U", [0, 1, 6, 5]],
  ["F", [5, 6, 3, 4]],
  ["R", [6, 1, 2, 3]],
];

export const LIVE_FACES: Face[] = ["U", "F", "R"];

export const LIVE_GUIDE_SCALE_MIN = 0.2;
export const LIVE_GUIDE_SCALE_MAX = 1.25;
export const LIVE_GUIDE_ROT_MAX = 0.7;
const WARP_LIMIT = 2.5;

/** Position, size, rotation and per-vertex deformation of the on-screen guide. */
export interface LiveGuide {
  /** Uniform scale relative to the default 16:9 framing. */
  scale: number;
  /** Horizontal offset in video heights (negative = left). */
  dx: number;
  /** Vertical offset in video heights (negative = up). */
  dy: number;
  /** Rotation around the frame centre, in radians. */
  rot: number;
  /** Optional offsets for the 7 key vertices, in video heights (before scale/rotation). */
  warp: [number, number][] | null;
}

export const DEFAULT_LIVE_GUIDE: LiveGuide = { scale: 1, dx: 0, dy: 0, rot: 0, warp: null };

type Pt = [number, number];

/** Frame-relative positions (height units) of the 7 vertices after scale + rotation. */
function guideVertices(guide: LiveGuide): Pt[] {
  const c = Math.cos(guide.rot);
  const s = Math.sin(guide.rot);
  const k = guide.scale;
  return ISO_KEYS.map((p, i) => {
    const w = guide.warp?.[i];
    const x = p[0] + (w ? w[0] : 0);
    const y = p[1] + (w ? w[1] : 0);
    return [k * (c * x - s * y), k * (s * x + c * y)];
  });
}

function cleanWarp(warp: unknown): [number, number][] | null {
  if (!Array.isArray(warp) || warp.length !== ISO_KEYS.length) return null;
  const out: [number, number][] = [];
  for (const w of warp) {
    const wx = Number(Array.isArray(w) ? w[0] : NaN);
    const wy = Number(Array.isArray(w) ? w[1] : NaN);
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return null;
    out.push([Math.max(-WARP_LIMIT, Math.min(WARP_LIMIT, wx)), Math.max(-WARP_LIMIT, Math.min(WARP_LIMIT, wy))]);
  }
  return out;
}

/** Clamps a guide so every face stays inside a video frame of the given aspect ratio. */
export function clampLiveGuide(guide?: Partial<LiveGuide> | null, aspect = ASPECT_REF): LiveGuide {
  const A = Number.isFinite(aspect) && aspect > 0.2 ? Math.min(4, Math.max(0.2, aspect)) : ASPECT_REF;
  const rawScale = Number(guide?.scale);
  const rawDx = Number(guide?.dx);
  const rawDy = Number(guide?.dy);
  const rawRot = Number(guide?.rot);
  const rot = Math.min(LIVE_GUIDE_ROT_MAX, Math.max(-LIVE_GUIDE_ROT_MAX, Number.isFinite(rawRot) ? rawRot : 0));
  const warp = cleanWarp(guide?.warp);
  const round = (v: number) => Math.round(v * 1e4) / 1e4;

  // Bounding box of the unscaled, rotated shape (warp included).
  const unit = guideVertices({ scale: 1, dx: 0, dy: 0, rot, warp });
  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  for (const [x, y] of unit) {
    xmin = Math.min(xmin, x);
    xmax = Math.max(xmax, x);
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
  }
  const fit = Math.max(0.05, Math.min(A / Math.max(1e-3, xmax - xmin), 1 / Math.max(1e-3, ymax - ymin)));
  const maxScale = Math.min(LIVE_GUIDE_SCALE_MAX, fit);
  const minScale = Math.min(LIVE_GUIDE_SCALE_MIN, maxScale);
  const wanted = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  // Round the scale down so a clamped guide never pokes outside the frame by a rounding step.
  const scale = Math.floor(Math.min(maxScale, Math.max(minScale, wanted)) * 1e4) / 1e4;
  const loX = -A / 2 - scale * xmin;
  const hiX = A / 2 - scale * xmax;
  const loY = -0.5 - scale * ymin;
  const hiY = 0.5 - scale * ymax;
  const pick = (v: number, lo: number, hi: number) => (lo <= hi ? Math.min(hi, Math.max(lo, v)) : (lo + hi) / 2);
  // Round and clamp once more so the rounding step never pushes a face outside the frame.
  return {
    scale,
    dx: pick(round(pick(Number.isFinite(rawDx) ? rawDx : 0, loX, hiX)), loX, hiX),
    dy: pick(round(pick(Number.isFinite(rawDy) ? rawDy : 0, loY, hiY)), loY, hiY),
    rot: round(rot),
    warp: warp ? warp.map(([x, y]) => [round(x), round(y)] as Pt) : null,
  };
}

/**
 * Builds the live-phone guide quads in normalized video coordinates. `scale`, `dx`, `dy`,
 * `rot` and `warp` follow the LiveGuide convention and are clamped to the frame.
 */
export function liveCameraCalibration(
  scale = 1,
  dx = 0,
  dy = 0,
  aspect = ASPECT_REF,
  rot = 0,
  warp: [number, number][] | null = null,
): CalibrationFace[] {
  const guide = clampLiveGuide({ scale, dx, dy, rot, warp }, aspect);
  const verts = guideVertices(guide);
  const pts: Pt[] = verts.map(([x, y]) => [0.5 + (x + guide.dx) / aspect, 0.5 + y + guide.dy]);
  return ISO_FACE_KEYS.map(([face, keys]) => ({
    face,
    quad: keys.map((k) => [...pts[k]] as Pt) as Quad,
  }));
}

/** Builds the guide quads for a guide object (clamped to the given frame aspect). */
export function guideToCalibration(guide?: Partial<LiveGuide> | null, aspect = ASPECT_REF): CalibrationFace[] {
  const g = clampLiveGuide(guide, aspect);
  return liveCameraCalibration(g.scale, g.dx, g.dy, aspect, g.rot, g.warp);
}

/**
 * Outer hexagon of the three-face guide (the visible cube silhouette) in normalized frame
 * coordinates. Drawn as the detection square/outline that follows the cube on the phone.
 */
export function guideOutline(guide?: Partial<LiveGuide> | null, aspect = ASPECT_REF): [number, number][] {
  const g = clampLiveGuide(guide, aspect);
  const verts = guideVertices(g);
  return verts.slice(0, 6).map(([x, y]) => [0.5 + (x + g.dx) / aspect, 0.5 + y + g.dy]);
}

/* ------------------------------------------------------------------ */
/* Live cube locator: moving bounding box that follows the cube       */
/* ------------------------------------------------------------------ */

/** Axis-aligned bounding box of the cube in the video frame (all values normalized 0..1). */
export interface CubeBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function boxCenter(box: CubeBox): [number, number] {
  return [box.x + box.w / 2, box.y + box.h / 2];
}

/**
 * Classifies one pixel as a plausible sticker and returns its colour family, or -1.
 * Families: 0 white, 1 red, 2 orange, 3 yellow, 4 green, 5 blue, 6 purple/magenta.
 * Vivid, bright colours and bright whites qualify; dark plastic, skin and wooden desk
 * tones (low saturation) are rejected.
 */
function stickerFamily(r: number, g: number, b: number): number {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  if (max < 70) return -1;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  if (min >= 150 && max - min <= 48) return 0; // white sticker
  const sat = (max - min) / max;
  if (sat < 0.42 || max < 77) return -1;
  const d = max - min;
  let h: number;
  if (max === r) h = ((g - b) / d) * 60;
  else if (max === g) h = (2 + (b - r) / d) * 60;
  else h = (4 + (r - g) / d) * 60;
  if (h < 0) h += 360;
  if (h < 18 || h >= 338) return 1;
  if (h < 42) return 2;
  if (h < 72) return 3;
  if (h < 170) return 4;
  if (h < 268) return 5;
  return 6;
}

/**
 * Finds the cube in a video frame using only colours: sticker-like pixels (vivid faces plus
 * bright whites) are grouped into compact, colour-diverse blobs and the most cube-like one
 * becomes a bounding box. Cheap enough to run on every sampled frame, so the on-screen box
 * (and the sampling grid anchored to it) follows the cube while it is moved around.
 */
export function locateCubeBox(image: ImageData): CubeBox | null {
  if (!image) return null;
  const w = image.width;
  const h = image.height;
  if (w < 24 || h < 24) return null;
  const data = image.data;
  const cell = Math.max(4, Math.round(Math.min(w, h) / 30));
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const total = cols * rows;
  const votes = new Uint16Array(total);
  const samples = new Uint16Array(total);
  /** Per cell, qualifying samples of each colour family (7 families). */
  const families = new Uint16Array(total * 7);
  for (let y = 0; y < h; y += 2) {
    const gy = Math.min(rows - 1, Math.floor(y / cell));
    let i = (y * w) * 4;
    for (let x = 0; x < w; x += 2, i += 8) {
      const ci = gy * cols + Math.min(cols - 1, Math.floor(x / cell));
      samples[ci]++;
      const family = stickerFamily(data[i], data[i + 1], data[i + 2]);
      if (family >= 0) {
        votes[ci]++;
        families[ci * 7 + family]++;
      }
    }
  }
  const active = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (samples[i] > 0 && votes[i] >= Math.max(2, Math.ceil(samples[i] * 0.3))) active[i] = 1;
  }
  // Dilate by one cell: the black plastic between neighbouring stickers must not split the
  // cube into isolated single-sticker components.
  const dilated = new Uint8Array(total);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!active[r * cols + c]) continue;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          if (cc >= 0 && cc < cols) dilated[rr * cols + cc] = 1;
        }
      }
    }
  }

  const seen = new Uint8Array(total);
  const stack: number[] = [];
  const colorVotes = new Uint32Array(7);
  const minCells = Math.max(10, Math.round(total * 0.008));
  let best: { score: number; x: number; y: number; w: number; h: number } | null = null;

  for (let start = 0; start < total; start++) {
    if (!dilated[start] || seen[start]) continue;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let count = 0;
    let minC = cols;
    let maxC = -1;
    let minR = rows;
    let maxR = -1;
    let sumX = 0;
    let sumY = 0;
    colorVotes.fill(0);
    while (stack.length) {
      const idx = stack.pop() as number;
      const r = Math.floor(idx / cols);
      const c = idx - r * cols;
      if (active[idx]) {
        count++;
        sumX += c;
        sumY += r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        const base = idx * 7;
        for (let f = 0; f < 7; f++) colorVotes[f] += families[base + f];
      }
      if (c > 0) {
        const j = idx - 1;
        if (dilated[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
      if (c + 1 < cols) {
        const j = idx + 1;
        if (dilated[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
      if (r > 0) {
        const j = idx - cols;
        if (dilated[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
      if (r + 1 < rows) {
        const j = idx + cols;
        if (dilated[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (count < minCells) continue;
    const bw = maxC - minC + 1;
    const bh = maxR - minR + 1;
    const aspect = bw / bh;
    if (bw < 3 || bh < 3 || aspect < 0.45 || aspect > 2.3) continue;
    // Giant regions glued to the frame edges are scene background, not a held cube.
    if (bw > cols * 0.92 && bh > rows * 0.92) continue;
    const touches =
      (minC <= 0 ? 1 : 0) + (maxC >= cols - 1 ? 1 : 0) + (minR <= 0 ? 1 : 0) + (maxR >= rows - 1 ? 1 : 0);
    if (touches >= 2) continue;
    if (count / total > 0.62) continue;
    // A real cube shows several sticker colours at once; single-colour blobs are distractors.
    let diversity = 0;
    for (let f = 0; f < 7; f++) {
      if (colorVotes[f] >= Math.max(3, count * 0.05)) diversity++;
    }
    if (diversity < 2) continue;
    const fill = count / (bw * bh);
    const fillScore = fill >= 0.5 ? 1 : 0.55 + 0.45 * (fill / 0.5);
    const aspectScore = aspect >= 0.62 && aspect <= 1.6 ? 1 : 0.78;
    const diversityScore = Math.min(1, 0.55 + 0.15 * diversity);
    const cx = (sumX / count + 0.5) / cols;
    const cy = (sumY / count + 0.5) / rows;
    const centerScore = 1 - 0.22 * Math.min(1, Math.hypot(cx - 0.5, cy - 0.5));
    const score = count * fillScore * aspectScore * diversityScore * centerScore * (touches === 0 ? 1 : 0.82);
    if (!best || score > best.score) {
      const x0 = Math.max(0, (minC * cell) / w);
      const y0 = Math.max(0, (minR * cell) / h);
      const x1 = Math.min(1, ((maxC + 1) * cell) / w);
      const y1 = Math.min(1, ((maxR + 1) * cell) / h);
      best = { score, x: x0, y: y0, w: Math.max(0.01, x1 - x0), h: Math.max(0.01, y1 - y0) };
    }
  }
  return best ? { x: best.x, y: best.y, w: best.w, h: best.h } : null;
}

/** Exponential moving average used to keep the on-screen box steady between frames. */
export function smoothCubeBox(prev: CubeBox | null, next: CubeBox | null, alpha = 0.42): CubeBox | null {
  if (!next) return prev;
  if (!prev) return next;
  const a = Math.min(1, Math.max(0.05, alpha));
  return {
    x: prev.x + (next.x - prev.x) * a,
    y: prev.y + (next.y - prev.y) * a,
    w: prev.w + (next.w - prev.w) * a,
    h: prev.h + (next.h - prev.h) * a,
  };
}

/**
 * Builds a default-shaped guide centred and scaled on a detected cube box. Used while the
 * cube is being located so the sampling grid can sit on the cube without manual framing.
 */
export function guideForBox(box: CubeBox, aspect = ASPECT_REF): LiveGuide {
  const A = Number.isFinite(aspect) && aspect > 0.2 ? Math.min(4, Math.max(0.2, aspect)) : ASPECT_REF;
  const boxH = Math.max(0.02, box.h);
  const boxW = Math.max(0.02, box.w * A);
  // Default hexagon spans 0.7 (height) and 0.6062 (width) in scale units.
  const scale = Math.min(LIVE_GUIDE_SCALE_MAX, Math.max(LIVE_GUIDE_SCALE_MIN, Math.min(boxH / 0.7, boxW / 0.6062)));
  const [cx, cy] = boxCenter(box);
  return clampLiveGuide({ scale, dx: (cx - 0.5) * A, dy: cy - 0.5, rot: 0, warp: null }, A);
}

/**
 * Translates and uniformly rescales a calibrated guide so it follows the cube box relative
 * to the anchor (the box/guide pair captured when calibration locked). Rotation and the
 * fitted per-vertex warp are preserved.
 */
export function followGuide(anchor: LiveGuide, anchorBox: CubeBox, box: CubeBox, aspect = ASPECT_REF): LiveGuide {
  const A = Number.isFinite(aspect) && aspect > 0.2 ? Math.min(4, Math.max(0.2, aspect)) : ASPECT_REF;
  const anchorArea = Math.max(1e-5, anchorBox.w * anchorBox.h);
  const area = Math.max(1e-5, box.w * box.h);
  const ratio = Math.min(1.6, Math.max(0.625, Math.sqrt(area / anchorArea)));
  const [acx, acy] = boxCenter(anchorBox);
  const [cx, cy] = boxCenter(box);
  return clampLiveGuide(
    {
      ...anchor,
      scale: anchor.scale * ratio,
      dx: anchor.dx + (cx - acx) * A,
      dy: anchor.dy + (cy - acy),
    },
    A,
  );
}

/**
 * Bounding box (normalized 0..1) of all calibrated face quads. It approximates where the
 * cube was when the user marked the faces, so it can serve as the anchor for
 * `followCalibration` in frames where the cube sits somewhere else.
 */
export function calibrationBox(faces: CalibrationFace[]): CubeBox | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const f of faces) {
    for (const [x, y] of f.quad || []) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || x1 <= x0 || y1 <= y0) return null;
  return { x: Math.max(0, x0), y: Math.max(0, y0), w: Math.min(1, x1) - Math.max(0, x0), h: Math.min(1, y1) - Math.max(0, y0) };
}

/**
 * Moves and uniformly rescales a set of calibrated face quads so they follow the cube from
 * the anchor box (the frame where the user calibrated the faces) to the box located in
 * another frame. Works for any calibration layout, including the Video Lab 4-corner marks.
 */
export function followCalibration(faces: CalibrationFace[], anchorBox: CubeBox, box: CubeBox): CalibrationFace[] {
  const anchorArea = Math.max(1e-5, anchorBox.w * anchorBox.h);
  const area = Math.max(1e-5, box.w * box.h);
  const ratio = Math.min(1.6, Math.max(0.625, Math.sqrt(area / anchorArea)));
  const [acx, acy] = boxCenter(anchorBox);
  const [cx, cy] = boxCenter(box);
  // Quads may poke slightly outside the frame; sampling simply ignores out-of-bounds pixels.
  const bound = (v: number) => Math.min(1.25, Math.max(-0.25, v));
  return faces.map((f) => ({
    face: f.face,
    quad: f.quad.map(([x, y]) => [bound(cx + (x - acx) * ratio), bound(cy + (y - acy) * ratio)] as [number, number]),
  }));
}

/** Linearly blends scale/position between two guides (rotation and warp stay untouched). */
export function blendGuide(current: LiveGuide, target: LiveGuide, alpha: number): LiveGuide {
  const a = Math.min(1, Math.max(0, alpha));
  const mix = (from: number, to: number) => from + (to - from) * a;
  return {
    ...current,
    scale: mix(current.scale, target.scale),
    dx: mix(current.dx, target.dx),
    dy: mix(current.dy, target.dy),
  };
}

/** Maps a face cell (row, col) to its normalized position inside the video frame. */
export function faceCellCenter(face: CalibrationFace, n: number, row: number, col: number): [number, number] {
  const u = (col + 0.5) / n;
  const v = (row + 0.5) / n;
  return quadPoint(face.quad as Quad, u, v);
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

/**
 * True when a classified frame agrees with the expected cube state closely enough to lock
 * (or keep) the colour palette: the same occlusion rule and tolerance the tracker uses.
 */
export function calibrationMatches(quality: CalibrationQuality, tolerance = 3): boolean {
  const minKnown = quality.total - Math.max(4, Math.floor(quality.total * 0.35));
  return quality.known >= minKnown && quality.known - quality.matched <= tolerance;
}

function rgbDistance(a: RGB, b: RGB): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/* ------------------------------------------------------------------ */
/* Auto-alignment: fit the guide to the cube seen by the camera        */
/* ------------------------------------------------------------------ */

function isoCellPoints(pts: Pt[], n: number): Pt[] {
  const out: Pt[] = [];
  for (const [, keys] of ISO_FACE_KEYS) {
    const quad = keys.map((k) => pts[k]) as Quad;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        out.push(quadPoint(quad, (c + 0.5) / n, (r + 0.5) / n));
      }
    }
  }
  return out;
}

/** Average RGB of a small square around an iso-frame point (null when outside the frame). */
function sampleIsoRGB(image: ImageData, x: number, y: number, aspect: number, radius: number): RGB | null {
  const w = image.width;
  const h = image.height;
  const data = image.data;
  const px = Math.round((0.5 + x / aspect) * w);
  const py = Math.round((0.5 + y) * h);
  if (px < 0 || py < 0 || px >= w || py >= h) return null;
  const x0 = Math.max(0, px - radius);
  const x1 = Math.min(w - 1, px + radius);
  const y0 = Math.max(0, py - radius);
  const y1 = Math.min(h - 1, py + radius);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let count = 0;
  for (let yy = y0; yy <= y1; yy++) {
    let i = (yy * w + x0) * 4;
    for (let xx = x0; xx <= x1; xx++, i += 4) {
      sr += data[i];
      sg += data[i + 1];
      sb += data[i + 2];
      count++;
    }
  }
  return count ? [sr / count, sg / count, sb / count] : null;
}

/**
 * How consistent are the sampled sticker colours with the expected cube state? Each cell
 * is compared with the average colour of the cells that should show the same colour: when
 * the grid sits on the cube these groups are tight and far apart from each other; when it
 * is misplaced the groups blend and the score collapses.
 */
export function colourConsistency(sampleList: (RGB | null)[], expected: number[]): { score: number; good: number } {
  const valid: number[] = [];
  const sums = Array.from({ length: 6 }, () => [0, 0, 0, 0]);
  // Compare chromaticity (brightness-normalised colour): shading and face orientation
  // change brightness a lot, but not the hue of a sticker.
  const chroma = (rgb: RGB): RGB => {
    const s = Math.max(1, rgb[0] + rgb[1] + rgb[2]);
    return [(rgb[0] / s) * 300, (rgb[1] / s) * 300, (rgb[2] / s) * 300];
  };
  const samples: (RGB | null)[] = sampleList.map((s) => (s && s[0] + s[1] + s[2] >= 64 ? chroma(s) : null));
  for (let i = 0; i < samples.length; i++) {
    const rgb = samples[i];
    if (!rgb) continue;
    valid.push(i);
    const g = expected[i];
    sums[g][0] += rgb[0];
    sums[g][1] += rgb[1];
    sums[g][2] += rgb[2];
    sums[g][3] += 1;
  }
  if (valid.length < Math.ceil(samples.length * 0.5)) return { score: 0, good: 0 };
  const means: (RGB | null)[] = sums.map((s) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : null));

  /* Each expected colour forms a cluster. A placement is right when every sample sits
     closer to its own cluster than to any other; two refinement passes recompute the
     cluster means from their inliers so a stray sample cannot drag a colour away. */
  let good = 0;
  for (let pass = 0; pass < 3; pass++) {
    const next = Array.from({ length: 6 }, () => [0, 0, 0, 0]);
    good = 0;
    for (const i of valid) {
      const rgb = samples[i] as RGB;
      const g = expected[i];
      let best = -1;
      let bestD = Infinity;
      for (let c = 0; c < 6; c++) {
        const m = means[c];
        if (!m) continue;
        const d = rgbDistance(rgb, m);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (best === g) {
        good++;
        next[g][0] += rgb[0];
        next[g][1] += rgb[1];
        next[g][2] += rgb[2];
        next[g][3] += 1;
      }
    }
    let changed = false;
    for (let c = 0; c < 6; c++) {
      if (next[c][3] === 0) continue;
      const m: RGB = [next[c][0] / next[c][3], next[c][1] / next[c][3], next[c][2] / next[c][3]];
      const old = means[c];
      if (old && rgbDistance(old, m) < 0.05) continue;
      means[c] = m;
      changed = true;
    }
    if (!changed) break;
  }
  return { score: good / valid.length, good };
}

interface Pose {
  yaw: number;
  pitch: number;
  roll: number;
  /** Projected half-edge scale in frame-height units. */
  f: number;
  /** Perspective strength (inverse camera distance). */
  p: number;
  tx: number;
  ty: number;
}

/** Cube corners for the 7 guide vertices: 6 outer hexagon corners + nearest corner. */
const CUBE_KEYS: [number, number, number][] = [
  [-1, 1, -1],
  [1, 1, -1],
  [1, -1, -1],
  [1, -1, 1],
  [-1, -1, 1],
  [-1, 1, 1],
  [1, 1, 1],
];

/** Projects the 7 guide key vertices of a rigid cube seen by a perspective camera. */
function poseVertices(q: Pose): Pt[] {
  const cy = Math.cos(q.yaw);
  const sy = Math.sin(q.yaw);
  const cx = Math.cos(q.pitch);
  const sx = Math.sin(q.pitch);
  const cz = Math.cos(q.roll);
  const sz = Math.sin(q.roll);
  return CUBE_KEYS.map(([X, Y, Z]) => {
    const x1 = X * cy + Z * sy;
    const z1 = -X * sy + Z * cy;
    const x2 = x1 * cz - Y * sz;
    const y2 = x1 * sz + Y * cz;
    const y3 = y2 * cx - z1 * sx;
    const z3 = y2 * sx + z1 * cx;
    const denom = Math.max(0.3, 1 - q.p * z3);
    return [q.tx + (q.f * x2) / denom, q.ty - (q.f * y3) / denom] as Pt;
  });
}

export interface AlignResult {
  /** Fitted guide (stored as per-vertex warp relative to the default shape). */
  guide: LiveGuide;
  /** 0..1 colour-consistency score of the fitted grid. */
  score: number;
  /** Number of sticker cells consistent with their expected colour. */
  good: number;
  /** Total sampled cells (faces × n × n). */
  cells: number;
  raw: FaceRawSamples;
  palette: RGB[];
  classified: Partial<Record<Face, number[]>>;
  quality: CalibrationQuality;
}

/**
 * Finds where the U/F/R cube faces are in the frame and how they are foreshortened.
 *
 * Starting from the user's guide (plus a few centred/rotated/scaled restarts to escape
 * local minima), a coarse similarity search (move, scale, rotate) is followed by a
 * per-vertex refinement of the 7 guide points, using only the raw sticker colours and the
 * expected scramble state. Works for any video aspect ratio.
 */
export function autoAlignGuide(
  image: ImageData,
  expected: CubeState,
  n: number,
  aspect: number,
  start?: Partial<LiveGuide> | null,
  hint?: CubeBox | null,
): AlignResult | null {
  if (!image || image.width < 32 || image.height < 32) return null;
  const A = image.width / image.height;
  const expectedColors: number[] = [];
  for (const [face] of ISO_FACE_KEYS) {
    const colors = expected.faceColors(FACE_INDEX[face]);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) expectedColors.push(colors[r * n + c]);
    }
  }
  const clampPts = (pts: Pt[]): Pt[] =>
    pts.map(([x, y]) => [Math.min(A / 2, Math.max(-A / 2, x)), Math.min(0.5, Math.max(-0.5, y))]);
  /*
   * Bounded effort: auto-fit runs on the phone while the camera is live, so the search has
   * a hard evaluation budget. A well-framed cube locks in the first few dozen evaluations;
   * otherwise the best pose found within budget is refined instead of blocking the UI.
   */
  const MAX_COARSE_EVALS = 1600;
  let coarseEvals = 0;
  const budgetLeft = () => coarseEvals < MAX_COARSE_EVALS;
  const evaluate = (pts: Pt[], fine: boolean) => {
    if (!fine) coarseEvals++;
    const clamped = clampPts(pts);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of clamped) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const cubeH = Math.max(0.05, maxY - minY) * image.height;
    // The coarse search only ranks poses: a 3×3 centre patch is enough (and ~9× cheaper
    // than the old radius). The final pass keeps a slightly wider patch.
    const radius = fine ? Math.max(1, Math.min(2, Math.round(cubeH * 0.012))) : 1;
    const samples = isoCellPoints(clamped, n).map(([x, y]) => sampleIsoRGB(image, x, y, A, radius));
    const sc = colourConsistency(samples, expectedColors);
    return { pts: clamped, score: sc.score, good: sc.good };
  };
  const toPoints = (g: LiveGuide): Pt[] => {
    const c = clampLiveGuide(g, A);
    return guideVertices(c).map(([x, y]) => [x + c.dx, y + c.dy] as Pt);
  };

  /* ---- Stage 1: fit a rigid cube pose (yaw, pitch, roll, size, perspective, offset) ---- */
  const startGuide = start ? clampLiveGuide(start, A) : null;
  const baseF = 0.2143;
  const baseP = 0.18;

  const clampPose = (q: Pose): Pose => ({
    yaw: Math.min(-0.15, Math.max(-1.4, q.yaw)),
    pitch: Math.min(1.2, Math.max(0.08, q.pitch)),
    roll: Math.min(0.75, Math.max(-0.75, q.roll)),
    f: Math.min(0.5, Math.max(0.08, q.f)),
    p: Math.min(0.36, Math.max(0.02, q.p)),
    tx: Math.min(A / 2, Math.max(-A / 2, q.tx)),
    ty: Math.min(0.5, Math.max(-0.5, q.ty)),
  });
  const steps: Record<keyof Pose, number> = { yaw: 0.24, pitch: 0.22, roll: 0.12, f: 0.035, p: 0.06, tx: 0.06, ty: 0.06 };
  const keys: (keyof Pose)[] = ["yaw", "pitch", "roll", "f", "p", "tx", "ty"];

  const climbPose = (seed: Pose) => {
    let cur = clampPose(seed);
    let curEval = evaluate(poseVertices(cur), false);
    const step = { ...steps };
    for (let level = 0; level < 3 && budgetLeft(); level++) {
      for (let pass = 0; pass < 3; pass++) {
        if (!budgetLeft()) break;
        let bestQ: Pose | null = null;
        let bestE = curEval;
        for (const key of keys) {
          for (const dir of [1, -1]) {
            const q = clampPose({ ...cur, [key]: cur[key] + dir * step[key] } as Pose);
            if (q[key] === cur[key]) continue;
            const ev = evaluate(poseVertices(q), false);
            if (ev.score > bestE.score + 1e-4) {
              bestE = ev;
              bestQ = q;
            }
          }
        }
        // Coupled yaw/pitch moves follow the cube's silhouette diagonal better than either axis alone.
        for (const dy of [1, -1]) {
          for (const dp of [1, -1]) {
            const q = clampPose({ ...cur, yaw: cur.yaw + dy * step.yaw, pitch: cur.pitch + dp * step.pitch });
            const ev = evaluate(poseVertices(q), false);
            if (ev.score > bestE.score + 1e-4) {
              bestE = ev;
              bestQ = q;
            }
          }
        }
        if (!bestQ) break;
        cur = bestQ;
        curEval = bestE;
      }
      for (const key of keys) step[key] *= 0.5;
    }
    return { pose: cur, pts: curEval.pts, score: curEval.score };
  };

  let bestPose = null as Pose | null;
  let bestPts = null as Pt[] | null;
  let bestScore = -1;
  const trySeed = (seed: Pose): boolean => {
    const res = climbPose(seed);
    if (res.score > bestScore) {
      bestScore = res.score;
      bestPose = res.pose;
      bestPts = res.pts;
    }
    return bestScore >= 0.86;
  };

  /* Fast pass: the usual way to hold a cube in front of a phone (U, F and R visible). These
     seeds are cheap and usually lock in a few milliseconds; the global scan below only runs
     when the cube is off-centre, larger/smaller or held at an unusual angle. */

  /* When the live cube locator found the cube's bounding box, seed the pose search at that
     exact place and size: the user no longer has to keep the cube inside a fixed framing. */
  const quick: Pose[] = [];
  if (hint && hint.w > 0.03 && hint.h > 0.03) {
    const hx = (hint.x + hint.w / 2 - 0.5) * A;
    const hy = hint.y + hint.h / 2 - 0.5;
    const rolls = [0, 0.16, -0.16];
    if (startGuide && Math.abs(startGuide.rot) > 0.02) rolls.unshift(startGuide.rot);
    for (const yaw of [-0.7, -0.85, -0.55, -0.42, -1.0]) {
      for (const pitch of [0.5, 0.38, 0.64]) {
        for (const roll of rolls) {
          // Solve the edge scale so the projected cube fills the height of the detected box.
          const unit = poseVertices({ yaw, pitch, roll, f: 1, p: baseP, tx: 0, ty: 0 });
          let minY = Infinity;
          let maxY = -Infinity;
          for (const [, y] of unit) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
          const f = Math.min(0.34, Math.max(0.06, hint.h / Math.max(0.2, maxY - minY)));
          quick.push({ yaw, pitch, roll, f, p: baseP, tx: hx, ty: hy });
        }
      }
    }
  }
  if (startGuide) {
    quick.push({
      yaw: -0.7,
      pitch: 0.5,
      roll: startGuide.rot,
      f: Math.min(Math.min(0.25, A / 2.7), baseF * startGuide.scale),
      p: baseP,
      tx: startGuide.dx,
      ty: startGuide.dy,
    });
  }
  if (!hint) {
    for (const yaw of [-0.7, -0.85, -0.55, -0.4]) {
      for (const pitch of [0.5, 0.36, 0.66]) {
        for (const roll of [0, 0.18, -0.18]) quick.push({ yaw, pitch, roll, f: baseF, p: baseP, tx: 0, ty: 0 });
      }
    }
  }
  let done = false;
  for (const seed of quick) {
    if (!budgetLeft()) break;
    if (trySeed(seed)) {
      done = true;
      break;
    }
  }

  /* Global coarse scan: scanning the plausible pose range on a grid and keeping the best
     basins is far more reliable than hill-climbing one seed when the fast pass missed. */
  if (!done) {
    const grid: { q: Pose; score: number }[] = [];
    const yaws = [-0.9, -0.72, -0.54, -0.36];
    const pitches = [0.24, 0.42, 0.6, 0.78];
    const rolls = [-0.16, 0, 0.16];
    const maxF = Math.min(0.25, A / 2.7);
    const fSeeds = [maxF * 0.7, maxF * 0.95];
    const offsets = [-0.6, 0, 0.6];
    scan: for (const yaw of yaws) {
      for (const pitch of pitches) {
        for (const roll of rolls) {
          for (const f of fSeeds) {
            const reachX = Math.max(0.01, A / 2 - 1.3 * f);
            const reachY = Math.max(0.01, 0.5 - 1.5 * f);
            for (const ox of offsets) {
              for (const oy of offsets) {
                if (!budgetLeft()) break scan;
                const q: Pose = { yaw, pitch, roll, f, p: baseP, tx: ox * reachX, ty: oy * reachY };
                grid.push({ q, score: evaluate(poseVertices(q), false).score });
              }
            }
          }
        }
      }
    }
    grid.sort((a, b) => b.score - a.score);
    // Pick the best seeds that are not all in the same pose neighbourhood.
    const picked: Pose[] = [];
    for (const item of grid) {
      if (picked.length >= 8) break;
      const q = item.q;
      const near = picked.some(
        (p) =>
          Math.abs(p.yaw - q.yaw) < 0.12 &&
          Math.abs(p.pitch - q.pitch) < 0.12 &&
          Math.abs(p.roll - q.roll) < 0.1 &&
          Math.abs(p.tx - q.tx) < 0.12 &&
          Math.abs(p.ty - q.ty) < 0.12 &&
          Math.abs(p.f - q.f) < 0.03,
      );
      if (!near) picked.push(q);
    }
    for (const seed of picked) {
      if (!budgetLeft()) break;
      if (trySeed(seed)) break;
    }
  }
  if (!bestPts || !bestPose) return null;
  const dbg = (globalThis as { __ALIGN_DEBUG__?: boolean }).__ALIGN_DEBUG__;
  if (dbg) console.log("[align] stage1", bestScore.toFixed(3), JSON.stringify(bestPose));

  /* ---- Stage 2: per-vertex warp to absorb foreshortening, lens and pose bias ---- */
  // The final goal is the real pipeline gate: sampled cells classified against the palette
  // built from the very same frame. The colour-consistency score breaks the discrete
  // plateaus of that gate so the hill-climb can descend smoothly towards the optimum.
  const agreementEval = (pts: Pt[]) => {
    const clamped = clampPts(pts);
    const faces: CalibrationFace[] = ISO_FACE_KEYS.map(([face, keys]) => ({
      face,
      quad: keys.map((k) => [0.5 + clamped[k][0] / A, 0.5 + clamped[k][1]] as Pt) as Quad,
    }));
    const raw: FaceRawSamples = {};
    for (const f of faces) raw[f.face] = sampleFaceRGB(image, f.quad as Quad, n);
    const palette = calibratePalette(n, faces, expected, raw);
    const classified = classifyFaceSamples(raw, palette);
    const quality = calibrationQuality(classified, expected, LIVE_FACES, n);
    // Reuse the very samples that were already read for the palette instead of sampling
    // the same cells a second time with the slower iso-grid path.
    const flat: (RGB | null)[] = [];
    for (const f of LIVE_FACES) {
      const cell = raw[f];
      for (let i = 0; i < n * n; i++) flat.push(cell && cell[i] ? cell[i] : null);
    }
    const consistency = colourConsistency(flat, expectedColors).score;
    return { pts: clamped, quality, score: quality.matched + 0.5 * consistency, raw, palette, classified };
  };
  let cur = bestPts;
  let curEval = agreementEval(cur);
  let agreementEvals = 1;
  const MAX_AGREEMENT_EVALS = 340;
  if (dbg) console.log("[align] stage2 start", curEval.score.toFixed(3), JSON.stringify(curEval.quality));
  for (const step of [0.03, 0.015, 0.007, 0.003, 0.0015]) {
    if (agreementEvals >= MAX_AGREEMENT_EVALS) break;
    for (let pass = 0; pass < 5; pass++) {
      let improved = false;
      for (let k = 0; k < cur.length * 2 && agreementEvals < MAX_AGREEMENT_EVALS; k++) {
        const vi = k >> 1;
        const axis = k & 1;
        for (const dir of [1, -1]) {
          const cand: Pt[] = cur.map((p, i) =>
            i === vi ? [p[0] + (axis === 0 ? dir * step : 0), p[1] + (axis === 0 ? 0 : dir * step)] : p,
          );
          agreementEvals++;
          const ev = agreementEval(cand);
          if (ev.score > curEval.score + 1e-4) {
            cur = ev.pts;
            curEval = ev;
            improved = true;
            break;
          }
        }
      }
      if (!improved || agreementEvals >= MAX_AGREEMENT_EVALS) break;
    }
  }

  if (dbg) {
    const truthPts = JSON.parse(JSON.stringify(cur));
    console.log("[align] stage2 end", curEval.score.toFixed(3), JSON.stringify(curEval.quality), JSON.stringify(truthPts.map((p: Pt) => p.map((v) => +v.toFixed(3)))));
  }
  const warp: Pt[] = cur.map(([x, y], i) => [x - ISO_KEYS[i][0], y - ISO_KEYS[i][1]]);
  const guide = clampLiveGuide({ scale: 1, dx: 0, dy: 0, rot: 0, warp }, A);
  const faces = liveCameraCalibration(guide.scale, guide.dx, guide.dy, A, guide.rot, guide.warp);
  const raw = sampleCalibrationRGB(image, faces, n);
  const palette = calibratePalette(n, faces, expected, raw);
  const classified = classifyFaceSamples(raw, palette);
  const quality = calibrationQuality(classified, expected, LIVE_FACES, n);
  const finalEval = evaluate(toPoints(guide), true);
  return {
    guide,
    score: finalEval.score,
    good: finalEval.good,
    cells: expectedColors.length,
    raw,
    palette,
    classified,
    quality,
  };
}
