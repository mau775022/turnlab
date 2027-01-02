import { parseMove, type ParsedMove } from "./notation";

/** Face order used by the facelet model. */
export const FACES = ["U", "R", "F", "D", "L", "B"] as const;
export type FaceLetter = (typeof FACES)[number];
export const FACE_INDEX: Record<FaceLetter, number> = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

/** Standard Western colour scheme (U white, R red, F green, D yellow, L orange, B blue). */
export const FACE_HEX = ["#f1f4fa", "#e5484d", "#22c55e", "#f5c518", "#f97316", "#3b82f6"];
export const FACE_RGB: [number, number, number][] = [
  [241, 244, 250],
  [229, 72, 77],
  [34, 197, 94],
  [245, 197, 24],
  [249, 115, 22],
  [59, 130, 246],
];

export interface FaceletGeom {
  face: number;
  row: number;
  col: number;
  pos: [number, number, number];
  normal: [number, number, number];
}

const geomCache = new Map<number, FaceletGeom[]>();

/**
 * Maps every facelet of an NxN cube to a 3D grid coordinate (0..n-1) and an outward normal.
 *
 * Facelet layout (viewed from outside the face, row 0 at the top):
 *   U: row 0 = back,  col 0 = left
 *   R: col 0 = front, row 0 = top
 *   F: col 0 = left,  row 0 = top
 *   D: row 0 = front, col 0 = left
 *   L: col 0 = back,  row 0 = top
 *   B: col 0 = right, row 0 = top
 */
export function faceletGeometry(n: number): FaceletGeom[] {
  const cached = geomCache.get(n);
  if (cached) return cached;
  const out: FaceletGeom[] = new Array(6 * n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const set = (face: number, pos: [number, number, number], normal: [number, number, number]) => {
        out[face * n * n + r * n + c] = { face, row: r, col: c, pos, normal };
      };
      set(0, [c, n - 1, r], [0, 1, 0]);
      set(1, [n - 1, n - 1 - r, n - 1 - c], [1, 0, 0]);
      set(2, [c, n - 1 - r, n - 1], [0, 0, 1]);
      set(3, [c, 0, n - 1 - r], [0, -1, 0]);
      set(4, [0, n - 1 - r, c], [-1, 0, 0]);
      set(5, [n - 1 - c, n - 1 - r, 0], [0, 0, -1]);
    }
  }
  geomCache.set(n, out);
  return out;
}

function rotateVec(
  v: [number, number, number],
  axis: 0 | 1 | 2,
  angle: 90 | -90 | 180,
): [number, number, number] {
  let [x, y, z] = v;
  const times = angle === 180 ? 2 : angle === 90 ? 1 : 3;
  for (let i = 0; i < times; i++) {
    if (axis === 0) {
      // +90° around +x: y' = -z, z' = y
      [y, z] = [-z, y];
    } else if (axis === 1) {
      // +90° around +y: x' = z, z' = -x
      [x, z] = [z, -x];
    } else {
      // +90° around +z: x' = -y, y' = x
      [x, y] = [-y, x];
    }
  }
  return [x, y, z];
}

function slotKey(pos: [number, number, number], normal: [number, number, number]): string {
  return `${pos[0]},${pos[1]},${pos[2]}|${normal[0]},${normal[1]},${normal[2]}`;
}

const permCache = new Map<string, Int32Array>();

/**
 * Returns a permutation where `perm[dest] = source` for the given move, or null for
 * rotations / invalid notation. The permutation is independent of the colour state.
 */
export function permutationForMove(n: number, move: string, parsed?: ParsedMove): Int32Array | null {
  const pm = parsed ?? parseMove(move, n);
  if (!pm || pm.kind === "rotation") return null;
  return layerPermutation(n, pm);
}

/**
 * Whole-cube reorientation (`x`, `y`, `z`, primes and halves) as a facelet permutation:
 * every layer turns, so the result maps where each sticker of the rotated cube comes from.
 * Returns null for non-rotation notation.
 */
export function rotationPermutation(n: number, move: string, parsed?: ParsedMove): Int32Array | null {
  const pm = parsed ?? parseMove(move, n);
  if (!pm || pm.kind !== "rotation") return null;
  return layerPermutation(n, pm);
}

