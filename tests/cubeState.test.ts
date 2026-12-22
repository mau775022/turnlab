import { describe, expect, it } from "vitest";
import { CubeState, applyAlgToSolved, faceletGeometry, permutationForMove } from "../src/lib/cubeState";
import { expandAlg, parseMove, splitMoveLabel, tokenizeAlg, tokenizeScramble } from "../src/lib/notation";

function inverseOf(alg: string): string[] {
  const tokens = tokenizeAlg(alg);
  return tokens.reverse().map((t) => {
    const clean = t.replace(/’/g, "'");
    if (clean.endsWith("2")) return clean;
    if (clean.endsWith("'")) return clean.slice(0, -1);
    return `${clean}'`;
  });
}

function applyAndCheck(n: number, alg: string): boolean {
  const state = applyAlgToSolved(n, tokenizeAlg(alg));
  return state.isSolved();
}

describe("CubeState facelet model", () => {
  it("starts solved and keeps six solid faces", () => {
    for (const n of [2, 3, 4, 5, 6, 7]) {
      const s = CubeState.solved(n);
      expect(s.isSolved()).toBe(true);
      expect(s.f.length).toBe(6 * n * n);
      for (let face = 0; face < 6; face++) {
        expect(new Set(s.faceColors(face)).size).toBe(1);
      }
    }
  });

  it("has a bijective geometry for every supported NxN size", () => {
    for (const n of [2, 3, 4, 5, 6, 7]) {
      const geom = faceletGeometry(n);
      const keys = new Set(geom.map((g) => `${g.pos.join(",")}|${g.normal.join(",")}`));
      expect(keys.size).toBe(6 * n * n);
      // Every facelet sits on the surface of the cube on the right face plane.
      for (const g of geom) {
        for (let axis = 0; axis < 3; axis++) {
          expect(g.pos[axis]).toBeGreaterThanOrEqual(0);
          expect(g.pos[axis]).toBeLessThan(n);
        }
        const planeAxis = g.normal.findIndex((v) => v !== 0);
        expect(g.pos[planeAxis]).toBe(g.normal[planeAxis] === 1 ? n - 1 : 0);
      }
    }
  });

  it("parses face turns with the correct physical effect (R on 3x3)", () => {
    const s = applyAlgToSolved(3, ["R"]);
    // F's right column moves up to U's right column.
    expect(s.colorAt(0, 0, 2)).toBe(2);
    expect(s.colorAt(0, 1, 2)).toBe(2);
    expect(s.colorAt(0, 2, 2)).toBe(2);
    // U's right column moves to the back (B's left column, reversed).
    expect(s.colorAt(5, 2, 0)).toBe(0);
    expect(s.colorAt(5, 1, 0)).toBe(0);
    expect(s.colorAt(5, 0, 0)).toBe(0);
    // Untouched front facelets stay green.
    expect(s.colorAt(2, 0, 0)).toBe(2);
    expect(s.isSolved()).toBe(false);
  });

  it("R^4 = identity and (R U R' U')^6 = identity", () => {
    expect(applyAndCheck(3, "R R R R")).toBe(true);
    expect(applyAndCheck(3, "R U R' U' ".repeat(6))).toBe(true);
    expect(applyAndCheck(2, "R U R' U' ".repeat(6))).toBe(true);
    expect(applyAndCheck(3, "R U R' U' ".repeat(5))).toBe(false);
  });

  it("any scramble followed by its inverse is solved (3x3 and 4x4)", () => {
    const algs = ["R U F' L2 D B2 R' U2 F", "F R U' R' U' R U R' F' R U R' U' R' F R F'"];
    for (const alg of algs) {
      const state = applyAlgToSolved(3, tokenizeAlg(alg));
      expect(state.isSolved()).toBe(false);
      state.applyAlg(inverseOf(alg));
      expect(state.isSolved()).toBe(true);
    }
    const big = "Rw U2 x' 3Rw' Fw2 L' U 2L2 Bw D'";
    const s4 = applyAlgToSolved(4, tokenizeAlg(big));
    s4.applyAlg(inverseOf(big));
    expect(s4.isSolved()).toBe(true);
  });

  it("supports wide moves, prefixed layers and slices on big cubes", () => {
    const rw = applyAlgToSolved(4, ["Rw"]);
    // Two rightmost columns of U receive F colours.
    expect(rw.colorAt(0, 0, 3)).toBe(2);
    expect(rw.colorAt(0, 0, 2)).toBe(2);
    expect(rw.colorAt(0, 0, 1)).toBe(0);
    expect(rw.colorAt(0, 0, 0)).toBe(0);
    // The whole right half (24 stickers worth) is a different permutation than R.
    const r = applyAlgToSolved(4, ["R"]);
    expect(Array.from(r.f)).not.toEqual(Array.from(rw.f));
    expect(applyAndCheck(4, "Rw Rw Rw Rw")).toBe(true);
    expect(applyAndCheck(4, "3Rw 3Rw 3Rw 3Rw")).toBe(true);
    expect(applyAndCheck(5, "2R 2R 2R 2R")).toBe(true);
    expect(applyAndCheck(5, "Rw' Rw")).toBe(true);
  });

  it("treats slices on 3x3 like their matching face turn", () => {
    const m = applyAlgToSolved(3, ["M"]);
    expect(m.colorAt(2, 0, 1)).toBe(0); // U middle column goes to F
    expect(m.colorAt(0, 0, 1)).toBe(5); // B middle column goes to U
    expect(m.colorAt(2, 0, 0)).toBe(2); // F left column untouched
    expect(applyAndCheck(3, "M M M M")).toBe(true);
    expect(applyAndCheck(3, "M E S")).toBe(false);
  });

  it("ignores whole-cube rotations for the logical state", () => {
    const s = applyAlgToSolved(3, ["R", "x", "y'", "z2"]);
    expect(s.apply("x")).toBe(false);
    expect(s.apply("y'")).toBe(false);
    expect(s.apply("z2")).toBe(false);
    expect(s.apply("Q")).toBe(false);
    const r = applyAlgToSolved(3, ["R"]);
    expect(Array.from(s.f)).toEqual(Array.from(r.f));
    expect(s.isSolved()).toBe(false);
    // Permutation is null for rotations.
    expect(permutationForMove(3, "x")).toBeNull();
  });

  it("R2 equals R R, and R' is the inverse of R", () => {
    const a = applyAlgToSolved(4, ["Rw2"]);
    const b = applyAlgToSolved(4, ["Rw", "Rw"]);
    expect(Array.from(a.f)).toEqual(Array.from(b.f));
    expect(applyAndCheck(4, "Rw Rw'")).toBe(true);
    expect(applyAndCheck(3, "F2 F2")).toBe(true);
    expect(applyAndCheck(3, "F F F F")).toBe(true);
  });

  it("clone is independent from the original state", () => {
    const s = CubeState.solved(3);
    const c = s.clone();
    c.apply("U");
    expect(c.isSolved()).toBe(false);
    expect(s.isSolved()).toBe(true);
  });
});

