import { Trophy, TrendingDown, TrendingUp } from "lucide-react";
import type { AverageResult, SessionStats } from "../lib/stats";
import { formatMs, formatSolveTime } from "../lib/format";

function fmtAvg(v: AverageResult): string {
  if (v === undefined) return "—";
  if (v === null) return "DNF";
  return formatMs(v);
}

export function StatsStrip({ stats, improvement }: { stats: SessionStats; improvement?: number }) {
  return (
    <div className="stats-strip">
      <div className="stat-cell">
        <span className="stat-label">
          <Trophy size={12} /> Mejor
        </span>
        <span className="stat-value accent">{stats.best ? formatSolveTime(stats.best) : "—"}</span>
      </div>
      <div className="stat-cell">
        <span className="stat-label">Ao5</span>
        <span className={`stat-value ${stats.ao5 === null ? "danger" : ""}`}>{fmtAvg(stats.ao5)}</span>
      </div>
      <div className="stat-cell">
        <span className="stat-label">Ao12</span>
        <span className={`stat-value ${stats.ao12 === null ? "danger" : ""}`}>{fmtAvg(stats.ao12)}</span>
      </div>
      <div className="stat-cell">
        <span className="stat-label">Ao100</span>
        <span className={`stat-value ${stats.ao100 === null ? "danger" : ""}`}>{fmtAvg(stats.ao100)}</span>
      </div>
      <div className="stat-cell">
        <span className="stat-label">
          Media
          {improvement !== undefined && improvement > 0 ? (
            <span className="trend good">
              <TrendingDown size={11} /> {formatMs(Math.abs(improvement), 1)}
            </span>
          ) : improvement !== undefined && improvement < 0 ? (
            <span className="trend bad">
              <TrendingUp size={11} /> {formatMs(Math.abs(improvement), 1)}
            </span>
          ) : null}
        </span>
        <span className="stat-value">{stats.mean !== undefined ? formatMs(stats.mean) : "—"}</span>
      </div>
      <div className="stat-cell">
        <span className="stat-label">Solves</span>
        <span className="stat-value">
          {stats.count}
          {stats.dnfCount > 0 && <small className="stat-sub"> · {stats.dnfCount} DNF</small>}
        </span>
      </div>
    </div>
  );
}

export { fmtAvg };
