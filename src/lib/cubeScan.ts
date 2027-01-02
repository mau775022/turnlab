import { CubeState, FACE_INDEX, FACES, type FaceLetter } from "./cubeState";
import { DOUBTFUL_CONFIDENCE, type CellRead } from "./color";

/**
 * Six-face scan session, fusion and consistency validation.
 *
 * Each face read carries a confidence. Readings of the same face are fused by keeping the
 * best one (a fresh, sharper view replaces a poor earlier read; a blurry or low-confidence
 * re-read never overwrites a good face). Before a scanned state can drive the tracker or
 * the solver, `validateCube` checks what can be checked without solving: colour counts,
 * centres, valid corner/edge pieces, orientation sums and permutation parity.
 */

export type { CellRead };

export interface FaceScan {
  face: FaceLetter;
  cells: CellRead[];
  at?: number;
}

export type CubeFacelets = (number | null)[];

/** Scan order: the three faces visible together first (U, F, R), then the hidden ones. */
export const SCAN_ORDER: FaceLetter[] = ["U", "F", "R", "D", "L", "B"];

export function isDoubtful(cell: CellRead | undefined | null): boolean {
  return !cell || cell.color < 0 || cell.confidence < DOUBTFUL_CONFIDENCE;
}

function meanConfidence(cells: CellRead[]): number {
  if (cells.length === 0) return 0;
  let sum = 0;
  let known = 0;
  for (const c of cells) {
    if (c.color >= 0) {
      sum += Math.max(0, Math.min(1, c.confidence));
      known++;
    }
  }
  return known ? sum / known : 0;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface CubeValidation {
  ok: boolean;
  complete: boolean;
  errors: string[];
  warnings: string[];
  /** Number of facelets per colour (index 0..5). */
  counts: number[];
  known: number;
  total: number;
  doubtful: number;
  summary: string;
}

const FACE_OF_COLOR = FACES;

/**
 * Cubie positions in the standard Kociemba facelet order, matching the facelet layout of
 * `cubeState.ts` (U row 0 = back, R col 0 = front, F col 0 = left, D row 0 = front,
 * L col 0 = back, B col 0 = right). Corner slots are ordered cyclically (U/D facelet,
 * then R/L, then F/B) so that the index of the U/D colour is the standard twist 0/1/2
 * and the sum over all corners is invariant under legal moves.
 *
 * Corner row/col are flags: 0 = first row/col, 1 = last (works for any n ≥ 2).
 * Edge positions are absolute 3×3 coordinates (edges are only checked for n = 3).
 */
const CORNER_SLOTS: { name: string; slots: [FaceLetter, number, number][] }[] = [
  { name: "URF", slots: [["U", 1, 1], ["R", 0, 0], ["F", 0, 1]] },
  { name: "UFL", slots: [["U", 1, 0], ["F", 0, 0], ["L", 0, 1]] },
  { name: "ULB", slots: [["U", 0, 0], ["L", 0, 0], ["B", 0, 1]] },
  { name: "UBR", slots: [["U", 0, 1], ["B", 0, 0], ["R", 0, 1]] },
  { name: "DFR", slots: [["D", 0, 1], ["F", 1, 1], ["R", 1, 0]] },
  { name: "DLF", slots: [["D", 0, 0], ["L", 1, 1], ["F", 1, 0]] },
  { name: "DBL", slots: [["D", 1, 0], ["B", 1, 1], ["L", 1, 0]] },
  { name: "DRB", slots: [["D", 1, 1], ["R", 1, 1], ["B", 1, 0]] },
];

const EDGE_SLOTS: { name: string; slots: [FaceLetter, number, number][] }[] = [
  { name: "UR", slots: [["U", 1, 2], ["R", 0, 1]] },
  { name: "UF", slots: [["U", 2, 1], ["F", 0, 1]] },
  { name: "UL", slots: [["U", 1, 0], ["L", 0, 1]] },
  { name: "UB", slots: [["U", 0, 1], ["B", 0, 1]] },
  { name: "DR", slots: [["D", 1, 2], ["R", 2, 1]] },
  { name: "DF", slots: [["D", 0, 1], ["F", 2, 1]] },
  { name: "DL", slots: [["D", 1, 0], ["L", 2, 1]] },
  { name: "DB", slots: [["D", 2, 1], ["B", 2, 1]] },
  { name: "FR", slots: [["F", 1, 2], ["R", 1, 0]] },
  { name: "FL", slots: [["F", 1, 0], ["L", 1, 2]] },
  { name: "BL", slots: [["B", 1, 2], ["L", 1, 0]] },
  { name: "BR", slots: [["B", 1, 0], ["R", 1, 2]] },
];

function cornerFacelets(slot: { slots: [FaceLetter, number, number][] }, n: number): number[] {
  const size = n * n;
  return slot.slots.map(([face, rf, cf]) => {
    const row = rf ? n - 1 : 0;
    const col = cf ? n - 1 : 0;
    return FACE_INDEX[face] * size + row * n + col;
  });
}

function edgeFacelets(slot: { slots: [FaceLetter, number, number][] }): number[] {
  return slot.slots.map(([face, row, col]) => FACE_INDEX[face] * 9 + row * 3 + col);
}

function colorSetKey(colors: (number | null)[]): string {
  if (colors.some((c) => c === null || c === undefined || c < 0 || c > 5)) return "";
  const sorted = (colors as number[]).slice().sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) return "";
  return sorted.join(",");
}

