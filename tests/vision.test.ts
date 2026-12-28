import { describe, expect, it } from "vitest";
import { applyAlgToSolved, FACE_INDEX, FACE_RGB, type CubeState } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import {
  DEFAULT_LIVE_GUIDE,
  LIVE_GUIDE_SCALE_MAX,
  LIVE_GUIDE_SCALE_MIN,
  VisionTracker,
  calibratePalette,
  calibrationQuality,
  clampLiveGuide,
  classifyFaceSamples,
  defaultCalibration,
  liveCameraCalibration,
  type FaceRawSamples,
  type RGB,
} from "../src/lib/vision";
import type { CalibrationFace } from "../shared/types";

const N = 3;
const FACES = liveCameraCalibration();

function frameFromState(state: CubeState, faces: CalibrationFace[] = FACES): FaceRawSamples {
  const raw: FaceRawSamples = {};
  for (const face of faces) {
    raw[face.face] = state.faceColors(FACE_INDEX[face.face]).map((c) => [...FACE_RGB[c]] as RGB);
  }
  return raw;
}

function scrambleState(scramble: string): CubeState {
  return applyAlgToSolved(N, tokenizeAlg(scramble));
}

describe("live camera calibration", () => {
  it("uses the U, F and R faces meeting at the centre corner", () => {
    expect(FACES.map((f) => f.face)).toEqual(["U", "F", "R"]);
    const corner = [0.5, 0.5];
    expect(FACES[0].quad).toContainEqual(corner);
    expect(FACES[1].quad).toContainEqual(corner);
    expect(FACES[2].quad).toContainEqual(corner);
  });

  it("keeps the default calibration for the video lab", () => {
    expect(defaultCalibration(N).map((f) => f.face)).toEqual(["U", "F", "R"]);
  });
});

