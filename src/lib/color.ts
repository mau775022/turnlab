import type { CalibrationFace, Face } from "../../shared/types";
import { FACE_INDEX, type FaceLetter } from "./cubeState";
import { quadPoint, type Quad, type RGB } from "./vision";

/**
 * Colour science for the live cube scanner.
 *
 * Sticker classification happens in CIELAB (perceptually uniform) instead of raw RGB, so
 * lighting changes mostly move lightness and leave hue/chroma comparable. Every frame is
 * normalised for exposure (and warm/cool white balance when a white sticker is visible),
 * patches are sampled with a glare mask that discards blown-out specular pixels, and each
 * facelet gets a confidence derived from its distance to the closest palette entry and the
 * margin over the runner-up (red vs. orange is the classic ambiguity).
 *
 * Profiles are stored in localStorage: a standard preset works out of the box and the
 * optional one-tap auto-calibration adapts the palette to the phone's camera.
 */

export type { RGB };
export type FaceName = Face | FaceLetter;

export interface Lab {
  L: number;
  a: number;
  b: number;
}

/* ------------------------------------------------------------------ */
/* sRGB ↔ CIELAB (D65)                                                 */
/* ------------------------------------------------------------------ */

function toLinear(channel: number): number {
  const v = Math.min(255, Math.max(0, channel)) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function fromLinear(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

export function rgbToLab(rgb: RGB): Lab {
  const r = toLinear(rgb[0]);
  const g = toLinear(rgb[1]);
  const b = toLinear(rgb[2]);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export function labToRgb(lab: Lab): RGB {
  const fy = (lab.L + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;
  const inv = (t: number) => {
    const t3 = t * t * t;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
  };
  const x = inv(fx) * 0.95047;
  const y = inv(fy);
  const z = inv(fz) * 1.08883;
  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const b = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [fromLinear(r), fromLinear(g), fromLinear(b)];
}

export function deltaE(a: Lab, b: Lab): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function chroma(lab: Lab): number {
  return Math.sqrt(lab.a * lab.a + lab.b * lab.b);
}

/* ------------------------------------------------------------------ */
/* Standard Western palette (U white, R red, F green, D yellow, L orange, B blue) */
/* ------------------------------------------------------------------ */

export const STANDARD_STICKER_RGB: RGB[] = [
  [244, 244, 242], // U · white
  [196, 30, 58], // R · red
  [0, 158, 96], // F · green
  [255, 213, 0], // D · yellow
  [255, 88, 0], // L · orange
  [0, 81, 186], // B · blue
];

export const STANDARD_PALETTE_LAB: Lab[] = STANDARD_STICKER_RGB.map(rgbToLab);
export const COLOR_NAMES = ["Blanco", "Rojo", "Verde", "Amarillo", "Naranja", "Azul"];

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/* Linear-space helpers: exposure and white balance are physical gains on light, so they
 * are applied to linear RGB before converting to CIELAB. */
function toLinearRGB(rgb: RGB): [number, number, number] {
  return [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])];
}

function fromLinearRGB(lin: [number, number, number]): RGB {
  return [fromLinear(lin[0]), fromLinear(lin[1]), fromLinear(lin[2])];
}

const WHITE_LIN = toLinearRGB(STANDARD_STICKER_RGB[0]);
const PALETTE_LIN = STANDARD_STICKER_RGB.map((c) => toLinearRGB(c));
const REF_LIN_MEDIAN: [number, number, number] = [0, 1, 2].map((ch) =>
  median(PALETTE_LIN.map((c) => c[ch])),
) as [number, number, number];

/* ------------------------------------------------------------------ */
/* Illumination compensation                                           */
/* ------------------------------------------------------------------ */

export interface Illumination {
  /** Per-channel linear RGB gains (exposure × white balance). */
  gain: RGB;
  /** What the estimate was anchored on: the white sticker or the grey-world median. */
  anchor: "white" | "grey";
}

export const NEUTRAL_ILLUMINATION: Illumination = { gain: [1, 1, 1], anchor: "grey" };

function clampGain(v: number, lo = 0.35, hi = 3.2): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 1;
}

/**
 * Estimates exposure and white balance from the raw sticker patches of a frame.
 * A bright, nearly neutral patch is almost certainly the white sticker (or a white
 * reflection surface), so it anchors the gains exactly: observed white → reference white.
 * Without a white reference, a grey-world assumption maps the median observed channel to
 * the median of the standard palette.
 */
export function estimateIllumination(rgbs: RGB[]): Illumination {
  if (rgbs.length === 0) return { gain: [1, 1, 1], anchor: "grey" };
  let white: { rgb: RGB; lum: number; neutral: number } | null = null;
  for (const rgb of rgbs) {
    const max = Math.max(rgb[0], rgb[1], rgb[2]);
    const min = Math.min(rgb[0], rgb[1], rgb[2]);
    if (max < 110) continue;
    const spread = (max - min) / Math.max(1, max);
    if (spread > 0.22) continue;
    const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    if (!white || lum > white.lum) white = { rgb, lum, neutral: spread };
  }
  if (white) {
    const lin = toLinearRGB(white.rgb);
    return {
      gain: [
        clampGain(WHITE_LIN[0] / Math.max(0.02, lin[0])),
        clampGain(WHITE_LIN[1] / Math.max(0.02, lin[1])),
        clampGain(WHITE_LIN[2] / Math.max(0.02, lin[2])),
      ],
      anchor: "white",
    };
  }
  const lin = rgbs.map(toLinearRGB);
  const gain = [0, 1, 2].map((ch) => {
    const med = median(lin.map((c) => c[ch]));
    return clampGain(REF_LIN_MEDIAN[ch] / Math.max(0.02, med), 0.45, 2.8);
  }) as RGB;
  return { gain, anchor: "grey" };
}

/** Applies the illumination gains in linear RGB and returns the corrected sRGB triple. */
export function applyIllumination(rgb: RGB, illum: Illumination): RGB {
  const lin = toLinearRGB(rgb);
  return fromLinearRGB([
    lin[0] * illum.gain[0],
    lin[1] * illum.gain[1],
    lin[2] * illum.gain[2],
  ]);
}

/** Exposure/white-balance corrected CIELAB sample. */
export function normalizeLab(rgb: RGB, illum: Illumination): Lab {
  return rgbToLab(applyIllumination(rgb, illum));
}

/* ------------------------------------------------------------------ */
/* Patch sampling with glare mask                                      */
/* ------------------------------------------------------------------ */

export interface PatchStats {
  /** Mean RGB of the usable (non-glare, non-black) pixels. */
  rgb: RGB;
  rawLab: Lab;
  /** Normalised Lab (filled by analyzeFaces; equals rawLab before normalisation). */
  lab: Lab;
  /** Fraction of pixels discarded as specular glare (blown-out, low chroma). */
  glare: number;
  /** Fraction of pixels discarded as near-black. */
  dark: number;
  /** False when too few pixels survived (cell unreadable). */
  ok: boolean;
}

/** Max patch radius in pixels; keeps sampling inside a sticker on the 320 px frame. */
export const PATCH_RADIUS_MAX = 7;

/**
 * Samples a small square patch around a normalised frame position (cx, cy ∈ 0..1).
 * Blown-out specular highlights (channel at clipping and low chroma) and near-black
 * pixels (plastic gaps, fingers in shadow) are excluded from the mean, which is what lets
 * glossy stickerless cubes survive a bright window reflection on part of a sticker.
 */
export function samplePatch(image: ImageData, cx: number, cy: number, radius: number): PatchStats {
  const w = image.width;
  const h = image.height;
  const data = image.data;
  const px = Math.round(cx * w);
  const py = Math.round(cy * h);
  const r = Math.max(1, Math.min(PATCH_RADIUS_MAX, Math.round(radius)));
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let valid = 0;
  let glare = 0;
  let dark = 0;
  let total = 0;
  for (let dy = -r; dy <= r; dy++) {
    const y = py + dy;
    const yok = y >= 0 && y < h;
    for (let dx = -r; dx <= r; dx++) {
      const x = px + dx;
      if (!yok || x < 0 || x >= w) continue;
      total++;
      const i = (y * w + x) * 4;
      const pr = data[i];
      const pg = data[i + 1];
      const pb = data[i + 2];
      const max = pr > pg ? (pr > pb ? pr : pb) : pg > pb ? pg : pb;
      const min = pr < pg ? (pr < pb ? pr : pb) : pg < pb ? pg : pb;
      // Specular highlight: almost clipped white with no hue (a yellow sticker at max
      // light still has a large red-green gap; a reflection is neutral).
      if (max >= 250 && max - min <= 20) {
        glare++;
        continue;
      }
      if (max < 24) {
        dark++;
        continue;
      }
      sr += pr;
      sg += pg;
      sb += pb;
      valid++;
    }
  }
  const totalSafe = Math.max(1, total);
  let ok = valid >= Math.max(2, Math.ceil(total * 0.3));
  let rgb: RGB = ok ? [sr / valid, sg / valid, sb / valid] : [0, 0, 0];

  // The whole patch is clipped white. That is either a white sticker under a bright lamp
  // / a clipped over-exposed frame, or a blown-out specular reflection covering the cell.
  // Look at a thin ring outside the patch: a white sticker keeps clipping around it,
  // whereas a reflection sits on coloured plastic or dark gaps.
  if (!ok && glare >= Math.max(2, Math.ceil(total * 0.5))) {
    let ringTotal = 0;
    let ringWhite = 0;
    for (let dy = -(r + 1); dy <= r + 1; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -(r + 1); dx <= r + 1; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (d <= r) continue;
        ringTotal++;
        const i = (y * w + x) * 4;
        const pr = data[i];
        const pg = data[i + 1];
        const pb = data[i + 2];
        const mx = pr > pg ? (pr > pb ? pr : pb) : pg > pb ? pg : pb;
        const mn = pr < pg ? (pr < pb ? pr : pb) : pg < pb ? pg : pb;
        if (mx >= 250 && mx - mn <= 20) ringWhite++;
      }
    }
    if (ringTotal > 0 && ringWhite / ringTotal >= 0.5) {
      ok = true;
      rgb = [252, 252, 250];
    }
  }

  const rawLab = rgbToLab(rgb);
  return {
    rgb,
    rawLab,
    lab: { ...rawLab },
    glare: glare / totalSafe,
    dark: dark / totalSafe,
    ok,
  };
}