describe("Notation", () => {
  it("normalises face, wide and slice moves", () => {
    expect(parseMove("R", 3)).toMatchObject({ kind: "face", face: "R", angle: -90, htm: 1, qtm: 1 });
    expect(parseMove("U'", 3)).toMatchObject({ kind: "face", face: "U", angle: 90, htm: 1, qtm: 1 });
    expect(parseMove("F2", 3)).toMatchObject({ kind: "face", face: "F", angle: 180, htm: 1, qtm: 2 });
    expect(parseMove("Rw", 4)).toMatchObject({ kind: "wide", coords: [3, 2], notation: "Rw", htm: 1 });
    expect(parseMove("r", 4)).toMatchObject({ kind: "wide", coords: [3, 2], notation: "Rw" });
    expect(parseMove("3Rw'", 5)).toMatchObject({ kind: "wide", coords: [4, 3, 2], notation: "3Rw'" });
    expect(parseMove("2L", 5)).toMatchObject({ kind: "wide", coords: [0, 1], notation: "Lw" });
    expect(parseMove("M", 3)).toMatchObject({ kind: "slice", axis: 0, coords: [1] });
    expect(parseMove("M", 5)).toMatchObject({ kind: "slice", coords: [1, 2, 3] });
    expect(parseMove("x'", 3)).toMatchObject({ kind: "rotation", axis: 0 });
  });

  it("rejects non-cubic tokens", () => {
    expect(parseMove("U++", 3)).toBeNull();
    expect(parseMove("(1,0)", 3)).toBeNull();
    expect(parseMove("R3", 3)).toBeNull();
    expect(parseMove("", 3)).toBeNull();
  });

  it("tokenises algorithms, including primes typed as apostrophes or backticks", () => {
    expect(tokenizeAlg("R U’ R` U2\nF'")).toEqual(["R", "U'", "R'", "U2", "F'"]);
    expect(tokenizeAlg("  ")).toEqual([]);
  });

  it("tokenises square-1 scrambles tuple by tuple", () => {
    expect(tokenizeScramble("(1,0) / (0,-1) / (-3,3) /", "sq1")).toEqual(["(1,0)", "/", "(0,-1)", "/", "(-3,3)", "/"]);
    expect(tokenizeScramble("R U R'", "333")).toEqual(["R", "U", "R'"]);
  });

  it("expands repeated groups", () => {
    expect(expandAlg("(R U R' U')3")).toEqual(["R", "U", "R'", "U'", "R", "U", "R'", "U'", "R", "U", "R'", "U'"]);
    expect(expandAlg("R (U' D)2 F")).toEqual(["R", "U'", "D", "U'", "D", "F"]);
  });

  it("splits labels for chips", () => {
    expect(splitMoveLabel("R'")).toEqual({ base: "R", suffix: "'" });
    expect(splitMoveLabel("Uw2")).toEqual({ base: "Uw", suffix: "2" });
    expect(splitMoveLabel("F")).toEqual({ base: "F", suffix: "" });
    expect(splitMoveLabel("/")).toEqual({ base: "/", suffix: "" });
  });
});