function pieceKey(slots: [FaceLetter, number, number][]): string {
  return slots
    .map(([face]) => FACE_INDEX[face])
    .sort((a, b) => a - b)
    .join(",");
}

function parity(perm: number[]): number {
  let inversions = 0;
  for (let i = 0; i < perm.length; i++) {
    for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inversions++;
  }
  return inversions % 2;
}

/**
 * Validates a cube state for the standard Western scheme (U white, R red, F green,
 * D yellow, L orange, B blue). Full cubie checks for 3×3 (and corner checks for 2×2);
 * for larger cubes only colour counts/centres are verified.
 */
export function validateCube(input: CubeState | (number | null)[], opts: { n?: number; conf?: number[] } = {}): CubeValidation {
  const source: (number | null)[] = input instanceof CubeState ? Array.from(input.f) : input.slice();
  const n = opts.n ?? (input instanceof CubeState ? input.n : Math.sqrt(source.length / 6));
  const size = n * n;
  const total = 6 * size;
  const errors: string[] = [];
  const warnings: string[] = [];
  const counts = [0, 0, 0, 0, 0, 0];
  let known = 0;
  for (const c of source) {
    if (c === null || c === undefined || c < 0 || c > 5) continue;
    known++;
    counts[c]++;
  }
  const complete = known === total;
  if (!Number.isInteger(n) || n < 2 || source.length !== total) {
    return {
      ok: false,
      complete: false,
      errors: ["Tamaño de cubo no soportado por el validador."],
      warnings,
      counts,
      known,
      total,
      doubtful: 0,
      summary: "No válido: tamaño de cubo no soportado.",
    };
  }
  if (!complete) errors.push(`Faltan ${total - known} pegatinas por leer.`);
  for (let c = 0; c < 6; c++) {
    if (counts[c] !== size) errors.push(`${FACE_OF_COLOR[c]} tiene ${counts[c]} pegatinas de ${COLOR_LABEL[c]} (deben ser ${size}).`);
  }
  // Centres (odd n only) must follow the standard colour scheme.
  if (n % 2 === 1) {
    const mid = (n - 1) / 2;
    for (let f = 0; f < 6; f++) {
      const center = source[f * size + mid * n + mid];
      if (center !== null && center !== undefined && center >= 0 && center !== f) {
        errors.push(`El centro de ${FACE_OF_COLOR[f]} es ${COLOR_LABEL[center] ?? "?"} y debería ser ${COLOR_LABEL[f]}.`);
      }
    }
  }
  if (complete) {
    // --- corners (2×2, 3×3 and bigger) ---
    const cornerIndex = new Map<string, number>();
    CORNER_SLOTS.forEach((slot, i) => cornerIndex.set(pieceKey(slot.slots), i));
    const cornerPerm: number[] = [];
    let cornerOriSum = 0;
    let cornersOk = true;
    for (const slot of CORNER_SLOTS) {
      const obs = cornerFacelets(slot, n).map((i) => source[i]);
      const found = cornerIndex.get(colorSetKey(obs));
      if (found === undefined) {
        if (cornersOk) errors.push(`Esquina ${slot.name} inválida (colores que no forman una esquina real).`);
        cornersOk = false;
        cornerPerm.push(0);
        continue;
      }
      cornerPerm.push(found);
      // Standard twist: index of the U/D colour in the cyclic facelet order (0, 1, 2).
      const ori = obs.findIndex((c) => c === 0 || c === 3);
      cornerOriSum += ori < 0 ? 0 : ori;
    }
    if (cornersOk && cornerOriSum % 3 !== 0) errors.push("Orientación de esquinas imposible (suma de giros no divisible entre 3).");

    if (n === 3) {
      // --- edges (3×3 only) ---
      const edgeIndex = new Map<string, number>();
      EDGE_SLOTS.forEach((slot, i) => edgeIndex.set(pieceKey(slot.slots), i));
      const edgePerm: number[] = [];
      let edgeOriSum = 0;
      let edgesOk = true;
      for (const slot of EDGE_SLOTS) {
        const obs = edgeFacelets(slot).map((i) => source[i]);
        const found = edgeIndex.get(colorSetKey(obs));
        if (found === undefined) {
          if (edgesOk) errors.push(`Arista ${slot.name} inválida (colores que no forman una arista real).`);
          edgesOk = false;
          edgePerm.push(0);
          continue;
        }
        edgePerm.push(found);
        // U/D edges: oriented when the U/D colour is on the first (U/D) facelet.
        // Middle edges: oriented when the F/B colour is on the first (F/B) facelet.
        const first = obs[0];
        const second = obs[1];
        let flipped: boolean;
        if (found < 8) {
          flipped = !(first === 0 || first === 3) && (second === 0 || second === 3);
        } else {
          flipped = !(first === 2 || first === 5) && (second === 2 || second === 5);
        }
        edgeOriSum += flipped ? 1 : 0;
      }
      if (edgesOk && edgeOriSum % 2 !== 0) errors.push("Orientación de aristas imposible (hay una arista girada).");
      if (cornersOk && edgesOk && parity(cornerPerm) !== parity(edgePerm)) {
        errors.push("Paridad de esquinas y aristas no coincide (dos piezas intercambiadas).");
      }
    }
  }
  let doubtful = 0;
  if (opts.conf) {
    for (let i = 0; i < total; i++) {
      const c = opts.conf[i];
      if (c !== undefined && c < DOUBTFUL_CONFIDENCE) doubtful++;
    }
  }
  if (doubtful > 0) warnings.push(`${doubtful} celdas tienen poca confianza: revísalas antes de usar el estado.`);
  const ok = errors.length === 0;
  const summary = ok
    ? doubtful > 0
      ? `Cubo válido (${size} de cada color, centros y paridad correctos), pero hay ${doubtful} celdas dudosas.`
      : `Cubo válido: ${size} de cada color, centros, orientación y paridad correctos.`
    : `No válido: ${errors[0]}${errors.length > 1 ? ` (+${errors.length - 1} más)` : ""}`;
  return { ok, complete, errors, warnings, counts, known, total, doubtful, summary };
}

