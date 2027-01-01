import { describe, expect, it } from "vitest";
import type { MoveToken, Penalty, Solve } from "../shared/types";
import { PAUSE_THRESHOLD_MS, analyzeMoves, detectPhases, isCrossDone, isSolveComplete, solveSteps } from "../src/lib/analysis";
import { applyAlgToSolved } from "../src/lib/cubeState";
import { averageOfN, effectiveMs, improvementMs, rollingAverages, sessionStats, solvesToCsv, sortByDate } from "../src/lib/stats";
import { formatMs, formatSolveTime, formatTotalMs, parseTimeInput } from "../src/lib/format";

function solve(timeMs: number, penalty: Penalty = "OK", createdAt = 0): Solve {
  return {
    id: `${timeMs}-${penalty}-${createdAt}`,
    sessionId: "s",
    event: "333",
    scramble: "",
    moves: [],
    timeMs,
    source: "manual",
    penalty,
    createdAt,
  };
}

function moves(pairs: [string, number][]): MoveToken[] {
  return pairs.map(([move, t]) => ({ move, t }));
}

describe("Stats (WCA averages)", () => {
  it("computes ao5 by dropping best and worst", () => {
    const list = [10, 11, 12, 13, 14].map((s, i) => solve(s * 1000, "OK", i));
    expect(averageOfN(list, 5)).toBe(12000);
  });

  it("returns undefined when there are not enough solves", () => {
    const list = [10, 11, 12, 13].map((s, i) => solve(s * 1000, "OK", i));
    expect(averageOfN(list, 5)).toBeUndefined();
  });

  it("handles a single DNF as the worst solve", () => {
    const list = [solve(10000, "OK", 1), solve(11000, "OK", 2), solve(12000, "OK", 3), solve(13000, "OK", 4), solve(5000, "DNF", 5)];
    expect(averageOfN(list, 5)).toBe(12000);
  });

  it("gives a DNF average with two or more DNFs", () => {
    const list = [solve(10000, "OK", 1), solve(11000, "DNF", 2), solve(12000, "OK", 3), solve(13000, "OK", 4), solve(5000, "DNF", 5)];
    expect(averageOfN(list, 5)).toBeNull();
  });

  it("applies +2 to the effective time", () => {
    expect(effectiveMs(solve(9000, "+2"))).toBe(11000);
    expect(effectiveMs(solve(9000, "DNF"))).toBe(Infinity);
    const list = [solve(10000, "+2", 1), solve(10000, "OK", 2), solve(11000, "OK", 3), solve(12000, "OK", 4), solve(14000, "OK", 5)];
    // Effective: 12, 10, 11, 12, 14 → drop 10 and 14 → (11 + 12 + 12) / 3
    expect(averageOfN(list, 5)).toBeCloseTo(11666.67, 1);
  });

  it("uses only the last N solves, ordered by date", () => {
    const raw = [solve(30000, "OK", 1), solve(10000, "OK", 2), solve(11000, "OK", 3), solve(12000, "OK", 4), solve(13000, "OK", 5), solve(14000, "OK", 6)];
    const sorted = sortByDate(raw);
    expect(averageOfN(sorted, 5)).toBe(12000);
    expect(rollingAverages(sorted, 5)).toEqual([undefined, undefined, undefined, undefined, 12000, 12000]);
  });

  it("summarises a session", () => {
    const list = [solve(10000, "OK", 1), solve(10000, "+2", 2), solve(12000, "DNF", 3), solve(9000, "OK", 4), solve(8000, "OK", 5)];
    const s = sessionStats(list);
    expect(s.count).toBe(5);
    expect(s.dnfCount).toBe(1);
    expect(s.plus2Count).toBe(1);
    expect(s.validCount).toBe(4);
    expect(s.best?.timeMs).toBe(8000);
    expect(s.worst?.penalty).toBe("DNF");
    expect(s.ao5).toBeCloseTo((9000 + 10000 + 12000) / 3, 5);
    expect(s.ao12).toBeUndefined();
    expect(s.mo3).toBe(8500); // last 3: 12000 (DNF), 9000, 8000 → mean of the two valid solves
    expect(s.mean).toBeCloseTo((10000 + 12000 + 9000 + 8000) / 4, 5);
    expect(s.totalTimeMs).toBe(10000 + 12000 + 12000 + 9000 + 8000);
  });

  it("reports improvement between halves", () => {
    const list = [20, 19, 18, 15, 14, 13].map((s, i) => solve(s * 1000, "OK", i));
    expect(improvementMs(list)).toBe(5000);
    expect(improvementMs(list.slice(0, 5))).toBeUndefined();
  });

  it("exports CSV with escaped fields", () => {
    const s = { ...solve(12340, "OK", 0), scramble: 'R U "x"', moves: [{ move: "R", t: 100 }], notes: "ok" };
    const csv = solvesToCsv([s]);
    const lines = csv.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("effective_ms");
    expect(lines[1]).toContain('"R U ""x"""');
    expect(lines[1]).toContain('"12340"');
  });
});

