import type { Penalty, Solve } from "../../shared/types";

/** Effective time in ms (Infinity for DNF). */
export function effectiveMs(solve: Pick<Solve, "timeMs" | "penalty">): number {
  if (solve.penalty === "DNF") return Infinity;
  return solve.timeMs + (solve.penalty === "+2" ? 2000 : 0);
}

export function sortByDate(solves: Solve[]): Solve[] {
  return [...solves].sort((a, b) => a.createdAt - b.createdAt);
}

export function applyPenalty(solve: Solve, penalty: Penalty): Solve {
  return { ...solve, penalty };
}

export type AverageResult = number | null | undefined;

/**
 * WCA-style average of N: removes the best and worst result, DNF counts as worst.
 * - undefined: not enough solves
 * - null: DNF average (two or more DNFs, or a DNF outside the trimmed worst)
 * - number: average in ms
 */
export function averageOfN(sortedAsc: Solve[], n: number): AverageResult {
  if (sortedAsc.length < n || n <= 0) return undefined;
  const slice = sortedAsc.slice(-n);
  const times = slice.map(effectiveMs);
  if (n === 1) return times[0] === Infinity ? null : times[0];
  const dnfCount = times.filter((t) => t === Infinity).length;
  if (dnfCount >= 2) return null;
  if (dnfCount === 1) {
    const finite = times.filter((t) => t !== Infinity).sort((a, b) => a - b);
    // Remove the single DNF (worst) and the best solve.
    const remaining = finite.slice(1);
    if (remaining.length === 0) return null;
    return remaining.reduce((a, b) => a + b, 0) / remaining.length;
  }
  const sorted = [...times].sort((a, b) => a - b);
  const trimmed = sorted.slice(1, -1);
  return trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
}

export function rollingAverages(sortedAsc: Solve[], n: number): AverageResult[] {
  return sortedAsc.map((_, i) => {
    if (i + 1 < n) return undefined;
    return averageOfN(sortedAsc.slice(0, i + 1), n);
  });
}

export function meanOf(solves: Solve[]): number | undefined {
  const finite = solves.map(effectiveMs).filter((t) => t !== Infinity);
  if (finite.length === 0) return undefined;
  return finite.reduce((a, b) => a + b, 0) / finite.length;
}

export function stdDev(solves: Solve[]): number | undefined {
  const finite = solves.map(effectiveMs).filter((t) => t !== Infinity);
  if (finite.length < 2) return undefined;
  const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
  const variance = finite.reduce((a, b) => a + (b - mean) ** 2, 0) / finite.length;
  return Math.sqrt(variance);
}

export interface SessionStats {
  count: number;
  validCount: number;
  dnfCount: number;
  plus2Count: number;
  best: Solve | null;
  worst: Solve | null;
  mean?: number;
  stdDev?: number;
  ao5: AverageResult;
  ao12: AverageResult;
  ao50: AverageResult;
  ao100: AverageResult;
  mo3: AverageResult;
  totalTimeMs: number;
  last?: Solve;
}

export function sessionStats(solves: Solve[]): SessionStats {
  const sorted = sortByDate(solves);
  const valid = sorted.filter((s) => s.penalty !== "DNF");
  let best: Solve | null = null;
  for (const s of valid) {
    if (!best || effectiveMs(s) < effectiveMs(best)) best = s;
  }
  let worst: Solve | null = null;
  for (const s of sorted) {
    if (!worst || effectiveMs(s) > effectiveMs(worst)) worst = s;
  }
  const last3 = sorted.slice(-3);
  const mo3 = last3.length === 3 ? meanOf(last3) : undefined;
  return {
    count: sorted.length,
    validCount: valid.length,
    dnfCount: sorted.filter((s) => s.penalty === "DNF").length,
    plus2Count: sorted.filter((s) => s.penalty === "+2").length,
    best,
    worst,
    mean: meanOf(sorted),
    stdDev: stdDev(sorted),
    ao5: averageOfN(sorted, 5),
    ao12: averageOfN(sorted, 12),
    ao50: averageOfN(sorted, 50),
    ao100: averageOfN(sorted, 100),
    mo3,
    totalTimeMs: sorted.reduce((acc, s) => acc + (s.penalty === "DNF" ? s.timeMs : effectiveMs(s)), 0),
    last: sorted[sorted.length - 1],
  };
}

/** Improvement: compares the average of the first half with the second half (in ms). */
export function improvementMs(solves: Solve[]): number | undefined {
  const valid = sortByDate(solves).filter((s) => s.penalty !== "DNF");
  if (valid.length < 6) return undefined;
  const half = Math.floor(valid.length / 2);
  const first = valid.slice(0, half).map(effectiveMs);
  const second = valid.slice(-half).map(effectiveMs);
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  return avg(first) - avg(second);
}

/** Converts a solve to CSV. */
export function solvesToCsv(solves: Solve[]): string {
  const header = [
    "id",
    "event",
    "time_ms",
    "effective_ms",
    "penalty",
    "moves_htm",
    "tps",
    "source",
    "scramble",
    "solution",
    "created_at",
    "notes",
  ];
  const rows = solves.map((s) => {
    const meta = s.meta as { htm?: number; tps?: number } | undefined;
    return [
      s.id,
      s.event,
      s.timeMs,
      s.penalty === "DNF" ? "" : effectiveMs(s),
      s.penalty,
      meta?.htm ?? "",
      meta?.tps !== undefined ? Number(meta.tps).toFixed(2) : "",
      s.source,
      s.scramble,
      s.moves.map((m) => m.move).join(" "),
      new Date(s.createdAt).toISOString(),
      s.notes || "",
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(",");
  });
  return [header.join(","), ...rows].join("\n");
}
