import { useMemo, useState } from "react";
import type { Solve } from "../../shared/types";
import { formatMs, formatSolveTime } from "../lib/format";
import { effectiveMs, rollingAverages, sortByDate } from "../lib/stats";

/** Line chart of solve times with a rolling ao5 overlay. */
export function TimeChart({ solves, height = 240 }: { solves: Solve[]; height?: number }) {
  const sorted = useMemo(() => sortByDate(solves), [solves]);
  const [hover, setHover] = useState<number | null>(null);
  const W = 680;
  const H = 260;
  const padL = 54;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  if (sorted.length === 0) {
    return <div className="chart-empty">Aún no hay solves en esta sesión.</div>;
  }

  const effective = sorted.map(effectiveMs);
  const finite = effective.filter((v) => Number.isFinite(v));
  const minV = finite.length ? Math.min(...finite) : 0;
  const maxV = finite.length ? Math.max(...finite) : 1000;
  // Keep at least a one-second window so a single solve (or near-identical times)
  // still produces readable, distinct axis labels.
  const span = Math.max(1000, maxV - minV);
  const yMin = Math.max(0, minV - span * 0.18, finite.length === 1 ? Math.max(0, minV - 1000) : 0);
  const yMax = maxV + span * 0.18;
  const ySpan = Math.max(1, yMax - yMin);
  const xAt = (i: number) => padL + (sorted.length === 1 ? innerW / 2 : (i / (sorted.length - 1)) * innerW);
  const yAt = (v: number) => padT + innerH - ((Math.min(v, yMax) - yMin) / ySpan) * innerH;

  const ao5 = rollingAverages(sorted, 5);
  let linePath = "";
  let started = false;
  effective.forEach((v, i) => {
    if (!Number.isFinite(v)) {
      started = false;
      return;
    }
    const cmd = started ? "L" : "M";
    linePath += `${cmd}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)} `;
    started = true;
  });
  let areaPath = "";
  if (linePath) {
    const firstFinite = effective.findIndex((v) => Number.isFinite(v));
    let lastFinite = -1;
    effective.forEach((v, i) => {
      if (Number.isFinite(v)) lastFinite = i;
    });
    areaPath = `${linePath} L${xAt(lastFinite).toFixed(1)},${(padT + innerH).toFixed(1)} L${xAt(firstFinite).toFixed(1)},${(padT + innerH).toFixed(1)} Z`;
  }

  let avgPath = "";
  let avgStarted = false;
  ao5.forEach((v, i) => {
    if (typeof v !== "number") {
      avgStarted = false;
      return;
    }
    avgPath += `${avgStarted ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)} `;
    avgStarted = true;
  });

  const gridValues = [0, 0.33, 0.66, 1].map((t) => yMin + ySpan * (1 - t));
  const hoverSolve = hover !== null ? sorted[hover] : null;

  return (
    <div className="chart-wrap" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="timeArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {gridValues.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={yAt(v)} y2={yAt(v)} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 5" />
            <text x={padL - 8} y={yAt(v) + 4} textAnchor="end" fontSize="10.5" fill="var(--text-3)" fontFamily="var(--font-mono)">
              {formatMs(v)}
            </text>
          </g>
        ))}
        {sorted.length > 1 && (
          <>
            <text x={padL} y={H - 8} fontSize="10.5" fill="var(--text-3)">
              1
            </text>
            <text x={W - padR} y={H - 8} textAnchor="end" fontSize="10.5" fill="var(--text-3)">
              {sorted.length}
            </text>
          </>
        )}
        {areaPath && <path d={areaPath} fill="url(#timeArea)" />}
        {avgPath && <path d={avgPath} fill="none" stroke="var(--cyan)" strokeWidth="1.8" strokeDasharray="5 4" opacity="0.9" />}
        {linePath && <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />}
        {sorted.map((s, i) => {
          const v = effective[i];
          const isDnf = !Number.isFinite(v);
          const cx = xAt(i);
          const cy = isDnf ? padT + 4 : yAt(v);
          return (
            <g key={s.id}>
              {isDnf ? (
                <text x={cx} y={cy + 4} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--red)">
                  ×
                </text>
              ) : (
                <circle
                  cx={cx}
                  cy={cy}
                  r={hover === i ? 5.5 : 3.4}
                  fill={s.penalty === "+2" ? "var(--amber)" : "var(--accent)"}
                  stroke="var(--bg-1)"
                  strokeWidth="1.5"
                />
              )}
              <rect
                x={cx - Math.max(8, innerW / Math.max(1, sorted.length) / 2)}
                y={padT}
                width={Math.max(16, innerW / Math.max(1, sorted.length))}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover((h) => (h === i ? null : h))}
              />
            </g>
          );
        })}
        {hoverSolve && hover !== null && (
          <g
            transform={`translate(${Math.min(W - padR - 120, Math.max(padL, xAt(hover) - 60))}, ${Math.max(padT + 4, (Number.isFinite(effective[hover]) ? yAt(effective[hover]) : padT) - 48)})`}
            pointerEvents="none"
          >
            <rect width="120" height="38" rx="8" fill="#0c1018" stroke="rgba(255,255,255,0.14)" />
            <text x="10" y="16" fontSize="11" fontWeight="700" fill="var(--text-1)" fontFamily="var(--font-mono)">
              {formatSolveTime(hoverSolve)}
            </text>
            <text x="10" y="30" fontSize="9.5" fill="var(--text-3)">
              Solve #{hover + 1} · {hoverSolve.moves.length} movs
            </text>
          </g>
        )}
      </svg>
      <div className="chart-legend">
        <span>
          <i className="dot accent" /> Tiempo
        </span>
        <span>
          <i className="dot cyan" /> Media móvil (ao5)
        </span>
      </div>
    </div>
  );
}

/** Histogram of valid solve times. */
export function DistributionChart({ solves }: { solves: Solve[] }) {
  const times = useMemo(
    () => solves.map(effectiveMs).filter((t) => Number.isFinite(t)),
    [solves],
  );
  if (times.length < 2) {
    return <div className="chart-empty">Necesitas al menos 2 solves válidos para ver la distribución.</div>;
  }
  const min = Math.min(...times);
  const max = Math.max(...times);
  const bins = Math.min(10, Math.max(4, Math.ceil(Math.sqrt(times.length))));
  const width = (max - min) / bins || 1;
  const counts = new Array(bins).fill(0);
  for (const t of times) {
    const idx = Math.min(bins - 1, Math.floor((t - min) / width));
    counts[idx]++;
  }
  const maxCount = Math.max(...counts);
  return (
    <div className="dist-chart">
      {counts.map((count, i) => {
        const from = min + i * width;
        const to = from + width;
        const isBest = min >= from && min <= to;
        return (
          <div className="dist-col" key={i} title={`${formatMs(from)} – ${formatMs(to)}: ${count} solves`}>
            <div className="dist-count">{count || ""}</div>
            <div className="dist-bar-track">
              <div
                className={`dist-bar ${isBest ? "best" : ""}`}
                style={{ height: `${Math.max(4, (count / maxCount) * 100)}%` }}
              />
            </div>
            <div className="dist-label">{formatMs(from, 0)}</div>
          </div>
        );
      })}
    </div>
  );
}
