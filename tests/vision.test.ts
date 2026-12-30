import { describe, expect, it } from "vitest";
import { applyAlgToSolved, FACE_INDEX, FACE_RGB, type CubeState } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import {
  DEFAULT_LIVE_GUIDE,
  LIVE_GUIDE_SCALE_MAX,
  LIVE_GUIDE_SCALE_MIN,
  VisionTracker,
  autoAlignGuide,
  calibratePalette,
  calibrationMatches,
  calibrationQuality,
  clampLiveGuide,
  classifyFaceSamples,
  defaultCalibration,
  guideToCalibration,
  liveCameraCalibration,
  type CalibrationQuality,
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
    expect(clampLiveGuide({ scale: 9, dx: 5, dy: -5 })).toEqual({ scale: LIVE_GUIDE_SCALE_MAX, dx: 0.51, dy: -0.0625, rot: 0, warp: null });
    const tiny = clampLiveGuide({ scale: 0.01, dx: -5, dy: 5 });
    expect(tiny.scale).toBe(LIVE_GUIDE_SCALE_MIN);
    expect(tiny.rot).toBe(0);
    expect(tiny.warp).toBeNull();
    expect(tiny.dx).toBeCloseTo(-0.82827, 4);
    expect(tiny.dy).toBeCloseTo(0.43, 4);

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
    const aspect = 16 / 9;
    for (let i = 0; i < base.length; i++) {
      expect(next[i].x).toBeCloseTo(0.5 + (base[i].x - 0.5) * 0.5 + 0.06 / aspect, 6);
      expect(next[i].y).toBeCloseTo(0.5 + (base[i].y - 0.5) * 0.5 - 0.03, 6);
    }
    // The three faces still meet at the moved near top corner (dx is in video-height units).
    const cornerX = 0.5 + 0.06 / aspect;
    const corner = moved
      .map((f) => f.quad as [number, number][])
      .filter((q) => q.some(([x, y]) => Math.abs(x - cornerX) < 1e-6 && Math.abs(y - 0.47) < 1e-6));
    expect(corner.length).toBe(3);
  });

  it("keeps the guide inside portrait frames and applies rotation/warp", () => {
    const portrait = guideToCalibration(DEFAULT_LIVE_GUIDE, 9 / 16);
    for (const p of quadPoints(portrait)) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-9);
      expect(p.x).toBeLessThanOrEqual(1 + 1e-9);
      expect(p.y).toBeGreaterThanOrEqual(-1e-9);
      expect(p.y).toBeLessThanOrEqual(1 + 1e-9);
    }
    const warped = clampLiveGuide({ ...DEFAULT_LIVE_GUIDE, rot: 0.2, warp: [[0.01, -0.02], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]] }, 9 / 16);
    expect(warped.rot).toBeCloseTo(0.2, 6);
    expect(warped.warp?.[0]).toEqual([0.01, -0.02]);
    expect(guideToCalibration(warped, 9 / 16)).not.toEqual(portrait);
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

  it("accepts near matches by sticker tolerance, not by a high ratio", () => {
    const q = (known: number, matched: number): CalibrationQuality => ({
      known,
      matched,
      ratio: known ? matched / known : 0,
      total: 27,
    });
    expect(calibrationMatches(q(27, 27))).toBe(true);
    expect(calibrationMatches(q(27, 24))).toBe(true); // exactly 3 mismatches
    expect(calibrationMatches(q(27, 23))).toBe(false);
    // Occlusion: 18 readable stickers still calibrate, 17 do not.
    expect(calibrationMatches(q(18, 16))).toBe(true);
    expect(calibrationMatches(q(18, 14))).toBe(false);
    expect(calibrationMatches(q(17, 17))).toBe(false);
    // A 0.8 ratio is not required: 21/27 = 0.78 with 3 mismatches is accepted.
    expect(calibrationMatches(q(24, 21))).toBe(true);
    // An explicit tolerance can tighten the gate.
    expect(calibrationMatches(q(27, 24), 2)).toBe(false);
  });
});