export const COLOR_LABEL = ["blanco", "rojo", "verde", "amarillo", "naranja", "azul"];

/* ------------------------------------------------------------------ */
/* Six-face scan session with fusion                                   */
/* ------------------------------------------------------------------ */

export interface FaceAddResult {
  accepted: boolean;
  reason: "new" | "better" | "kept" | "invalid";
  /** Improvement in mean confidence when a stored face is replaced. */
  delta: number;
}

export class CubeScanSession {
  readonly n: number;
  private reads: Partial<Record<FaceLetter, FaceScan>> = {};

  constructor(n = 3) {
    this.n = n;
  }

  reset(): void {
    this.reads = {};
  }

  has(face: FaceLetter): boolean {
    return Boolean(this.reads[face]);
  }

  get(face: FaceLetter): FaceScan | undefined {
    return this.reads[face];
  }

  faces(): FaceLetter[] {
    return FACES.filter((f) => this.reads[f]);
  }

  missing(): FaceLetter[] {
    return SCAN_ORDER.filter((f) => !this.reads[f]);
  }

  nextMissing(): FaceLetter | null {
    return this.missing()[0] ?? null;
  }

  get coverage(): number {
    return this.faces().length / 6;
  }

  /** Mean confidence across the scanned faces (0..1). */
  get confidence(): number {
    let sum = 0;
    let count = 0;
    for (const face of this.faces()) {
      sum += meanConfidence(this.cellsOf(face));
      count++;
    }
    return count ? sum / count : 0;
  }

