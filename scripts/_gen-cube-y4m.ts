/*
 * Synthetic "phone camera" clip for end-to-end testing of the live vision tracker.
 * Renders a perspective projection of a 3D 3x3 cube (pose via yaw/pitch/roll), applies
 * scripted moves and writes an uncompressed Y4M file that Chromium can feed as a fake
 * webcam (--use-file-for-fake-video-capture).
 *
 * Usage: npx tsx scripts/_gen-cube-y4m.ts <out.y4m> [scramble] [moves...] [options]
 *   --yaw=-35 --pitch=24 --roll=0 --tx=0 --ty=0 --zoom=1 --dist=5.2 --fov=52
 *   --cal=6 --hold=1.1 --noise=5 --light=1 --tint=1,1,1 --bg=52,46,40 --w=480 --h=270 --fps=15
 *   --texture=0.04 (per-sticker brightness jitter) --blur=0 (box blur radius)
 */
import fs from "node:fs";
import { applyAlgToSolved, FACE_RGB, faceletGeometry, type CubeState } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const posArgs = args.filter((a) => !a.startsWith("--"));
const out = posArgs[0] || "cube.y4m";
const scramble = posArgs[1] !== undefined ? posArgs[1] : "R U F' L2 D B R2 U'";
const moves = posArgs.slice(2);
if (moves.length === 0) moves.push("R", "U'", "F2", "L", "D", "B'", "U", "R2");

const W = Number(opt("w", "480"));
const H = Number(opt("h", "270"));
const FPS = Number(opt("fps", "15"));
const HOLD = Number(opt("hold", "1.1"));
const CAL_HOLD = Number(opt("cal", "6"));
const NOISE = Number(opt("noise", "5"));
const YAW = (Number(opt("yaw", "-35")) * Math.PI) / 180;
const PITCH = (Number(opt("pitch", "24")) * Math.PI) / 180;
const ROLL = (Number(opt("roll", "0")) * Math.PI) / 180;
const TX = Number(opt("tx", "0"));
const TY = Number(opt("ty", "0"));
const ZOOM = Number(opt("zoom", "1"));
const DIST = Number(opt("dist", "5.2"));
const FOV = (Number(opt("fov", "52")) * Math.PI) / 180;
const BG = opt("bg", "52,46,40").split(",").map(Number);
const LIGHT = Number(opt("light", "1"));
const TINT = opt("tint", "1,1,1").split(",").map(Number);
const TEXTURE = Number(opt("texture", "0.05"));
const BLUR = Number(opt("blur", "0"));
const N = 3;
type V3 = [number, number, number];

function rotY(v: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}
function rotX(v: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}
function rotZ(v: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}
/** Cube → world rotation (camera sits at +z looking towards -z). */
function rotate(v: V3): V3 {
  return rotX(rotZ(rotY(v, YAW), ROLL), PITCH);
}

const geom = faceletGeometry(N);
const cellHalf = 1 / N; // cube spans [-1, 1]^3
const stickerHalf = cellHalf * 0.86;
const F = H / 2 / Math.tan(FOV / 2) * ZOOM;
const LIGHT_DIR: V3 = [0.25, 0.75, 0.6];
const lightLen = Math.hypot(...LIGHT_DIR);

function project(v: V3): [number, number, number] {
  const depth = DIST - v[2];
  return [W / 2 + (F * v[0]) / depth + TX * W, H / 2 - (F * v[1]) / depth + TY * H, depth];
}