/* ------------------------------------------------------------------ */
/* Classification                                                      */
/* ------------------------------------------------------------------ */

export interface LabMatch {
  /** Colour index 0..5, or -1 when the sample is too far from every palette entry. */
  color: number;
  /** 0..1 confidence combining distance fit and separation from the runner-up. */
  confidence: number;
  distance: number;
  /** Difference in ΔE between the best and the second-best palette colour. */
  margin: number;
}

/** Maximum ΔE accepted as a valid sticker colour (rejects skin, wood, shadows…). */
export const MAX_MATCH_DISTANCE = 32;
/** Cells below this confidence are flagged as doubtful and can be fixed with one click. */
export const DOUBTFUL_CONFIDENCE = 0.55;

export function classifyLab(lab: Lab, palette: Lab[], maxDistance = MAX_MATCH_DISTANCE): LabMatch {
  let best = -1;
  let d1 = Infinity;
  let d2 = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const d = deltaE(lab, palette[i]);
    if (d < d1) {
      d2 = d1;
      d1 = d;
      best = i;
    } else if (d < d2) {
      d2 = d;
    }
  }
  if (best < 0 || !Number.isFinite(d1) || d1 > maxDistance) {
    return { color: -1, confidence: 0, distance: Number.isFinite(d1) ? d1 : maxDistance, margin: 0 };
  }
  // Quadratic fit: small distances (typical of a well-lit sticker) keep high confidence,
  // while approaching the rejection radius falls off quickly.
  const ratio = d1 / maxDistance;
  const fit = Math.max(0, 1 - ratio * ratio);
  // Separation from the runner-up: red vs. orange is the classic near-tie.
  const sep = Number.isFinite(d2) ? Math.max(0, (d2 - d1) / (d2 + 4)) : 1;
  const raw = fit * Math.min(1, Math.max(0.3, 0.35 + sep * 1.15));
  return {
    color: best,
    confidence: Math.round(Math.max(0, Math.min(1, raw)) * 100) / 100,
    distance: d1,
    margin: Number.isFinite(d2) ? d2 - d1 : maxDistance,
  };
}