  private cellsOf(face: FaceLetter): CellRead[] {
    const read = this.reads[face];
    if (!read) return [];
    const size = this.n * this.n;
    const out: CellRead[] = [];
    for (let i = 0; i < size; i++) out.push(read.cells[i] ?? { color: -1, confidence: 0 });
    return out;
  }

  /**
   * Fuses a new read of a face. A face already stored with good confidence is never
   * overwritten by a weaker read; a clearly better read replaces it.
   */
  addFace(scan: FaceScan, opts: { replace?: boolean } = {}): FaceAddResult {
    const size = this.n * this.n;
    if (scan.cells.length !== size) return { accepted: false, reason: "invalid", delta: 0 };
    const cells = scan.cells.map((c) => ({ color: c.color, confidence: Math.max(0, Math.min(1, c.confidence)) }));
    const conf = meanConfidence(cells);
    const existing = this.reads[scan.face];
    if (!existing) {
      this.reads[scan.face] = { face: scan.face, cells, at: scan.at ?? 0 };
      return { accepted: true, reason: "new", delta: conf };
    }
    const oldConf = meanConfidence(this.cellsOf(scan.face));
    const oldUnknown = this.cellsOf(scan.face).filter((c) => c.color < 0).length;
    const newUnknown = cells.filter((c) => c.color < 0).length;
    const delta = conf - oldConf;
    const better =
      opts.replace ||
      delta >= 0.02 - 1e-9 ||
      (newUnknown < oldUnknown && conf >= oldConf - 0.05 && conf >= DOUBTFUL_CONFIDENCE) ||
      (oldConf < DOUBTFUL_CONFIDENCE && conf > oldConf + 0.01);
    if (better && (opts.replace || conf >= DOUBTFUL_CONFIDENCE || oldConf < DOUBTFUL_CONFIDENCE)) {
      this.reads[scan.face] = { face: scan.face, cells, at: scan.at ?? 0 };
      return { accepted: true, reason: "better", delta };
    }
    return { accepted: false, reason: "kept", delta };
  }

  /** One-click correction of a cell; fixes it with full confidence. */
  correct(face: FaceLetter, index: number, color: number): void {
    const size = this.n * this.n;
    if (index < 0 || index >= size) return;
    const existing = this.reads[face];
    const cells: CellRead[] = existing
      ? existing.cells.map((c) => ({ ...c }))
      : Array.from({ length: size }, () => ({ color: -1, confidence: 0 }));
    while (cells.length < size) cells.push({ color: -1, confidence: 0 });
    cells[index] = { color: Math.max(0, Math.min(5, color)), confidence: 1 };
    this.reads[face] = { face, cells, at: existing?.at ?? 0 };
  }

