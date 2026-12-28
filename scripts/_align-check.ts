/*
 * Dev harness: runs the live-camera vision pipeline over a Y4M clip without a browser.
 * Usage: npx tsx scripts/_align-check.ts <clip.y4m> <scramble> [moves...]
 */
import fs from "node:fs";
import { applyAlgToSolved, type CubeState } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import {
  DEFAULT_LIVE_GUIDE,
  LIVE_FACES,
  VisionTracker,
  autoAlignGuide,
  calibratePalette,
  calibrationMatches,
  calibrationQuality,
  clampLiveGuide,
  classifyFaceSamples,
  guideToCalibration,
  sampleCalibrationRGB,
  type LiveGuide,
  type RGB,
} from "../src/lib/vision";

const [, , clip, scramble, ...moves] = process.argv;
const buf = fs.readFileSync(clip);
const nl = buf.indexOf(0x0a);
const header = buf.subarray(0, nl).toString("latin1");
const m = /W(\d+) H(\d+)/.exec(header);
const W = Number(m![1]);
const H = Number(m![2]);
const ySize = W * H;
const cSize = (W / 2) * (H / 2);
const frameLen = 6 + ySize + 2 * cSize;
const frames: number[][] = [];
for (let off = nl + 1; off + frameLen <= buf.length; off += frameLen) {
  frames.push([off]);
}
const count = frames.length;

function toImageData(index: number): ImageData {
  const off = frames[index][0] + 6;
  const Y = buf.subarray(off, off + ySize);
  const U = buf.subarray(off + ySize, off + ySize + cSize);
  const V = buf.subarray(off + ySize + cSize, off + frameLen);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const cy = y >> 1;
      const cx = x >> 1;
      const yv = Y[y * W + x] - 16;
      const uv = U[cy * (W / 2) + cx] - 128;
      const vv = V[cy * (W / 2) + cx] - 128;
      const i = (y * W + x) * 4;
      data[i] = Math.max(0, Math.min(255, Math.round(1.164 * yv + 1.596 * vv)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(1.164 * yv - 0.392 * uv - 0.813 * vv)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(1.164 * yv + 2.017 * uv)));
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data, colorSpace: "srgb" } as ImageData;
}

const expected: CubeState = applyAlgToSolved(3, tokenizeAlg(scramble || ""));
const aspect = W / H;
const image = toImageData(3);

// --- default guide quality
{
  const faces = guideToCalibration(DEFAULT_LIVE_GUIDE, aspect);
  const raw = sampleCalibrationRGB(image, faces, 3);
  const palette = calibratePalette(3, faces, expected, raw);
  const q = calibrationQuality(classifyFaceSamples(raw, palette), expected, LIVE_FACES, 3);
  console.log("default guide quality:", q, "accepted:", calibrationMatches(q));
}