/* ------------------------------------------------------------------ */
/* Reading the guide faces from an ImageData frame                     */
/* ------------------------------------------------------------------ */

export interface CellRead {
  /** Colour index 0..5 (0 white, 1 red, 2 green, 3 yellow, 4 orange, 5 blue) or -1 unknown. */
  color: number;
  /** 0..1 classification confidence. */
  confidence: number;
}

export interface FaceCells {
  face: FaceLetter;
  cells: CellRead[];
  /** Normalised Lab of every cell (null when the patch was unreadable). */
  labs: (Lab | null)[];
  /** Mean glare fraction of the face (0..1). */
  glare: number;
}

export interface FrameReadout {
  faces: FaceCells[];
  known: number;
  total: number;
  /** Mean confidence of the known cells (0 when none). */
  confidence: number;
  /** Number of distinct colours read in the frame. */
  diversity: number;
  /** Mean glare fraction across sampled cells. */
  glare: number;
  illumination: Illumination;
}

function cellRadiusPx(quad: Quad, n: number, w: number, h: number): number {
  const edge = (a: [number, number], b: [number, number]) => Math.hypot((b[0] - a[0]) * w, (b[1] - a[1]) * h);
  const avg = (edge(quad[0], quad[1]) + edge(quad[3], quad[2]) + edge(quad[0], quad[3]) + edge(quad[1], quad[2])) / 4;
  const cellPx = avg / n;
  return Math.max(1, Math.min(PATCH_RADIUS_MAX, Math.floor(cellPx * 0.24)));
}