function layerPermutation(n: number, pm: ParsedMove): Int32Array | null {
  const cacheKey = `${n}|${pm.notation}`;
  const cached = permCache.get(cacheKey);
  if (cached) return cached;

  const geom = faceletGeometry(n);
  const index = new Map<string, number>();
  geom.forEach((g, i) => index.set(slotKey(g.pos, g.normal), i));
  const perm = new Int32Array(geom.length);
  for (let i = 0; i < geom.length; i++) perm[i] = i;
  const selected = new Set(pm.coords);
  const center = n - 1;
  for (let i = 0; i < geom.length; i++) {
    const g = geom[i];
    if (!selected.has(g.pos[pm.axis])) continue;
    const rel: [number, number, number] = [
      2 * g.pos[0] - center,
      2 * g.pos[1] - center,
      2 * g.pos[2] - center,
    ];
    const rot = rotateVec(rel, pm.axis, pm.angle);
    const pos: [number, number, number] = [
      (rot[0] + center) / 2,
      (rot[1] + center) / 2,
      (rot[2] + center) / 2,
    ];
    const nor = rotateVec(g.normal, pm.axis, pm.angle);
    const dest = index.get(slotKey(pos, nor));
    if (dest === undefined) {
      // Should never happen for a valid move; bail out safely.
      return null;
    }
    perm[dest] = i;
  }
  permCache.set(cacheKey, perm);
  return perm;
}

/** A facelet-level colour state for an NxN cube. Facelets store a face index 0..5. */
export class CubeState {
  readonly n: number;
  f: Uint8Array;

  constructor(n: number, facelets?: Uint8Array) {
    this.n = n;
    if (facelets && facelets.length === 6 * n * n) {
      this.f = facelets;
    } else {
      this.f = new Uint8Array(6 * n * n);
      for (let face = 0; face < 6; face++) this.f.fill(face, face * n * n, (face + 1) * n * n);
    }
  }

  static solved(n: number): CubeState {
    return new CubeState(n);
  }

  clone(): CubeState {
    return new CubeState(this.n, this.f.slice());
  }

  /** Applies a move. Rotations are ignored because they do not change the solve state. */
  apply(move: string): boolean {
    const pm = parseMove(move, this.n);
    if (!pm || pm.kind === "rotation") return false;
    const perm = permutationForMove(this.n, move, pm);
    if (!perm) return false;
    const old = this.f.slice();
    for (let dest = 0; dest < perm.length; dest++) this.f[dest] = old[perm[dest]];
    return true;
  }

  applyAlg(moves: Iterable<string>): number {
    let count = 0;
    for (const m of moves) if (this.apply(m)) count++;
    return count;
  }

  isSolved(): boolean {
    const size = this.n * this.n;
    for (let face = 0; face < 6; face++) {
      const start = face * size;
      for (let i = 1; i < size; i++) {
        if (this.f[start + i] !== face) return false;
      }
    }
    return true;
  }

  idx(face: number, row: number, col: number): number {
    return face * this.n * this.n + row * this.n + col;
  }

  /** Colour (face index 0..5) at face,row,col. */
  colorAt(face: number, row: number, col: number): number {
    return this.f[this.idx(face, row, col)];
  }

  /** Row-major colour array for one face. */
  faceColors(face: number): number[] {
    const size = this.n * this.n;
    return Array.from(this.f.slice(face * size, (face + 1) * size));
  }

  /** Whether colour `expected` sits at face,row,col. */
  is(face: number, row: number, col: number, expected: number): boolean {
    return this.f[this.idx(face, row, col)] === expected;
  }

  faceKey(face: number): string {
    return this.faceColors(face).join("");
  }

  toString(): string {
    return FACES.map((_, face) =>
      Array.from({ length: this.n }, (_, r) =>
        this.faceColors(face)
          .slice(r * this.n, (r + 1) * this.n)
          .map((c) => "URFDLB"[c])
          .join(""),
      ).join("/"),
    ).join(" ");
  }
}

export function applyAlgToSolved(n: number, tokens: Iterable<string>): CubeState {
  const state = CubeState.solved(n);
  state.applyAlg(tokens);
  return state;
}