  /** Loads a serialized read (used when a correction arrives from the computer). */
  setFace(face: FaceLetter, cells: CellRead[]): void {
    const size = this.n * this.n;
    const next: CellRead[] = [];
    for (let i = 0; i < size; i++) {
      const c = cells[i];
      next.push(c ? { color: c.color, confidence: c.confidence } : { color: -1, confidence: 0 });
    }
    this.reads[face] = { face, cells: next, at: 0 };
  }

  /** Full facelet array (6·n²) in FACES order; missing faces/cells are null. */
  facelets(): CubeFacelets {
    const size = this.n * this.n;
    const out: CubeFacelets = new Array(6 * size).fill(null);
    for (const face of FACES) {
      const read = this.reads[face];
      if (!read) continue;
      const base = FACE_INDEX[face] * size;
      for (let i = 0; i < size; i++) {
        const c = read.cells[i];
        out[base + i] = c && c.color >= 0 ? c.color : null;
      }
    }
    return out;
  }

  /** Per-cell confidence (6·n²), 0 for missing faces/cells. */
  cellConfidence(): number[] {
    const size = this.n * this.n;
    const out = new Array(6 * size).fill(0);
    for (const face of FACES) {
      const read = this.reads[face];
      if (!read) continue;
      const base = FACE_INDEX[face] * size;
      for (let i = 0; i < size; i++) out[base + i] = read.cells[i]?.confidence ?? 0;
    }
    return out;
  }

  complete(): boolean {
    return this.missing().length === 0 && this.facelets().every((c) => c !== null && c >= 0);
  }

  validation(): CubeValidation {
    return validateCube(this.facelets(), { n: this.n, conf: this.cellConfidence() });
  }

  state(): CubeState | null {
    const facelets = this.facelets();
    if (facelets.some((c) => c === null || c < 0)) return null;
    return new CubeState(this.n, Uint8Array.from(facelets as number[]));
  }

  /** Compact transport payload for the `/solve` overlay and editor. */
  payload(source: "scan" | "tracker" = "scan", extra: { target?: FaceLetter | null; errors?: string[] } = {}): CubeScanPayload {
    const validation = this.validation();
    const size = this.n * this.n;
    const faceConf: number[] = [];
    for (const face of FACES) {
      const cells = this.cellsOf(face);
      faceConf.push(this.reads[face] ? Math.round(meanConfidence(cells) * 100) : 0);
    }
    return {
      source,
      n: this.n,
      s: encodeFacelets(this.facelets()),
      c: faceConf,
      d: doubtfulIndices(this.facelets(), this.cellConfidence()),
      complete: validation.complete,
      valid: validation.ok,
      summary: validation.summary,
      errors: validation.errors.slice(0, 4).map((e) => e.slice(0, 140)),
      scan: { target: extra.target ?? this.nextMissing() ?? undefined, done: this.faces().join("") },
    };
  }
}

/** Facelet array → compact string: `x` for unknown, `0`..`5` otherwise. */
export function encodeFacelets(facelets: CubeFacelets): string {
  let out = "";
  for (const c of facelets) out += c === null || c === undefined || c < 0 ? "x" : String(Math.min(5, Math.max(0, Math.round(c))));
  return out;
}

export function decodeFacelets(s: string, n = 3): CubeFacelets {
  const total = 6 * n * n;
  const out: CubeFacelets = new Array(total).fill(null);
  for (let i = 0; i < total; i++) {
    const ch = s[i];
    if (ch >= "0" && ch <= "5") out[i] = Number(ch);
  }
  return out;
}

export function doubtfulIndices(facelets: CubeFacelets, conf: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < facelets.length; i++) {
    const color = facelets[i];
    const c = conf[i] ?? 0;
    if (color === null || color === undefined || color < 0 || c < DOUBTFUL_CONFIDENCE) out.push(i);
  }
  return out;
}