/** Reads raw patches of one face quad. */
export function readFacePatches(image: ImageData, face: FaceLetter, quad: Quad, n: number): PatchStats[] {
  const radius = cellRadiusPx(quad, n, image.width, image.height);
  const out: PatchStats[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const [cx, cy] = quadPoint(quad, (c + 0.5) / n, (r + 0.5) / n);
      out.push(samplePatch(image, cx, cy, radius));
    }
  }
  return out;
}

/**
 * Reads and classifies every face of the guide in one frame:
 * 1. sample all patches with the glare mask,
 * 2. estimate exposure / white balance from the readable patches,
 * 3. normalise every Lab sample and classify it against the colour profile.
 */
export function analyzeFaces(
  image: ImageData,
  faces: CalibrationFace[],
  n: number,
  profile: ColorProfile,
  maxDistance = MAX_MATCH_DISTANCE,
  fallbackIllumination?: Illumination | null,
): FrameReadout {
  const raw = faces
    .filter((f) => f.quad.length === 4)
    .map((f) => ({ face: f.face as FaceLetter, patches: readFacePatches(image, f.face as FaceLetter, f.quad as Quad, n) }));
  const usable = raw.flatMap((f) => f.patches.filter((p) => p.ok).map((p) => p.rgb));
  const estimated = estimateIllumination(usable);
  // Single-face reads (6-face scan) may show no white sticker at all; the grey-world
  // estimate is biased by that face's sticker mix, so keep the white-anchored gains from
  // earlier faces/frames when available.
  const illumination =
    estimated.anchor === "grey" && fallbackIllumination && fallbackIllumination.anchor === "white"
      ? fallbackIllumination
      : estimated;
  const out: FaceCells[] = [];
  let known = 0;
  let total = 0;
  let confSum = 0;
  let glareSum = 0;
  const seen = new Set<number>();
  for (const { face, patches } of raw) {
    const cells: CellRead[] = [];
    const labs: (Lab | null)[] = [];
    let faceGlare = 0;
    for (const patch of patches) {
      total++;
      faceGlare += patch.glare;
      if (!patch.ok) {
        cells.push({ color: -1, confidence: 0 });
        labs.push(null);
        continue;
      }
      const lab = normalizeLab(patch.rgb, illumination);
      patch.lab = lab;
      labs.push(lab);
      const match = classifyLab(lab, profile.palette, maxDistance);
      cells.push({ color: match.color, confidence: match.confidence });
      if (match.color >= 0) {
        known++;
        confSum += match.confidence;
        seen.add(match.color);
      }
    }
    glareSum += faceGlare;
    out.push({ face, cells, labs, glare: patches.length ? faceGlare / patches.length : 0 });
  }
  return {
    faces: out,
    known,
    total,
    confidence: known ? confSum / known : 0,
    diversity: seen.size,
    glare: total ? glareSum / total : 0,
    illumination,
  };
}