function render(state: CubeState): Uint8Array {
  const buf = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      // soft radial vignette background
      const dx = x / W - 0.5;
      const dy = y / H - 0.5;
      const k = 0.72 + 0.55 * (1 - Math.min(1, Math.sqrt(dx * dx + dy * dy) * 1.4));
      buf[i] = BG[0] * k;
      buf[i + 1] = BG[1] * k;
      buf[i + 2] = BG[2] * k;
    }
  }
  const poly = (pts: [number, number][], r: number, g: number, b: number) => {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(H - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) {
      const sy = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b2 = pts[(i + 1) % pts.length];
        if ((a[1] <= sy && b2[1] > sy) || (b2[1] <= sy && a[1] > sy)) {
          xs.push(a[0] + ((sy - a[1]) / (b2[1] - a[1])) * (b2[0] - a[0]));
        }
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
        const x1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 3;
          buf[i] = r;
          buf[i + 1] = g;
          buf[i + 2] = b;
        }
      }
    }
  };

  interface FaceDraw {
    face: number;
    centerZ: number;
    outline: [number, number][];
    stickers: { pts: [number, number][]; color: number; shade: number }[];
  }
  const draws: FaceDraw[] = [];
  for (let face = 0; face < 6; face++) {
    const normal = geom[face * N * N].normal as V3;
    const rn = rotate(normal);
    // A face is visible when its normal points towards the camera.
    const toCam: V3 = [-rn[0], -rn[1], DIST - rn[2]];
    if (rn[0] * toCam[0] + rn[1] * toCam[1] + rn[2] * toCam[2] <= 0.05) continue;
    // Tangents: the two axes perpendicular to the normal.
    const axis = normal[0] !== 0 ? 0 : normal[1] !== 0 ? 1 : 2;
    const t1: V3 = axis === 0 ? [0, 0, 1] : axis === 1 ? [1, 0, 0] : [1, 0, 0];
    const t2: V3 = axis === 0 ? [0, 1, 0] : axis === 1 ? [0, 0, 1] : [0, 1, 0];
    const centerR = rn;
    const outline = (
      [
        [-1, 1],
        [1, 1],
        [1, -1],
        [-1, -1],
      ] as [number, number][]
    ).map(([a, b]) => {
      const p: V3 = [
        normal[0] + t1[0] * a + t2[0] * b,
        normal[1] + t1[1] * a + t2[1] * b,
        normal[2] + t1[2] * a + t2[2] * b,
      ];
      const pr = project(rotate(p));
      return [pr[0], pr[1]] as [number, number];
    });
    const shadeBase =
      0.55 +
      0.45 *
        Math.max(0, (rn[0] * LIGHT_DIR[0] + rn[1] * LIGHT_DIR[1] + rn[2] * LIGHT_DIR[2]) / lightLen);
    const stickers: FaceDraw["stickers"] = [];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const g = geom[face * N * N + r * N + c];
        // World-space facelet centre on the cube surface.
        const base: V3 = [
          ((g.pos[0] + 0.5) / N) * 2 - 1 + g.normal[0] * cellHalf,
          ((g.pos[1] + 0.5) / N) * 2 - 1 + g.normal[1] * cellHalf,
          ((g.pos[2] + 0.5) / N) * 2 - 1 + g.normal[2] * cellHalf,
        ];
        const corners = (
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ] as [number, number][]
        ).map(([a, b]) => {
          const p: V3 = [
            base[0] + t1[0] * a * stickerHalf + t2[0] * b * stickerHalf,
            base[1] + t1[1] * a * stickerHalf + t2[1] * b * stickerHalf,
            base[2] + t1[2] * a * stickerHalf + t2[2] * b * stickerHalf,
          ];
          const pr = project(rotate(p));
          return [pr[0], pr[1]] as [number, number];
        });
        // Deterministic per-sticker texture / print variation.
        const hash = Math.sin((face * 31 + r * 7 + c * 13) * 12.9898) * 43758.5453;
        const jitter = (hash - Math.floor(hash)) * 2 - 1;
        stickers.push({ pts: corners, color: state.colorAt(face, r, c), shade: shadeBase * (1 + TEXTURE * jitter) });
      }
    }
    draws.push({ face, centerZ: centerR[2], outline, stickers });
  }
  draws.sort((a, b) => a.centerZ - b.centerZ);
  for (const d of draws) {
    poly(d.outline, 14 * LIGHT, 14 * LIGHT, 16 * LIGHT);
    for (const s of d.stickers) {
      const rgb = FACE_RGB[s.color];
      const k = LIGHT * s.shade;
      poly(s.pts, rgb[0] * k, rgb[1] * k, rgb[2] * k);
    }
  }
  // Optional box blur.
  if (BLUR > 0) {
    const tmp = new Float32Array(buf.length);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let ch = 0; ch < 3; ch++) {
          let sum = 0;
          let n = 0;
          for (let dx = -BLUR; dx <= BLUR; dx++) {
            const xx = Math.min(W - 1, Math.max(0, x + dx));
            sum += buf[(y * W + xx) * 3 + ch];
            n++;
          }
          tmp[(y * W + x) * 3 + ch] = sum / n;
        }
      }
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let ch = 0; ch < 3; ch++) {
          let sum = 0;
          let n = 0;
          for (let dy = -BLUR; dy <= BLUR; dy++) {
            const yy = Math.min(H - 1, Math.max(0, y + dy));
            sum += tmp[(yy * W + x) * 3 + ch];
            n++;
          }
          buf[(y * W + x) * 3 + ch] = sum / n;
        }
      }
    }
  }

  const ySize = W * H;
  const cSize = (W / 2) * (H / 2);
  const yuv = new Uint8Array(ySize + 2 * cSize);
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * 2 - 1;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const r = buf[i] * TINT[0] + (NOISE ? rnd() * NOISE : 0);
      const g = buf[i + 1] * TINT[1] + (NOISE ? rnd() * NOISE : 0);
      const b = buf[i + 2] * TINT[2] + (NOISE ? rnd() * NOISE : 0);
      yuv[y * W + x] = Math.max(16, Math.min(235, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    }
  }
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      let u = 0;
      let v = 0;
      for (const [ox, oy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const i = ((y + oy) * W + (x + ox)) * 3;
        const r = buf[i] * TINT[0];
        const g = buf[i + 1] * TINT[1];
        const b = buf[i + 2] * TINT[2];
        u += -0.168736 * r - 0.331264 * g + 0.5 * b;
        v += 0.5 * r - 0.418688 * g - 0.081312 * b;
      }
      const ci = (y / 2) * (W / 2) + x / 2;
      yuv[ySize + ci] = Math.max(16, Math.min(240, Math.round(128 + u / 4)));
      yuv[ySize + cSize + ci] = Math.max(16, Math.min(240, Math.round(128 + v / 4)));
    }
  }
  return yuv;
}

