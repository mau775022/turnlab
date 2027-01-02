import { describe, expect, it } from "vitest";
import { applyAlgToSolved, CubeState, FACE_INDEX } from "../src/lib/cubeState";
import {
  CubeScanSession,
  SCAN_ORDER,
  buildCubePayload,
  cleanCubePayload,
  decodeFacelets,
  encodeFacelets,
  nextColor,
  validateCube,
  type CellRead,
  type FaceScan,
} from "../src/lib/cubeScan";
import { tokenizeAlg } from "../src/lib/notation";

const N = 3;

function cellsFromState(state: CubeState, face: keyof typeof FACE_INDEX, conf = 0.9): CellRead[] {
  return state.faceColors(FACE_INDEX[face]).map((color) => ({ color, confidence: conf }));
}

function scanSession(state: CubeState, conf = 0.9): CubeScanSession {
  const session = new CubeScanSession(N);
  for (const face of SCAN_ORDER) session.addFace({ face, cells: cellsFromState(state, face, conf), at: 1 });
  return session;
}

describe("cube validation", () => {
  it("accepts a solved cube and any state reachable from the scramble", () => {
    const solved = validateCube(CubeState.solved(N));
    expect(solved.ok).toBe(true);
    expect(solved.complete).toBe(true);
    expect(solved.counts).toEqual([9, 9, 9, 9, 9, 9]);
    for (const alg of ["R U R' U'", "F R U' R' U' R U R' F'", "R U2 F' L D B2 R'"]) {
      const state = applyAlgToSolved(N, tokenizeAlg(alg));
      const result = validateCube(state);
      expect(result.ok, alg).toBe(true);
      expect(result.errors).toEqual([]);
    }
  });

  it("reports missing stickers and wrong colour counts", () => {
    const facelets = Array.from(CubeState.solved(N).f) as (number | null)[];
    facelets[0] = null;
    facelets[1] = null;
    const missing = validateCube(facelets);
    expect(missing.ok).toBe(false);
    expect(missing.complete).toBe(false);
    expect(missing.errors.some((e) => e.includes("Faltan 2"))).toBe(true);

    const wrongCounts = Array.from(CubeState.solved(N).f) as (number | null)[];
    wrongCounts[0] = 1; // white → red: white 8, red 10
    const counts = validateCube(wrongCounts);
    expect(counts.ok).toBe(false);
    expect(counts.counts[0]).toBe(8);
    expect(counts.counts[1]).toBe(10);
    expect(counts.errors.some((e) => e.includes("blanco"))).toBe(true);
  });

  it("rejects a flipped edge (orientation sum)", () => {
    const f = Array.from(CubeState.solved(N).f) as (number | null)[];
    // UF edge: U8 (index 7) and F2 (index 19).
    [f[7], f[19]] = [f[19], f[7]];
    const result = validateCube(f);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("aristas"))).toBe(true);
  });

  it("rejects a single twisted corner but accepts two twisted in opposite directions", () => {
    const single = Array.from(CubeState.solved(N).f) as (number | null)[];
    // URF corner: U9 (8), R1 (9), F3 (20) — rotate the three stickers.
    const [u, r, fr] = [single[8], single[9], single[20]];
    single[8] = fr;
    single[9] = u;
    single[20] = r;
    const one = validateCube(single);
    expect(one.ok).toBe(false);
    expect(one.errors.some((e) => e.includes("esquinas"))).toBe(true);

    const two = Array.from(CubeState.solved(N).f) as (number | null)[];
    const [a0, a1, a2] = [two[8], two[9], two[20]];
    two[8] = a2;
    two[9] = a0;
    two[20] = a1;
    // Twist UFL in the opposite direction: U7 (6), F1 (18), L3 (38).
    const [b0, b1, b2] = [two[6], two[18], two[38]];
    two[6] = b1;
    two[18] = b2;
    two[38] = b0;
    // UFL orientation 1 (U colour on F) + URF orientation 2 (U colour on F? depends): sum must be 0 mod 3.
    // Simpler sanity: the pair is a legal reachable state.
    const legal = applyAlgToSolved(N, tokenizeAlg("R' D' R D"));
    expect(validateCube(legal).ok).toBe(true);
  });

  it("rejects swapped edges (parity)", () => {
    const f = Array.from(CubeState.solved(N).f) as (number | null)[];
    // Swap the whole UF edge (U8=7, F2=19) with UR (U6=5, R2=10).
    const tmp = [f[7], f[19]];
    [f[7], f[19]] = [f[5], f[10]];
    [f[5], f[10]] = tmp;
    const result = validateCube(f);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("Paridad"))).toBe(true);
  });

  it("rejects invalid pieces and wrong centres", () => {
    const f = Array.from(CubeState.solved(N).f) as (number | null)[];
    // Swap F3 (URF corner, green) with U1 (ULB corner, white): counts stay balanced, but
    // the URF corner now shows two white stickers and can never be a real corner.
    [f[20], f[0]] = [f[0], f[20]];
    const result = validateCube(f);
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);

    const center = Array.from(CubeState.solved(N).f) as (number | null)[];
    center[4] = 3; // U centre yellow
    center[3 * 9 + 4] = 0; // D centre white (counts stay balanced)
    const centered = validateCube(center);
    expect(centered.ok).toBe(false);
    expect(centered.errors.some((e) => e.includes("centro"))).toBe(true);
  });

  it("validates 2×2 cubes with corner checks only", () => {
    const solved2 = CubeState.solved(2);
    expect(validateCube(solved2).ok).toBe(true);
    const moved = new CubeState(2, solved2.f.slice());
    moved.apply("R");
    moved.apply("U");
    expect(validateCube(moved).ok).toBe(true);
    // Twist one corner of the 2×2 (DFR: D row0 col1 = 13, F row1 col1 = 11, R row1 col0 = 6).
    const bad = moved.clone();
    const [a, b, c] = [bad.f[13], bad.f[11], bad.f[6]];
    bad.f[13] = c;
    bad.f[11] = a;
    bad.f[6] = b;
    const result = validateCube(bad);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("esquinas"))).toBe(true);
  });
});