/** Converts a frame readout to the compact `cells` map used by the tracker. */
export function readoutCells(readout: FrameReadout): Partial<Record<FaceLetter, CellRead[]>> {
  const out: Partial<Record<FaceLetter, CellRead[]>> = {};
  for (const f of readout.faces) out[f.face] = f.cells;
  return out;
}

/** Presence sample derived from a frame readout (feed it to PresenceGate). */
export function presenceSample(readout: FrameReadout) {
  return {
    known: readout.known,
    total: readout.total,
    confidence: readout.confidence,
    diversity: readout.diversity,
    glare: readout.glare,
  };
}

/* ------------------------------------------------------------------ */
/* Persistent colour profiles                                          */
/* ------------------------------------------------------------------ */

export type ProfileKind = "standard" | "auto" | "custom";

export interface ColorProfile {
  version: 2;
  kind: ProfileKind;
  /** Reference palette (6 CIELAB entries in canonical lighting). */
  palette: Lab[];
  updatedAt: number;
}

export const COLOR_PROFILE_KEY = "turnlab.colorProfile.v2";

export function standardProfile(): ColorProfile {
  return { version: 2, kind: "standard", palette: STANDARD_PALETTE_LAB.map((c) => ({ ...c })), updatedAt: 0 };
}

function clampLab(lab: Lab): Lab {
  const num = (v: unknown, lo: number, hi: number) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : 0);
  return { L: num(lab?.L, -20, 115), a: num(lab?.a, -130, 130), b: num(lab?.b, -130, 130) };
}

/** Validates untrusted data (localStorage, tests) and falls back to the standard preset. */
export function sanitizeProfile(raw: unknown): ColorProfile {
  if (!raw || typeof raw !== "object") return standardProfile();
  const obj = raw as Partial<ColorProfile>;
  if (!Array.isArray(obj.palette) || obj.palette.length !== 6) return standardProfile();
  const palette: Lab[] = [];
  for (const entry of obj.palette) {
    if (!entry || typeof entry !== "object") return standardProfile();
    const lab = clampLab(entry as Lab);
    if (!Number.isFinite(Number((entry as Lab).L))) return standardProfile();
    palette.push(lab);
  }
  const kind: ProfileKind = obj.kind === "auto" || obj.kind === "custom" ? obj.kind : "standard";
  return { version: 2, kind, palette, updatedAt: Number.isFinite(Number(obj.updatedAt)) ? Number(obj.updatedAt) : 0 };
}

type ProfileStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): ProfileStorage | null {
  try {
    const store = (globalThis as { localStorage?: ProfileStorage }).localStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

export function loadColorProfile(storage: ProfileStorage | null = defaultStorage()): ColorProfile {
  try {
    const raw = storage?.getItem(COLOR_PROFILE_KEY);
    if (!raw) return standardProfile();
    return sanitizeProfile(JSON.parse(raw));
  } catch {
    return standardProfile();
  }
}

export function saveColorProfile(profile: ColorProfile, storage: ProfileStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(COLOR_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    /* storage may be blocked (private mode) */
  }
}

export function clearColorProfile(storage: ProfileStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(COLOR_PROFILE_KEY);
  } catch {
    /* ignore */
  }
}

export function profileKindLabel(kind: ProfileKind): string {
  return kind === "auto" ? "Auto-calibrado" : kind === "custom" ? "Ajustado a mano" : "Estándar";
}

/**
 * One-tap auto-calibration: the centre sticker of every face is always that face's colour
 * on a valid cube, so a single view with U/F/R visible (or a finished 6-face scan) is
 * enough to adapt three or six palette entries to the phone camera. Colours that were not
 * seen inherit the average offset of the seen ones, so they stay usable until shown.
 */
export function autoCalibrateProfile(
  readouts: FrameReadout[],
  base: ColorProfile = standardProfile(),
): { profile: ColorProfile; seen: number[] } | null {
  const sums = Array.from({ length: 6 }, () => ({ L: 0, a: 0, b: 0, n: 0 }));
  const perFace = new Map<number, { L: number; a: number; b: number; n: number }>();
  for (const readout of readouts) {
    for (const face of readout.faces) {
      const color = FACE_INDEX[face.face];
      if (color === undefined) continue;
      const side = Math.round(Math.sqrt(face.cells.length));
      const center = Math.floor(side / 2) * side + Math.floor(side / 2);
      const lab = face.labs[center];
      // Only the raw (normalised) Lab matters here: the centre of the face is that face's
      // colour even when the current palette was too far off to classify it.
      if (!lab) continue;
      const acc = perFace.get(color) ?? { L: 0, a: 0, b: 0, n: 0 };
      acc.L += lab.L;
      acc.a += lab.a;
      acc.b += lab.b;
      acc.n += 1;
      perFace.set(color, acc);
    }
  }
  const seen: number[] = [];
  for (const [color, acc] of perFace) {
    if (acc.n === 0) continue;
    sums[color] = acc;
    seen.push(color);
  }
  if (seen.length === 0) return null;
  seen.sort((a, b) => a - b);
  const palette = base.palette.map((c) => ({ ...c }));
  let dL = 0;
  let da = 0;
  let db = 0;
  for (const color of seen) {
    const avg = clampLab({ L: sums[color].L / sums[color].n, a: sums[color].a / sums[color].n, b: sums[color].b / sums[color].n });
    dL += avg.L - base.palette[color].L;
    da += avg.a - base.palette[color].a;
    db += avg.b - base.palette[color].b;
    palette[color] = avg;
  }
  dL = (dL / seen.length) * 0.85;
  da = (da / seen.length) * 0.85;
  db = (db / seen.length) * 0.85;
  for (let c = 0; c < 6; c++) {
    if (seen.includes(c)) continue;
    const std = STANDARD_PALETTE_LAB[c];
    palette[c] = clampLab({ L: std.L + dL, a: std.a + da, b: std.b + db });
  }
  return {
    profile: { version: 2, kind: "auto", palette, updatedAt: Date.now() },
    seen,
  };
}

/** Fine-tunes one palette entry (only reachable from the collapsed "ajuste fino" panel). */
export function tuneProfileColor(profile: ColorProfile, color: number, delta: Partial<Lab>): ColorProfile {
  if (color < 0 || color > 5) return profile;
  const palette = profile.palette.map((c) => ({ ...c }));
  palette[color] = clampLab({
    L: palette[color].L + (delta.L ?? 0),
    a: palette[color].a + (delta.a ?? 0),
    b: palette[color].b + (delta.b ?? 0),
  });
  return { version: 2, kind: "custom", palette, updatedAt: Date.now() };
}

/** Representative sRGB swatch of a palette entry (for profile UI). */
export function paletteSwatch(profile: ColorProfile, color: number): string {
  const rgb = labToRgb(profile.palette[color] ?? STANDARD_PALETTE_LAB[0]);
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

export type { Face };
