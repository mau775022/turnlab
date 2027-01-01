import { memo, useMemo } from "react";
import { FACE_HEX, faceletGeometry, type CubeState } from "../lib/cubeState";

type P2 = [number, number];

/** Isometric projection of a 3D point (cube spans -1..1 on every axis). */
function project(x: number, y: number, z: number): P2 {
  return [0.8660254 * (x - z), 0.5 * (x + z) - y];
}

/** SVG path for a polygon with rounded corners (quadratic curves at every vertex). */
function roundedPolygon(points: P2[], radius: number): string {
  const n = points.length;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const cur = points[i];
    const next = points[(i + 1) % n];
    const ax = prev[0] - cur[0];
    const ay = prev[1] - cur[1];
    const bx = next[0] - cur[0];
    const by = next[1] - cur[1];
    const la = Math.hypot(ax, ay) || 1;
    const lb = Math.hypot(bx, by) || 1;
    const r = Math.min(radius, la / 2.2, lb / 2.2);
    const p1x = cur[0] + (ax / la) * r;
    const p1y = cur[1] + (ay / la) * r;
    const p2x = cur[0] + (bx / lb) * r;
    const p2y = cur[1] + (by / lb) * r;
    out.push(`${i === 0 ? "M" : "L"}${p1x.toFixed(3)} ${p1y.toFixed(3)}`);
    out.push(`Q${cur[0].toFixed(3)} ${cur[1].toFixed(3)} ${p2x.toFixed(3)} ${p2y.toFixed(3)}`);
  }
  out.push("Z");
  return out.join("");
}

const HEX: P2[] = [
  project(-1, 1, -1),
  project(1, 1, -1),
  project(1, -1, -1),
  project(1, -1, 1),
  project(-1, -1, 1),
  project(-1, 1, 1),
];

/** Visible faces of the isometric cube with their darkening amount (0 = fully lit). */
const VISIBLE_FACES: { face: number; shade: number; outline: P2[] }[] = [
  {
    face: 0, // U
    shade: 0,
    outline: [project(-1, 1, -1), project(1, 1, -1), project(1, 1, 1), project(-1, 1, 1)],
  },
  {
    face: 2, // F
    shade: 0.1,
    outline: [project(-1, 1, 1), project(1, 1, 1), project(1, -1, 1), project(-1, -1, 1)],
  },
  {
    face: 1, // R
    shade: 0.22,
    outline: [project(1, 1, -1), project(1, -1, -1), project(1, -1, 1), project(1, 1, 1)],
  },
];

const ROUNDED_HEX = roundedPolygon(HEX, 0.16);
const FACE_OUTLINES = VISIBLE_FACES.map((f) => ({
  face: f.face,
  shade: f.shade,
  d: roundedPolygon(f.outline, 0.05),
}));

/** Corner projections for every facelet of an NxN cube (cached per size). */
const stickerCache = new Map<number, string[]>();

function stickerPaths(n: number): string[] {
  const cached = stickerCache.get(n);
  if (cached) return cached;
  const geom = faceletGeometry(n);
  const sc = 2 / n;
  const inset = (0.5 - 0.075) * sc;
  const out: string[] = new Array(6 * n * n);
  for (let i = 0; i < geom.length; i++) {
    const g = geom[i];
    const cx = (g.pos[0] - (n - 1) / 2) * sc;
    const cy = (g.pos[1] - (n - 1) / 2) * sc;
    const cz = (g.pos[2] - (n - 1) / 2) * sc;
    const [nx, ny, nz] = g.normal;
    // The two axes lying on the face are the ones whose normal component is zero.
    const axes: number[] = [];
    if (nx === 0) axes.push(0);
    if (ny === 0) axes.push(1);
    if (nz === 0) axes.push(2);
    const [a, b] = axes;
    const signs: [number, number][] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    const corners: P2[] = signs.map(([sa, sb]) => {
      const p = [cx, cy, cz];
      p[a] += sa * inset;
      p[b] += sb * inset;
      return project(p[0], p[1], p[2]);
    });
    out[i] = roundedPolygon(corners, 0.055);
  }
  stickerCache.set(n, out);
  return out;
}

/**
 * Small isometric 3D cube drawn as crisp SVG (three visible faces: U, F, R) from a
 * `CubeState`. Used as the thumbnail of every step in the Full solve reconstruction so
 * the step list does not need one WebGL context per step.
 */
export const CubeThumb = memo(function CubeThumb({ state, size = 72, className = "" }: { state: CubeState; size?: number; className?: string }) {
  const n = state.n;
  const paths = useMemo(() => stickerPaths(n), [n]);
  const height = Math.round(size * 1.14);
  return (
    <svg
      className={`cube-thumb ${className}`.trim()}
      width={size}
      height={height}
      viewBox="-1.86 -2.12 3.72 4.24"
      role="img"
      aria-label={`Cubo ${n}x${n}`}
    >
      <path d={ROUNDED_HEX} fill="#090b10" stroke="rgba(255,255,255,0.12)" strokeWidth="0.035" />
      {FACE_OUTLINES.map((f) => (
        <g key={f.face}>
          {Array.from({ length: n * n }, (_, i) => {
            const r = Math.floor(i / n);
            const c = i % n;
            const color = state.colorAt(f.face, r, c);
            return <path key={i} d={paths[f.face * n * n + i]} fill={FACE_HEX[color] || "#555"} />;
          })}
          {f.shade > 0 && <path d={f.d} fill={`rgba(0,0,0,${f.shade})`} pointerEvents="none" />}
        </g>
      ))}
    </svg>
  );
});