describe("autoAlignGuide", () => {
  /* Perspective projection matching the pose model in vision.ts (video-height units). */
  const CUBE_KEYS: [number, number, number][] = [
    [-1, 1, -1],
    [1, 1, -1],
    [1, -1, -1],
    [1, -1, 1],
    [-1, -1, 1],
    [-1, 1, 1],
    [1, 1, 1],
  ];
  const ISO_FACE_KEYS: [string, [number, number, number, number]][] = [
    ["U", [0, 1, 6, 5]],
    ["F", [5, 6, 3, 4]],
    ["R", [6, 1, 2, 3]],
  ];

  function renderCubeFrame(state: CubeState, W = 320, H = 180) {
    // Same pose as the first fast seed in autoAlignGuide: a typical U/F/R view.
    const q = { yaw: -0.7, pitch: 0.5, roll: 0, f: 0.2143, p: 0.18, tx: 0, ty: 0 };
    const cy = Math.cos(q.yaw);
    const sy = Math.sin(q.yaw);
    const cx = Math.cos(q.pitch);
    const sx = Math.sin(q.pitch);
    const pts = CUBE_KEYS.map(([X, Y, Z]) => {
      const x1 = X * cy + Z * sy;
      const z1 = -X * sy + Z * cy;
      const y2 = x1 * Math.sin(q.roll) + Y * Math.cos(q.roll);
      const y3 = y2 * cx - z1 * sx;
      const z3 = y2 * sx + z1 * cx;
      const denom = Math.max(0.3, 1 - q.p * z3);
      return [q.tx + (q.f * x1) / denom, q.ty - (q.f * y3) / denom] as [number, number];
    });
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      data[i * 4] = 52;
      data[i * 4 + 1] = 46;
      data[i * 4 + 2] = 40;
      data[i * 4 + 3] = 255;
    }
    const aspect = W / H;
    const paint = (px: number, py: number, rgb: [number, number, number]) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = Math.round(px) + dx;
          const y = Math.round(py) + dy;
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const k = (y * W + x) * 4;
          data[k] = rgb[0];
          data[k + 1] = rgb[1];
          data[k + 2] = rgb[2];
        }
      }
    };
    for (const [face, keys] of ISO_FACE_KEYS) {
      const colors = state.faceColors(FACE_INDEX[face as keyof typeof FACE_INDEX]);
      const quad = keys.map((k) => pts[k]);
      const [tl, tr, br, bl] = quad;
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const u = (c + 0.5) / N;
          const v = (r + 0.5) / N;
          const top = [tl[0] + (tr[0] - tl[0]) * u, tl[1] + (tr[1] - tl[1]) * u];
          const bot = [bl[0] + (br[0] - bl[0]) * u, bl[1] + (br[1] - bl[1]) * u];
          const x = top[0] + (bot[0] - top[0]) * v;
          const y = top[1] + (bot[1] - top[1]) * v;
          paint((0.5 + x / aspect) * W, (0.5 + y) * H, FACE_RGB[colors[r * N + c]]);
        }
      }
    }
    return { width: W, height: H, data } as unknown as ImageData;
  }

  it("finds a perspective cube that the default guide does not cover", () => {
    const scramble = "R U F' L2 D B R2 U'";
    const state = scrambleState(scramble);
    const image = renderCubeFrame(state);
    const aspect = image.width / image.height;
    const aligned = autoAlignGuide(image, state, N, aspect, DEFAULT_LIVE_GUIDE);
    expect(aligned).not.toBeNull();
    expect(aligned!.score).toBeGreaterThanOrEqual(0.85);
    expect(aligned!.good).toBe(aligned!.cells);
    expect(calibrationMatches(aligned!.quality)).toBe(true);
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

  it("detects a hidden-face turn that changes exactly 3 visible stickers", () => {
    // With this scramble, L' changes 3 visible U/F/R stickers. That equals the 3×3 noise
    // tolerance, so it must still enter the candidate search instead of being ignored as
    // an unchanged cube.
    const scramble = "R U F' L2 D B R2 U'";
    const start = scrambleState(scramble);
    const tracker = new VisionTracker(N, ["U", "F", "R"], scramble);
    const initial = classifyFaceSamples(frameFromState(start), calibratePalette(N, FACES, start, frameFromState(start)));
    expect(tracker.process(initial, 0).matched).toBe(true);

    const next = start.clone();
    expect(next.apply("L'")).toBe(true);
    const raw = frameFromState(next);
    const observed = classifyFaceSamples(raw, calibratePalette(N, FACES, next, raw));
    const changed = observed.U!.reduce((n, c, i) => n + (c !== initial.U![i] ? 1 : 0), 0) +
      observed.F!.reduce((n, c, i) => n + (c !== initial.F![i] ? 1 : 0), 0) +
      observed.R!.reduce((n, c, i) => n + (c !== initial.R![i] ? 1 : 0), 0);
    expect(changed).toBe(3);

    const first = tracker.process(observed, 100);
    expect(first.moves).toEqual([]);
    expect(first.mismatch).toBe(3);
    const second = tracker.process(observed, 200);
    expect(second.moves.map((m) => m.move)).toEqual(["L'"]);
    expect(second.lost).toBe(false);
  });

  it("detects two fast turns that land between samples", () => {
    const scramble = "R U F' L2 D B R2 U'";
    const start = scrambleState(scramble);
    const tracker = new VisionTracker(N, ["U", "F", "R"], scramble);
    const initial = classifyFaceSamples(frameFromState(start), calibratePalette(N, FACES, start, frameFromState(start)));
    expect(tracker.process(initial, 0).matched).toBe(true);

    const next = start.clone();
    expect(next.apply("R")).toBe(true);
    expect(next.apply("U")).toBe(true);
    const raw = frameFromState(next);
    const observed = classifyFaceSamples(raw, calibratePalette(N, FACES, next, raw));
    expect(tracker.process(observed, 100).moves).toEqual([]);
    const accepted = tracker.process(observed, 200);
    expect(accepted.moves.map((m) => m.move)).toEqual(["R", "U"]);
    // The internal state must match the physical cube so the following turn is incremental.
    expect(tracker.state.faceColors(0)).toEqual(next.faceColors(0));
    expect(tracker.moves.map((m) => m.move)).toEqual(["R", "U"]);
  });

  it("chains consecutive turns without losing the state", () => {
    const scramble = "R U F' L2 D B R2 U'";
    const start = scrambleState(scramble);
    const tracker = new VisionTracker(N, ["U", "F", "R"], scramble);
    const raw0 = frameFromState(start);
    tracker.process(classifyFaceSamples(raw0, calibratePalette(N, FACES, start, raw0)), 0);
    const seq = ["R", "U'", "F2", "D", "L2", "B"];
    const state = start.clone();
    let t = 100;
    for (const mv of seq) {
      expect(state.apply(mv)).toBe(true);
      const raw = frameFromState(state);
      const obs = classifyFaceSamples(raw, calibratePalette(N, FACES, state, raw));
      tracker.process(obs, t);
      const res = tracker.process(obs, t + 50);
      expect(res.moves.map((m) => m.move)).toEqual([mv]);
      t += 200;
    }
    expect(tracker.moves.map((m) => m.move)).toEqual(seq);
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