describe("Formatting and parsing times", () => {
  it("formats milliseconds", () => {
    expect(formatMs(12340)).toBe("12.34");
    expect(formatMs(62345)).toBe("1:02.34");
    expect(formatMs(3723456)).toBe("1:02:03.45");
    expect(formatMs(999)).toBe("0.99");
    expect(formatMs(1234, 1)).toBe("1.2");
    expect(formatMs(1234, 0)).toBe("1");
    expect(formatMs(62345, 0)).toBe("1:02");
    expect(formatMs(3723456, 0)).toBe("1:02:03");
  });

  it("formats total training time in a readable way", () => {
    expect(formatTotalMs(0)).toBe("0 s");
    expect(formatTotalMs(1660)).toBe("1.7 s");
    expect(formatTotalMs(42000)).toBe("42 s");
    expect(formatTotalMs(125000)).toBe("2 min 5 s");
    expect(formatTotalMs(120000)).toBe("2 min");
    expect(formatTotalMs(3_840_000)).toBe("1 h 4 min");
  });

  it("formats solve times with penalty", () => {
    expect(formatSolveTime(solve(9000, "OK"))).toBe("9.00");
    expect(formatSolveTime(solve(9000, "+2"))).toBe("11.00+");
    expect(formatSolveTime(solve(9000, "DNF"))).toBe("DNF");
  });

  it("parses manual time input", () => {
    expect(parseTimeInput("12.34")).toBe(12340);
    expect(parseTimeInput("1:02.50")).toBe(62500);
    expect(parseTimeInput("1:02:03")).toBe(3723000);
    expect(parseTimeInput("9")).toBe(9000);
    expect(parseTimeInput("0")).toBe(0);
    expect(parseTimeInput("abc")).toBeNull();
    expect(parseTimeInput("")).toBeNull();
  });
});