// --- optional: evaluate at the true projected cube corners (debug aid)
if (process.env.TRUTH) {
  const DEG = Math.PI / 180;
  const rotY = (v: number[], a: number) => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
  const rotX = (v: number[], a: number) => [v[0], v[1] * Math.cos(a) - v[2] * Math.sin(a), v[1] * Math.sin(a) + v[2] * Math.cos(a)];
  const rotZ = (v: number[], a: number) => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a), v[2]];
  const yaw = Number(process.env.YAW ?? -35) * DEG;
  const pitch = Number(process.env.PITCH ?? 24) * DEG;
  const roll = Number(process.env.ROLL ?? 0) * DEG;
  const dist = Number(process.env.DIST ?? 5.2);
  const fov = Number(process.env.FOV ?? 52) * DEG;
  const zoom = Number(process.env.ZOOM ?? 1);
  const tx = Number(process.env.TX ?? 0);
  const ty = Number(process.env.TY ?? 0);
  const F = (H / 2 / Math.tan(fov / 2)) * zoom;
  const corners = [
    [-1, 1, -1],
    [1, 1, -1],
    [1, -1, -1],
    [1, -1, 1],
    [-1, -1, 1],
    [-1, 1, 1],
    [1, 1, 1],
  ];
  const pts = corners.map((c) => {
    const v = rotX(rotZ(rotY(c, yaw), roll), pitch);
    const px = W / 2 + (F * v[0]) / (dist - v[2]) + tx * W;
    const py = H / 2 - (F * v[1]) / (dist - v[2]) + ty * H;
    return [(px - W / 2) / H, (py - H / 2) / H];
  });
  const ISO = [
    [0, -0.35],
    [0.3031, -0.175],
    [0.3031, 0.175],
    [0, 0.35],
    [-0.3031, 0.175],
    [-0.3031, -0.175],
    [0, 0],
  ];
  const truth = clampLiveGuide({ scale: 1, dx: 0, dy: 0, rot: 0, warp: pts.map((p, i) => [p[0] - ISO[i][0], p[1] - ISO[i][1]]) as [number, number][] }, aspect);
  const tf = guideToCalibration(truth, aspect);
  const traw = sampleCalibrationRGB(image, tf, 3);
  const tpal = calibratePalette(3, tf, expected, traw);
  const tq = calibrationQuality(classifyFaceSamples(traw, tpal), expected, LIVE_FACES, 3);
  console.log("TRUTH pts:", JSON.stringify(pts.map((p) => p.map((v) => +v.toFixed(3)))));
  console.log("TRUTH guide:", JSON.stringify(truth));
  console.log("TRUTH quality:", tq, "accepted:", calibrationMatches(tq));
  {
    const { FACE_INDEX } = await import("../src/lib/cubeState");
    const { colourConsistency } = await import("../src/lib/vision");
    const expCols: number[] = [];
    for (const face of LIVE_FACES) expCols.push(...expected.faceColors(FACE_INDEX[face]));
    const samples = [...(traw.U || []), ...(traw.F || []), ...(traw.R || [])];
    console.log("TRUTH consistency:", colourConsistency(samples, expCols));
    console.log("TRUTH raw U:", JSON.stringify(traw.U?.map((c) => c && c.map(Math.round))));
  }
  const fromTruth = autoAlignGuide(image, expected, 3, aspect, truth);
  if (fromTruth) console.log("FROM TRUTH:", fromTruth.score.toFixed(3), fromTruth.good, JSON.stringify(fromTruth.quality), "accepted:", calibrationMatches(fromTruth.quality));
}

// --- auto align
const t0 = performance.now();
const res = autoAlignGuide(image, expected, 3, aspect, DEFAULT_LIVE_GUIDE);
const dt = performance.now() - t0;
if (!res) {
  console.log("no align result");
  process.exit(1);
}
console.log("align ms:", dt.toFixed(1));
console.log("score:", res.score.toFixed(3), "good:", res.good, "/", res.cells);
console.log("quality:", res.quality, "accepted:", calibrationMatches(res.quality));
console.log("guide:", JSON.stringify(res.guide));

// --- tracking from auto-aligned guide over the whole clip
const guide: LiveGuide = clampLiveGuide(res.guide, aspect);
const faces = guideToCalibration(guide, aspect);
const tracker = new VisionTracker(3, LIVE_FACES, scramble || "");
let palette: RGB[] = res.palette;
const detected: string[] = [];
const step = Math.max(1, Math.round(count / (Number(process.env.SAMPLES) || 60)));
let mismatchFrames = 0;
for (let i = 0; i < count; i += step) {
  const img = toImageData(i);
  const raw = sampleCalibrationRGB(img, faces, 3);
  const classified = classifyFaceSamples(raw, palette);
  const q = calibrationQuality(classified, tracker.state, LIVE_FACES, 3);
  if (q.known - q.matched > 3 || q.known < 21) mismatchFrames++;
  const out = tracker.process(classified, i);
  if (process.env.DEBUG) console.log(i, JSON.stringify(out), "known/matched", calibrationQuality(classified, tracker.state, LIVE_FACES, 3));
  if (out.moves.length) detected.push(...out.moves.map((mm) => mm.move));
  if (out.lost) detected.push("(lost)");
}
console.log("frames:", count, "step:", step, "mismatchFrames:", mismatchFrames);
console.log("detected:", detected.join(" "));
console.log("expected:", moves.join(" "));