describe("live guide framing", () => {
  const quadPoints = (faces: CalibrationFace[]) =>
    faces.flatMap((f) => (f.quad as [number, number][]).map(([x, y]) => ({ face: f.face, x, y })));

  it("matches the default calibration when no adjustment is given", () => {
    expect(liveCameraCalibration(1, 0, 0)).toEqual(FACES);
    expect(clampLiveGuide(null)).toEqual(DEFAULT_LIVE_GUIDE);
    expect(clampLiveGuide({ scale: Number.NaN, dx: Number.NaN, dy: undefined })).toEqual(DEFAULT_LIVE_GUIDE);
  });

  it("clamps scale and offsets so the guide never leaves the frame", () => {
    expect(clampLiveGuide({ scale: 9, dx: 5, dy: -5 })).toEqual({ scale: LIVE_GUIDE_SCALE_MAX, dx: 0.116, dy: -0.008 });
    expect(clampLiveGuide({ scale: 0.01, dx: -5, dy: 5 })).toEqual({ scale: LIVE_GUIDE_SCALE_MIN, dx: -0.34, dy: 0.265 });

    for (const guide of [
      { scale: 9, dx: 5, dy: -5 },
      { scale: 0.01, dx: -5, dy: 5 },
      { scale: 0.8, dx: 0.05, dy: -0.04 },
      { scale: 1.2, dx: -0.03, dy: 0.08 },
    ]) {
      const clamped = clampLiveGuide(guide);
      const points = quadPoints(liveCameraCalibration(clamped.scale, clamped.dx, clamped.dy));
      expect(points.length).toBe(12);
      for (const p of points) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-9);
        expect(p.x).toBeLessThanOrEqual(1 + 1e-9);
        expect(p.y).toBeGreaterThanOrEqual(-1e-9);
        expect(p.y).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  it("moves and resizes all three faces around the same centre", () => {
    const moved = liveCameraCalibration(0.5, 0.06, -0.03);
    const base = quadPoints(FACES);
    const next = quadPoints(moved);
    for (let i = 0; i < base.length; i++) {
      expect(next[i].x).toBeCloseTo(0.5 + (base[i].x - 0.5) * 0.5 + 0.06, 6);
      expect(next[i].y).toBeCloseTo(0.56 + (base[i].y - 0.56) * 0.5 - 0.03, 6);
    }
    // The three faces still meet at the moved near top corner.
    const corner = moved.map((f) => f.quad as [number, number][]).filter((q) => q.some(([x, y]) => Math.abs(x - 0.56) < 1e-6 && Math.abs(y - 0.5) < 1e-6));
    expect(corner.length).toBe(3);
  });
});

describe("calibration quality", () => {
  it("recognises a clean frame of the scramble and rejects a wrong state", () => {
    const state = scrambleState("R U F' L2 D B");
    const raw = frameFromState(state);
    const palette = calibratePalette(N, FACES, state, raw);
    const classified = classifyFaceSamples(raw, palette);
    const good = calibrationQuality(classified, state, ["U", "F", "R"], N);
    expect(good.total).toBe(27);
    expect(good.known).toBe(27);
    expect(good.ratio).toBe(1);

    const other = scrambleState("U R2 F D' L B2");
    const bad = calibrationQuality(classified, other, ["U", "F", "R"], N);
    expect(bad.ratio).toBeLessThan(0.8);
  });

  it("treats dark stickers as unknown", () => {
    const state = applyAlgToSolved(N, []);
    const raw = frameFromState(state);
    raw.U = (raw.U || []).map(() => [4, 4, 4] as RGB);
    const palette = calibratePalette(N, FACES, state, raw);
    const quality = calibrationQuality(classifyFaceSamples(raw, palette), state, ["U", "F", "R"], N);
    expect(quality.known).toBe(18);
    expect(quality.matched).toBe(18);
  });
});

describe("VisionTracker", () => {
  it("detects every face turn, including hidden faces, from the three visible faces", () => {
    for (const alg of ["R", "U'", "F2", "L", "D", "B'", "D2", "L'"]) {
      const start = scrambleState("R U F' L2 D B R2 U'");
      const tracker = new VisionTracker(N, ["U", "F", "R"], "R U F' L2 D B R2 U'");
      const initial = classifyFaceSamples(frameFromState(start), calibratePalette(N, FACES, start, frameFromState(start)));
      const idle = tracker.process(initial, 0);
      expect(idle.moves).toEqual([]);
      expect(idle.matched).toBe(true);

      const next = start.clone();
      expect(next.apply(alg)).toBe(true);
      const raw = frameFromState(next);
      const palette = calibratePalette(N, FACES, next, raw);
      const observed = classifyFaceSamples(raw, palette);
      // Two identical observations are required before a change is accepted.
      const first = tracker.process(observed, 100);
      expect(first.moves).toEqual([]);
      const second = tracker.process(observed, 200);
      expect(second.moves.map((m) => m.move).join(" ")).toBe(alg);
    }
  });

  it("does not invent moves when nothing changes", () => {
    const scramble = "F R U R' U' F'";
    const state = scrambleState(scramble);
    const tracker = new VisionTracker(N, ["U", "F", "R"], scramble);
    const raw = frameFromState(state);
    const observed = classifyFaceSamples(raw, calibratePalette(N, FACES, state, raw));
    for (let i = 0; i < 20; i++) {
      const step = tracker.process(observed, i * 100);
      expect(step.moves).toEqual([]);
      expect(step.lost).toBe(false);
    }
  });

  it("flags tracking as lost after unexplained colour changes", () => {
    const scramble = "R U F'";
    const state = scrambleState(scramble);
    const tracker = new VisionTracker(N, ["U", "F", "R"], scramble);
    const raw = frameFromState(state);
    const observed = classifyFaceSamples(raw, calibratePalette(N, FACES, state, raw));
    // Swap the U and F stickers: no single or double face turn explains this change.
    const u = observed.U!;
    observed.U = observed.F!;
    observed.F = u;
    let lost = false;
    let moves = 0;
    for (let i = 0; i < 8; i++) {
      const step = tracker.process(observed, i * 100);
      moves += step.moves.length;
      if (step.lost) lost = true;
    }
    expect(moves).toBe(0);
    expect(lost).toBe(true);
  });
});