describe("Move analysis", () => {
  it("counts HTM, ETM, rotations, doubles and pauses", () => {
    const list = moves([
      ["R", 500],
      ["U", 1000],
      ["R'", 1400],
      ["x", 2000],
      ["Rw", 2400],
      ["M2", 3200],
    ]);
    const meta = analyzeMoves(list, "333", 4000, "");
    // R, U, R', Rw (wide on 3x3 = 2 layers ETM), M2 → 5 face/slice/wide turns (x excluded)
    expect(meta.htm).toBe(5);
    expect(meta.etm).toBe(6);
    expect(meta.rotations).toBe(1);
    expect(meta.doubles).toBe(1);
    expect(meta.tps).toBeCloseTo(5 / 4, 5);
    // gaps: 500, 400, 600, 400, 800 → three pauses (500, 600 and 800), pause threshold 450
    expect(PAUSE_THRESHOLD_MS).toBe(450);
    expect(meta.pauseCount).toBe(3);
    expect(meta.longestPause).toBe(800);
    expect(meta.pauseTotal).toBe(1900);
    expect(meta.pauses?.[0]).toMatchObject({ afterMove: 1, beforeMove: "R", nextMove: "U", duration: 500 });
    expect(meta.pauses?.[1]).toMatchObject({ afterMove: 3, beforeMove: "R'", nextMove: "x", duration: 600 });
    expect(meta.pauses?.[2]).toMatchObject({ afterMove: 5, beforeMove: "Rw", nextMove: "M2", duration: 800 });
    expect(meta.faceCounts).toMatchObject({ R: 3, U: 1, M: 1, Rot: 1 });
  });

  it("ignores gaps below the pause threshold", () => {
    const meta = analyzeMoves(moves([["R", 500], ["U", 949], ["F", 1350]]), "333", 2000, "");
    expect(meta.pauseCount).toBe(0);
    expect(meta.longestPause).toBe(0);
  });

  it("analyses non-cubic puzzles without a state model", () => {
    const list = moves([
      ["R++", 1000],
      ["D--", 1500],
      ["U", 3000],
    ]);
    const meta = analyzeMoves(list, "minx", 4000, "");
    expect(meta.htm).toBe(3);
    expect(meta.pauseCount).toBe(2);
    expect(meta.longestPause).toBe(1500);
    expect(meta.pauseTotal).toBe(2000);
    expect(meta.phases).toEqual([]);
    const sq = analyzeMoves(moves([["(1,0)", 1000], ["/", 1200], ["(-3,0)", 1400], ["/", 1600]]), "sq1", 2000, "");
    expect(sq.htm).toBe(4);
    expect(sq.faceCounts).toMatchObject({ "R/L": 2, "/": 2 });
  });

  it("detects completion for cubic events only", () => {
    const sol = moves([["U", 500], ["R", 900], ["U'", 1300], ["R'", 1700]]);
    expect(isSolveComplete("333", "R U R' U'", sol)).toBe(true);
    expect(isSolveComplete("333", "R U R' U'", moves([["U", 500]]))).toBe(false);
    expect(isSolveComplete("minx", "", [])).toBe(false);
  });

  it("detects CFOP phases and the end-of-solve fallback", () => {
    const scramble = "F R U' R' U' R U R' F' R U R' U' R' F R F'";
    // Use the inverse of the scramble so the final state is definitely solved.
    const tokens = scramble.split(/\s+/).reverse().map((t) => (t.endsWith("'") ? t.slice(0, -1) : `${t}'`));
    const list = tokens.map((m, i) => ({ move: m, t: 500 + i * 200 }));
    const phases = detectPhases(list, "333", scramble, 500 + tokens.length * 200);
    expect(phases.length).toBeGreaterThan(0);
    expect(phases[phases.length - 1].name).toBe("PLL");
    expect(phases[phases.length - 1].atMs).toBe(list[list.length - 1].t);
    // All move counts across phases add up to the total number of moves.
    const totalMoves = phases.reduce((a, p) => a + p.moves, 0);
    expect(totalMoves).toBe(tokens.length);
  });

  it("returns no phases when no predicate is reached", () => {
    expect(detectPhases(moves([["R", 500], ["U", 900]]), "333", "F D L2", 1000)).toEqual([]);
  });

  it("cross predicate is false on a scrambled cube and true on a solved one", () => {
    expect(isCrossDone(applyAlgToSolved(3, []))).toBe(true);
    expect(isCrossDone(applyAlgToSolved(3, ["R", "U"]))).toBe(false);
  });
});

