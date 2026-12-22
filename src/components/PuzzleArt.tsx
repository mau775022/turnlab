import { useId } from "react";
import type { PuzzleKind } from "../lib/events";

/** Stylised schematic for non-cubic WCA puzzles (megaminx, pyraminx, skewb, square-1, clock). */
export function PuzzleArt({ kind, accent }: { kind: PuzzleKind; accent: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <div className="puzzle-art">
      <svg viewBox="0 0 280 280" className="puzzle-art-svg" role="img" aria-label={`Ilustración de ${kind}`}>
        <defs>
          <radialGradient id={`glow-${id}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={accent} stopOpacity="0.28" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`face-${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={accent} />
            <stop offset="100%" stopColor="#0f172a" />
          </linearGradient>
        </defs>
        <circle cx="140" cy="140" r="128" fill={`url(#glow-${id})`} />
        {kind === "megaminx" && <Megaminx accent={accent} />}
        {kind === "pyraminx" && <Pyraminx accent={accent} />}
        {kind === "skewb" && <Skewb accent={accent} />}
        {kind === "square1" && <Square1 accent={accent} />}
        {kind === "clock" && <ClockArt accent={accent} />}
      </svg>
      <div className="puzzle-art-caption">
        <span className="puzzle-art-name">Vista esquemática</span>
        <span>Los movimientos en vivo se registran con el pad, un cubo compatible o el puente USB.</span>
      </div>
    </div>
  );
}

function pentagonPoints(cx: number, cy: number, r: number, rot = -90): string {
  return Array.from({ length: 5 }, (_, i) => {
    const a = ((rot + i * 72) * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join(" ");
}

function Megaminx({ accent }: { accent: string }) {
  const colors = [accent, "#22d3ee", "#a78bfa", "#fbbf24", "#f472b6", "#34d399"];
  const cx = 140;
  const cy = 146;
  return (
    <g>
      <polygon points={pentagonPoints(cx, cy, 112)} fill="#0b1019" stroke="rgba(255,255,255,0.14)" strokeWidth="2" />
      {colors.map((c, i) => {
        const a1 = ((-90 + i * 72) * Math.PI) / 180;
        const a2 = ((-90 + (i + 1) * 72) * Math.PI) / 180;
        const r1 = 110;
        const r2 = 52;
        const p1 = [cx + r1 * Math.cos(a1), cy + r1 * Math.sin(a1)];
        const p2 = [cx + r1 * Math.cos(a2), cy + r1 * Math.sin(a2)];
        const p3 = [cx + r2 * Math.cos(a2), cy + r2 * Math.sin(a2)];
        const p4 = [cx + r2 * Math.cos(a1), cy + r2 * Math.sin(a1)];
        return (
          <polygon
            key={i}
            points={`${p1[0]},${p1[1]} ${p2[0]},${p2[1]} ${p3[0]},${p3[1]} ${p4[0]},${p4[1]}`}
            fill={c}
            opacity={0.78 - (i % 2) * 0.16}
            stroke="#0b1019"
            strokeWidth="3"
            strokeLinejoin="round"
          />
        );
      })}
      <polygon points={pentagonPoints(cx, cy, 50)} fill="#0b1019" stroke="rgba(255,255,255,0.18)" strokeWidth="2" />
      <polygon points={pentagonPoints(cx, cy, 26)} fill={accent} opacity="0.95" />
      {Array.from({ length: 5 }, (_, i) => {
        const a = ((-90 + i * 72) * Math.PI) / 180;
        return <circle key={i} cx={cx + 80 * Math.cos(a)} cy={cy + 80 * Math.sin(a)} r="5" fill="#0b1019" opacity="0.75" />;
      })}
    </g>
  );
}

function Pyraminx({ accent }: { accent: string }) {
  const top = [140, 34];
  const left = [34, 226];
  const right = [246, 226];
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const tl = mid(top, left);
  const tr = mid(top, right);
  const bl = mid(left, right);
  const center = mid(tl, bl);
  const leftMidOuter = mid(top, bl);
  const rightMidOuter = mid(top, bl);
  void leftMidOuter;
  void rightMidOuter;
  const colors = ["#22d3ee", "#fbbf24", "#a78bfa", accent];
  return (
    <g stroke="#0b1019" strokeWidth="4" strokeLinejoin="round">
      <polygon points={`${top} ${left} ${center}`} fill={colors[0]} opacity="0.85" />
      <polygon points={`${top} ${center} ${right}`} fill={colors[1]} opacity="0.82" />
      <polygon points={`${left} ${bl} ${center}`} fill={colors[2]} opacity="0.82" />
      <polygon points={`${bl} ${right} ${center}`} fill={colors[3]} opacity="0.88" />
      <polygon points={`${top} ${tl} ${tr}`} fill={colors[2]} opacity="0.7" />
      <polygon points={`${tl} ${left} ${bl}`} fill={colors[1]} opacity="0.68" />
      <polygon points={`${tr} ${bl} ${right}`} fill={colors[0]} opacity="0.7" />
      <polygon points={`${tl} ${tr} ${bl}`} fill="#0b1019" opacity="0.25" />
      <polygon points={`${top} ${left} ${right}`} fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="2" />
      <circle cx="140" cy={center[1]} r="6" fill="#fff" opacity="0.9" />
    </g>
  );
}

function Skewb({ accent }: { accent: string }) {
  const cx = 140;
  const cy = 140;
  const r = 96;
  const pts = (rot: number) =>
    Array.from({ length: 4 }, (_, i) => {
      const a = ((rot + i * 90) * Math.PI) / 180;
      return `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`;
    }).join(" ");
  const colors = [accent, "#22d3ee", "#fbbf24", "#a78bfa"];
  return (
    <g>
      <polygon points={pts(45)} fill="#0b1019" stroke="rgba(255,255,255,0.16)" strokeWidth="2" />
      {colors.map((c, i) => (
        <polygon
          key={i}
          points={pts(45 + i * 90)}
          fill={c}
          opacity={0.72 - i * 0.08}
          stroke="#0b1019"
          strokeWidth="4"
          strokeLinejoin="round"
        />
      ))}
      {[0, 90, 180, 270].map((rot) => {
        const a = ((rot + 45) * Math.PI) / 180;
        return <rect key={rot} x={cx + 48 * Math.cos(a) - 19} y={cy + 48 * Math.sin(a) - 19} width="38" height="38" rx="9" fill="#0b1019" stroke="rgba(255,255,255,0.14)" strokeWidth="2" transform={`rotate(${rot + 45} ${cx + 48 * Math.cos(a)} ${cy + 48 * Math.sin(a)})`} />;
      })}
      <circle cx={cx} cy={cy} r="16" fill={accent} opacity="0.9" />
    </g>
  );
}

function Square1({ accent }: { accent: string }) {
  const colorsTop = ["#f1f5f9", "#22c55e", accent, "#22c55e", "#f1f5f9", "#22c55e"];
  const colorsBottom = ["#fbbf24", "#f97316", "#fbbf24", "#fbbf24", "#f97316", "#fbbf24"];
  const skew = 20;
  return (
    <g transform="translate(0, 6)">
      {colorsTop.map((c, i) => {
        const x = 42 + i * 33;
        return (
          <polygon
            key={`t${i}`}
            points={`${x + skew},74 ${x + 33 + skew},74 ${x + 33},118 ${x},118`}
            fill={c}
            opacity="0.9"
            stroke="#0b1019"
            strokeWidth="2.5"
          />
        );
      })}
      {colorsBottom.map((c, i) => {
        const x = 42 + i * 33;
        return (
          <polygon
            key={`b${i}`}
            points={`${x + skew},150 ${x + 33 + skew},150 ${x + 33},194 ${x},194`}
            fill={c}
            opacity="0.9"
            stroke="#0b1019"
            strokeWidth="2.5"
          />
        );
      })}
      <polygon points="26,60 250,60 228,128 4,128" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="2" />
      <polygon points="4,140 228,140 250,208 26,208" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="2" />
      <line x1="128" y1="58" x2="110" y2="128" stroke="#0b1019" strokeWidth="5" />
      <line x1="110" y1="140" x2="128" y2="210" stroke="#0b1019" strokeWidth="5" />
      <text x="140" y="138" textAnchor="middle" fontSize="16" fontWeight="800" fill={accent} fontFamily="var(--font-mono)">
        /
      </text>
    </g>
  );
}

function ClockArt({ accent }: { accent: string }) {
  const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <g>
      <rect x="62" y="54" width="156" height="172" rx="26" fill="#0b1019" stroke="rgba(255,255,255,0.16)" strokeWidth="3" />
      {cells.map((i) => {
        const r = Math.floor(i / 3);
        const c = i % 3;
        const cx = 94 + c * 46;
        const cy = 92 + r * 48;
        const front = [0, 1, 3, 5, 7, 8].includes(i);
        const color = front ? accent : "#475569";
        const angle = ((i * 47 + 20) * Math.PI) / 180;
        return (
          <g key={i}>
            <circle cx={cx} cy={cy} r="19" fill="#111827" stroke={color} strokeWidth={front ? 2.4 : 1.6} opacity={front ? 1 : 0.6} />
            <line x1={cx} y1={cy} x2={cx + 12 * Math.cos(angle)} y2={cy + 12 * Math.sin(angle)} stroke={color} strokeWidth="2.6" strokeLinecap="round" opacity={front ? 0.95 : 0.5} />
            <circle cx={cx} cy={cy} r="2.6" fill={color} />
          </g>
        );
      })}
      <circle cx="140" cy="60" r="5" fill="rgba(255,255,255,0.35)" />
      <circle cx="140" cy="226" r="5" fill="rgba(255,255,255,0.35)" />
    </g>
  );
}
