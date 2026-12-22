import { useEffect, useMemo, useRef } from "react";
import type { MoveToken, PhaseSplit } from "../../shared/types";
import { formatMs } from "../lib/format";
import { PAUSE_THRESHOLD_MS } from "../lib/analysis";
import { splitMoveLabel } from "../lib/notation";

const FACE_LETTERS = ["U", "R", "F", "D", "L", "B"];

export function faceClassForMove(move: string): string {
  const clean = move.trim().replace(/’/g, "'");
  if (/^[xyz](2'?|'|2)?$/.test(clean) || clean === "Rot") return "rot";
  if (clean === "/") return "sq";
  if (clean.startsWith("(")) return "sq";
  const m = /^(\d+)?([A-Za-z])/.exec(clean);
  if (!m) return "other";
  const letter = m[2].toUpperCase();
  const idx = FACE_LETTERS.indexOf(letter);
  if (idx >= 0) return `f-${letter}`;
  if (letter === "M") return "f-L";
  if (letter === "E") return "f-D";
  if (letter === "S") return "f-F";
  if (clean === "ALL") return "sq";
  return "other";
}

export function MoveChip({
  move,
  time,
  active,
  dim,
  confidence,
  onClick,
  title,
}: {
  move: string;
  time?: number;
  active?: boolean;
  dim?: boolean;
  confidence?: number;
  onClick?: () => void;
  title?: string;
}) {
  const { base, suffix } = splitMoveLabel(move);
  const fc = faceClassForMove(move);
  return (
    <button
      type="button"
      className={`move-chip ${fc} ${active ? "active" : ""} ${dim ? "dim" : ""}`}
      onClick={onClick}
      title={title ?? `${move}${time !== undefined ? ` · ${formatMs(time)}` : ""}${confidence !== undefined ? ` · conf. ${(confidence * 100).toFixed(0)}%` : ""}`}
      disabled={!onClick}
    >
      <span className="move-base">{base}</span>
      {suffix && <sup>{suffix}</sup>}
      {time !== undefined && <span className="move-time">{formatMs(time)}</span>}
    </button>
  );
}

/** Wrapping move list with pause markers and auto-scroll. */
export function MoveStream({
  moves,
  activeIndex,
  onMoveClick,
  emptyText = "Los movimientos aparecerán aquí en cuanto empieces a resolver.",
  showTimes = false,
  autoScroll = true,
  compact = false,
}: {
  moves: MoveToken[];
  activeIndex?: number;
  onMoveClick?: (index: number) => void;
  emptyText?: string;
  showTimes?: boolean;
  autoScroll?: boolean;
  compact?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [moves.length, autoScroll]);

  const items: React.ReactNode[] = [];
  moves.forEach((m, i) => {
    const gap = i > 0 ? m.t - moves[i - 1].t : 0;
    if (i > 0 && gap >= PAUSE_THRESHOLD_MS) {
      items.push(
        <span key={`pause-${i}`} className="pause-marker" title={`Pausa de ${formatMs(gap)}`}>
          <span className="pause-icon">⏸</span> {formatMs(gap)}
        </span>,
      );
    }
    items.push(
      <MoveChip
        key={`${i}-${m.move}`}
        move={m.move}
        time={showTimes ? m.t : undefined}
        active={activeIndex === i}
        dim={activeIndex !== undefined && i > activeIndex}
        confidence={m.confidence}
        onClick={onMoveClick ? () => onMoveClick(i) : undefined}
      />,
    );
  });

  if (moves.length === 0) {
    return <div className={`move-stream empty ${compact ? "compact" : ""}`}>{emptyText}</div>;
  }

  return (
    <div ref={scrollRef} className={`move-stream ${compact ? "compact" : ""}`}>
      {items}
    </div>
  );
}

const PHASE_COLORS: Record<string, string> = {
  Cross: "#5eead4",
  F2L: "#c6f24e",
  OLL: "#fbbf24",
  PLL: "#a78bfa",
  Cara: "#c6f24e",
  PBL: "#a78bfa",
  Centros: "#c6f24e",
  Final: "#64748b",
};

export function phaseColor(name: string): string {
  return PHASE_COLORS[name] || "#94a3b8";
}