describe("solveSteps (Full solve reconstruction)", () => {
  const SUNE = "R U R' U R U2 R'";
  const T_PERM = "R U R' U' R' F R2 U' R' U' R U R' F'";

  /** Builds a scramble (inverse of `alg`) and timed moves for `alg`. */
  function fromAlg(alg: string) {
    const tokens = alg.trim().split(/\s+/);
    const inverse = tokens
      .slice()
      .reverse()
      .map((t) => (t.endsWith("'") ? t.slice(0, -1) : t.endsWith("2") ? t : `${t}'`));
    const list = tokens.map((move, i) => ({ move, t: (i + 1) * 200 }));
    return { scramble: inverse.join(" "), moves: list };
  }

  function expectPartition(steps: ReturnType<typeof solveSteps>, moves: { move: string; t: number }[]) {
    if (moves.length === 0) {
      expect(steps).toEqual([]);
      return;
    }
    expect(steps.length).toBeGreaterThan(0);
    expect(steps[0].from).toBe(0);
    expect(steps[steps.length - 1].to).toBe(moves.length);
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      expect(s.to).toBeGreaterThan(s.from);
      expect(s.moves.length).toBe(s.to - s.from);
      expect(s.moves.map((m) => m.move)).toEqual(moves.slice(s.from, s.to).map((m) => m.move));
      if (i > 0) expect(s.from).toBe(steps[i - 1].to);
    }
  }

  it("returns no steps without moves", () => {
    expect(solveSteps([], "333", "R U")).toEqual([]);
  });

  it("splits a CFOP solve into Cross, OLL and PLL", () => {
    const { scramble, moves: list } = fromAlg(`R U F' L D2 ${SUNE} ${T_PERM}`);
    const steps = solveSteps(list, "333", scramble);
    expect(steps.map((s) => s.name)).toEqual(["Cross", "OLL", "PLL"]);
    expect(steps.map((s) => s.kind)).toEqual(["cross", "oll", "pll"]);
    expect(steps[0].moves.map((m) => m.move)).toEqual(["R", "U", "F'", "L", "D2"]);
    expect(steps[1].moves.map((m) => m.move)).toEqual(SUNE.split(" "));
    expect(steps[2].moves.map((m) => m.move)).toEqual(T_PERM.split(" "));
    expectPartition(steps, list);
  });

  it("lists OLL and PLL even when the first two layers start solved", () => {
    const { scramble, moves: list } = fromAlg(`${SUNE} ${T_PERM}`);
    const steps = solveSteps(list, "333", scramble);
    expect(steps.map((s) => s.name)).toEqual(["OLL", "PLL"]);
    expect(steps[0].from).toBe(0);
    expectPartition(steps, list);
  });

  it("names F2L steps after the solved slot and keeps the partition", () => {
    const { scramble, moves: list } = fromAlg(
      "R' U F D2 L R U R' U' R U R' U' R U R' U' F' U F U R U' R' U' F' U F R U R' U R U2 R' R U R' U' R' F R2 U' R' U' R U R' F'",
    );
    const steps = solveSteps(list, "333", scramble);
    expect(steps.map((s) => s.name)).toEqual(["Cross", "F2L 4", "OLL", "PLL"]);
    expect(steps[1].kind).toBe("f2l");
    expect(steps[1].detail).toMatch(/^Par (FR|FL|BR|BL)$/);
    expectPartition(steps, list);
  });

  it("uses a single Solución step when no phase is reached", () => {
    const list = [
      { move: "R", t: 500 },
      { move: "U", t: 900 },
    ];
    const steps = solveSteps(list, "333", "F D L2");
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name: "Solución", kind: "all", from: 0, to: 2 });
    expectPartition(steps, list);
  });

  it("appends a Final step for a solve that does not finish", () => {
    const { scramble, moves: list } = fromAlg(`R U F' L D2 ${SUNE}`);
    const partial = list.slice(0, -2);
    const steps = solveSteps(partial, "333", scramble);
    expect(steps.map((s) => s.name)).toEqual(["Cross", "Final"]);
    expect(steps[1].moves).toHaveLength(partial.length - 5);
    expectPartition(steps, partial);
  });

  it("detects 2x2 PBL and treats non-cubic events as a single step", () => {
    const { scramble, moves: list } = fromAlg(T_PERM);
    const steps = solveSteps(list, "222", scramble);
    expect(steps.map((s) => s.name)).toEqual(["PBL"]);
    expectPartition(steps, list);

    const minx = [
      { move: "R++", t: 100 },
      { move: "U--", t: 500 },
    ];
    const flat = solveSteps(minx, "minx", "");
    expect(flat).toHaveLength(1);
    expect(flat[0].name).toBe("Solución");
    expect(flat[0].moves).toHaveLength(2);
  });
});