/** Builds the transport payload from any full facelet source (tracker state, scan…). */
export function buildCubePayload(
  n: number,
  facelets: CubeFacelets,
  confidence: number[],
  opts: {
    source: "scan" | "tracker";
    scan?: { target?: FaceLetter | null; done?: string };
    summary?: string;
    conf?: number[];
  },
): CubeScanPayload {
  const validation = validateCube(facelets, { n, conf: opts.conf ?? confidence });
  const size = n * n;
  const faceConf: number[] = [];
  for (let f = 0; f < 6; f++) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < size; i++) {
      const c = confidence[f * size + i];
      if ((facelets[f * size + i] ?? -1) >= 0) {
        sum += c ?? 0;
        count++;
      }
    }
    faceConf.push(count ? Math.round((sum / count) * 100) : 0);
  }
  return {
    source: opts.source,
    n,
    s: encodeFacelets(facelets),
    c: faceConf,
    d: doubtfulIndices(facelets, opts.conf ?? confidence),
    complete: validation.complete,
    valid: validation.ok,
    summary: opts.summary ?? validation.summary,
    errors: validation.errors.slice(0, 4).map((e) => e.slice(0, 140)),
    scan: opts.scan
      ? {
          ...(opts.scan.target ? { target: opts.scan.target } : {}),
          ...(opts.scan.done !== undefined ? { done: opts.scan.done } : {}),
        }
      : undefined,
  };
}

/** Wire format published by the camera inside `CameraPeerStatus.cube`. */
export interface CubeScanPayload {
  source: "scan" | "tracker";
  n: number;
  /** 6·n² chars: `x` unknown or colour digit 0..5 (faces in URFDLB order). */
  s: string;
  /** Per-face mean confidence 0..100 (6 entries). */
  c: number[];
  /** Global indices (0..6·n²-1) of doubtful or unknown cells. */
  d: number[];
  complete: boolean;
  valid: boolean;
  summary: string;
  errors: string[];
  scan?: { target?: FaceLetter; done?: string };
}

/** Sanitises an untrusted payload received over the room relay. */
export function cleanCubePayload(raw: unknown): CubeScanPayload | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Partial<CubeScanPayload>;
  const n = Number(obj.n);
  if (n !== 2 && n !== 3) return undefined;
  const total = 6 * n * n;
  if (typeof obj.s !== "string" || obj.s.length !== total) return undefined;
  if (!/^[x0-5]+$/.test(obj.s)) return undefined;
  const cleanArr = (arr: unknown, max: number, lo: number, hi: number, len?: number): number[] | null => {
    if (!Array.isArray(arr)) return null;
    if (len !== undefined && arr.length !== len) return null;
    const out: number[] = [];
    for (const v of arr.slice(0, max)) {
      const num = Number(v);
      if (!Number.isFinite(num)) continue;
      out.push(Math.max(lo, Math.min(hi, Math.round(num))));
    }
    return out;
  };
  const c = cleanArr(obj.c, 6, 0, 100, 6);
  const d = cleanArr(obj.d, total, 0, total - 1);
  if (!c || !d) return undefined;
  const errors = Array.isArray(obj.errors) ? obj.errors.filter((e) => typeof e === "string").slice(0, 4).map((e) => e.slice(0, 140)) : [];
  const scanRaw = obj.scan && typeof obj.scan === "object" ? obj.scan : undefined;
  const target = scanRaw && typeof (scanRaw as { target?: unknown }).target === "string" ? ((scanRaw as { target: string }).target as FaceLetter) : undefined;
  const done = scanRaw && typeof (scanRaw as { done?: unknown }).done === "string" ? (scanRaw as { done: string }).done.slice(0, 6) : undefined;
  return {
    source: obj.source === "tracker" ? "tracker" : "scan",
    n,
    s: obj.s,
    c,
    d,
    complete: Boolean(obj.complete),
    valid: Boolean(obj.valid),
    summary: typeof obj.summary === "string" ? obj.summary.slice(0, 200) : "",
    errors,
    scan: scanRaw ? { target, done } : undefined,
  };
}

/** Next colour when cycling a cell with one click: unknown → 0 → 1 … → 5 → 0. */
export function nextColor(current: number): number {
  if (current < 0 || current > 5) return 0;
  return (current + 1) % 6;
}