/** Horizontal timeline with one tick per move and tall spikes for pauses. */
export function MoveTimeline({
  moves,
  totalMs,
  phases = [],
  height = 86,
}: {
  moves: MoveToken[];
  totalMs: number;
  phases?: PhaseSplit[];
  height?: number;
}) {
  const W = 620;
  const H = 86;
  const padX = 4;
  const top = 8;
  const baseline = 58;
  const total = Math.max(1, totalMs, moves.length ? moves[moves.length - 1].t : 1);

  const segments = useMemo(() => {
    const out: { name: string; from: number; to: number }[] = [];
    phases.forEach((p, i) => {
      const from = i === 0 ? 0 : phases[i - 1].atMs;
      const to = i === phases.length - 1 ? total : p.atMs;
      out.push({ name: p.name, from, to: Math.max(from, to) });
    });
    return out;
  }, [phases, total]);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="move-timeline" style={{ height }} preserveAspectRatio="none" role="img" aria-label="Línea de tiempo de movimientos y pausas">
      {segments.map((seg, i) => {
        const x1 = padX + (seg.from / total) * (W - padX * 2);
        const x2 = padX + (seg.to / total) * (W - padX * 2);
        return (
          <rect
            key={`${seg.name}-${i}`}
            x={x1}
            y={top}
            width={Math.max(0, x2 - x1)}
            height={H - top - 14}
            fill={phaseColor(seg.name)}
            opacity={0.075}
          />
        );
      })}
      <line x1={padX} x2={W - padX} y1={baseline + 0.5} y2={baseline + 0.5} stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
      {moves.map((m, i) => {
        const x = padX + (Math.min(total, Math.max(0, m.t)) / total) * (W - padX * 2);
        const gap = i > 0 ? m.t - moves[i - 1].t : 0;
        const isPause = gap >= PAUSE_THRESHOLD_MS;
        const h = isPause ? Math.min(44, 12 + gap / 45) : 12;
        return (
          <g key={i}>
            {isPause && (
              <rect
                x={padX + (moves[i - 1].t / total) * (W - padX * 2)}
                y={top}
                width={Math.max(1, x - (padX + (moves[i - 1].t / total) * (W - padX * 2)))}
                height={H - top - 14}
                fill="var(--red)"
                opacity={0.12}
              />
            )}
            <line
              x1={x}
              x2={x}
              y1={baseline - h}
              y2={baseline}
              stroke={isPause ? "var(--red)" : "var(--accent)"}
              strokeWidth={isPause ? 2 : 1.4}
              strokeLinecap="round"
              opacity={isPause ? 0.95 : 0.85}
            >
              <title>{`${i + 1}. ${m.move} · ${formatMs(m.t)}${isPause ? ` · pausa previa ${formatMs(gap)}` : ""}`}</title>
            </line>
          </g>
        );
      })}
      <text x={padX} y={H - 2} fontSize="9.5" fill="var(--text-3)" fontFamily="var(--font-mono)">
        0.00
      </text>
      <text x={W - padX} y={H - 2} fontSize="9.5" fill="var(--text-3)" textAnchor="end" fontFamily="var(--font-mono)">
        {formatMs(total)}
      </text>
    </svg>
  );
}

/** Stacked phase bar + legend. */
export function PhaseBreakdown({ phases, timeMs }: { phases: PhaseSplit[]; timeMs: number }) {
  if (!phases.length) return null;
  const total = Math.max(timeMs, phases[phases.length - 1].atMs, 1);
  return (
    <div className="phase-breakdown">
      <div className="phase-bar">
        {phases.map((p, i) => {
          const from = i === 0 ? 0 : phases[i - 1].atMs;
          const to = p.atMs;
          const width = Math.max(0.8, ((to - from) / total) * 100);
          return (
            <div
              key={`${p.name}-${i}`}
              className="phase-seg"
              style={{ width: `${width}%`, background: phaseColor(p.name) }}
              title={`${p.name}: ${formatMs(to - from)} · ${p.moves} movs`}
            />
          );
        })}
      </div>
      <div className="phase-legend">
        {phases.map((p, i) => {
          const from = i === 0 ? 0 : phases[i - 1].atMs;
          return (
            <div className="phase-row" key={`${p.name}-${i}`}>
              <span className="phase-dot" style={{ background: phaseColor(p.name) }} />
              <span className="phase-name">{p.name}</span>
              <span className="phase-moves">{p.moves} movs</span>
              <span className="phase-time">{formatMs(p.atMs - from)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