const states: { state: CubeState; frames: number; label: string }[] = [];
let cur = applyAlgToSolved(3, tokenizeAlg(scramble));
states.push({ state: cur.clone(), frames: Math.round(CAL_HOLD * FPS), label: "calibrate" });
for (const m of moves) {
  if (!cur.apply(m)) throw new Error("invalid move " + m);
  states.push({ state: cur.clone(), frames: Math.max(2, Math.round(HOLD * FPS)), label: m });
}

const fd = fs.openSync(out, "w");
fs.writeSync(fd, Buffer.from(`YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`));
let count = 0;
for (const seg of states) {
  for (let f = 0; f < seg.frames; f++) {
    const yuv = render(seg.state);
    fs.writeSync(fd, Buffer.from("FRAME\n"));
    fs.writeSync(fd, Buffer.from(yuv));
    count++;
  }
}
fs.closeSync(fd);
console.log(
  JSON.stringify({
    out,
    scramble,
    moves,
    frames: count,
    fps: FPS,
    seconds: +(count / FPS).toFixed(1),
    size: `${W}x${H}`,
    pose: { yaw: +((YAW * 180) / Math.PI).toFixed(1), pitch: +((PITCH * 180) / Math.PI).toFixed(1), roll: +((ROLL * 180) / Math.PI).toFixed(1), tx: TX, ty: TY, zoom: ZOOM, dist: DIST, fov: +((FOV * 180) / Math.PI).toFixed(1) },
  }),
);