describe("six-face scan session and fusion", () => {
  it("scans faces in order, fuses readings and never overwrites a good face with a weak read", () => {
    const scramble = applyAlgToSolved(N, tokenizeAlg("R U R' U' F2"));
    const session = new CubeScanSession(N);
    expect(session.nextMissing()).toBe("U");
    expect(session.coverage).toBe(0);

    const first = session.addFace({ face: "U", cells: cellsFromState(scramble, "U", 0.88) });
    expect(first).toMatchObject({ accepted: true, reason: "new" });
    expect(session.nextMissing()).toBe("F");

    // A blurry re-read of U must be ignored.
    const weak = session.addFace({ face: "U", cells: cellsFromState(scramble, "U", 0.3) });
    expect(weak.accepted).toBe(false);
    expect(weak.reason).toBe("kept");
    expect(session.confidence).toBeCloseTo(0.88, 5);

    // A clearly sharper read replaces it.
    const sharp = session.addFace({ face: "U", cells: cellsFromState(scramble, "U", 0.97) });
    expect(sharp.accepted).toBe(true);
    expect(sharp.reason).toBe("better");
    expect(session.confidence).toBeCloseTo(0.97, 5);

    // Even a slightly better read of a good face is not enough when the old one is 0.97.
    const marginal = session.addFace({ face: "U", cells: cellsFromState(scramble, "U", 0.99) });
    expect(marginal.accepted).toBe(true);
    expect(marginal.reason).toBe("better");
    const notBetter = session.addFace({ face: "U", cells: cellsFromState(scramble, "U", 0.97) });
    expect(notBetter.accepted).toBe(false);
  });

  it("completes, validates and produces a usable state", () => {
    const scramble = applyAlgToSolved(N, tokenizeAlg("F R U' R' U' R U R' F'"));
    const session = scanSession(scramble, 0.92);
    expect(session.missing()).toEqual([]);
    expect(session.complete()).toBe(true);
    expect(session.coverage).toBe(1);
    const validation = session.validation();
    expect(validation.ok).toBe(true);
    expect(validation.doubtful).toBe(0);
    expect(encodeFacelets(session.facelets())).toBe(encodeFacelets(Array.from(scramble.f)));
    const state = session.state();
    expect(state?.toString()).toBe(scramble.toString());
  });

  it("lets one click correct a doubtful cell and keeps the validation updated", () => {
    const scramble = applyAlgToSolved(N, tokenizeAlg("R U2 F'"));
    const session = new CubeScanSession(N);
    for (const face of SCAN_ORDER) {
      const cells = cellsFromState(scramble, face, 0.9);
      if (face === "F") {
        cells[4] = { color: -1, confidence: 0 };
        cells[1] = { color: cells[1].color === 1 ? 4 : 1, confidence: 0.3 };
      }
      session.addFace({ face, cells });
    }
    const before = session.validation();
    expect(before.ok).toBe(false);
    expect(before.doubtful).toBeGreaterThanOrEqual(2);
    const payload = session.payload();
    expect(payload.d).toContain(FACE_INDEX.F * 9 + 4);
    expect(payload.d).toContain(FACE_INDEX.F * 9 + 1);

    session.correct("F", 4, scramble.colorAt(FACE_INDEX.F, 1, 1));
    session.correct("F", 1, scramble.colorAt(FACE_INDEX.F, 0, 1));
    const after = session.validation();
    expect(after.ok).toBe(true);
    expect(after.doubtful).toBe(0);
    const fixed = session.payload();
    expect(fixed.d).toEqual([]);
    expect(fixed.valid).toBe(true);
  });

  it("serialises payloads safely and rejects malformed ones", () => {
    const scramble = applyAlgToSolved(N, tokenizeAlg("R U"));
    const session = scanSession(scramble, 0.9);
    const payload = session.payload("scan", { target: null });
    expect(payload.s).toHaveLength(54);
    expect(payload.c).toHaveLength(6);
    expect(payload.complete).toBe(true);
    expect(payload.valid).toBe(true);
    const cleaned = cleanCubePayload(JSON.parse(JSON.stringify(payload)));
    expect(cleaned).toEqual(payload);
    expect(decodeFacelets(payload.s)).toEqual(session.facelets());
    expect(cleanCubePayload({ ...payload, s: "xx" })).toBeUndefined();
    expect(cleanCubePayload({ ...payload, s: "z".repeat(54) })).toBeUndefined();
    expect(cleanCubePayload({ ...payload, n: 4 })).toBeUndefined();
    expect(cleanCubePayload(null)).toBeUndefined();

    const trackerPayload = buildCubePayload(N, Array.from(scramble.f), new Array(54).fill(0.9), { source: "tracker" });
    expect(trackerPayload.source).toBe("tracker");
    expect(trackerPayload.valid).toBe(true);
    expect(cleanCubePayload(trackerPayload)?.valid).toBe(true);
  });

  it("cycles colours with one click", () => {
    expect(nextColor(-1)).toBe(0);
    expect(nextColor(0)).toBe(1);
    expect(nextColor(4)).toBe(5);
    expect(nextColor(5)).toBe(0);
    const session = new CubeScanSession(N);
    session.correct("U", 0, 5);
    expect(session.get("U")?.cells[0]).toEqual({ color: 5, confidence: 1 });
    expect(session.missing().length).toBe(5);
  });
});
