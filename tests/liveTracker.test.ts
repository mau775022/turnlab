import { describe, expect, it } from "vitest";
import { applyAlgToSolved, CubeState, FACES, FACE_INDEX, rotationPermutation, type FaceLetter } from "../src/lib/cubeState";
import { tokenizeAlg } from "../src/lib/notation";
import { CubeTracker, LIVE_TRACK_FACES } from "../src/lib/cubeTracker";
import { PresenceGate, presenceLabel } from "../src/lib/presence";
import type { CellRead } from "../src/lib/color";

const N = 3;
const VISIBLE = LIVE_TRACK_FACES;

function observe(state: CubeState, faces: FaceLetter[] = VISIBLE, conf = 0.9): Partial<Record<FaceLetter, CellRead[]>> {
  const out: Partial<Record<FaceLetter, CellRead[]>> = {};
  for (const face of faces) {
    out[face] = state.faceColors(FACE_INDEX[face]).map((color) => ({ color, confidence: conf }));
  }
  return out;
}

function scramble(alg: string): CubeState {
  return applyAlgToSolved(N, tokenizeAlg(alg));
}

function run(tracker: CubeTracker, state: CubeState, frames: number, start: number, step: number, faces = VISIBLE) {
  const results = [];
  for (let i = 0; i < frames; i++) results.push(tracker.process(observe(state, faces), start + i * step));
  return results;
}

describe("CubeTracker · live turns", () => {
  it("does not mutate the cube on empty, unreadable or low-confidence frames", () => {
    const start = scramble("R U F'");
    const tracker = new CubeTracker(N, VISIBLE, start);
    const empty = tracker.process({}, 0);
    expect(empty.phase).toBe("LOW_CONFIDENCE");
    expect(empty.moves).toEqual([]);
    expect(empty.lost).toBe(false);
    // Unreadable cells mixed in: still ignored.
    const garbage: Partial<Record<FaceLetter, CellRead[]>> = {
      U: Array.from({ length: 9 }, () => ({ color: -1, confidence: 0 })),
      F: Array.from({ length: 9 }, () => ({ color: 2, confidence: 0.1 })),
      R: Array.from({ length: 9 }, () => ({ color: 1, confidence: 0.2 })),
    };
    const low = tracker.process(garbage, 100);
    expect(low.phase).toBe("LOW_CONFIDENCE");
    expect(low.moves).toEqual([]);
    expect(tracker.state.toString()).toBe(start.toString());
    expect(tracker.moves).toEqual([]);
  });

  it("accepts a simple R turn only after hysteresis and cooldown", () => {
    const start = scramble("F U");
    const tracker = new CubeTracker(N, VISIBLE, start);
    const after = start.clone();
    after.apply("R");
    const obs = observe(after);

    const first = tracker.process(obs, 1000);
    expect(first.moves).toEqual([]);
    expect(first.candidate).toEqual(["R"]);
    expect(first.phase).toBe("TRACKING");
    expect(tracker.state.toString()).toBe(start.toString());

    const second = tracker.process(obs, 1100);
    expect(second.moves.map((m) => m.move)).toEqual(["R"]);
    expect(second.matched).toBe(true);
    expect(tracker.state.toString()).toBe(after.toString());

    // Holding the same view does not fire the turn again.
    const third = tracker.process(obs, 1400);
    expect(third.moves).toEqual([]);
    expect(third.matched).toBe(true);
    expect(tracker.moves.map((m) => m.move)).toEqual(["R"]);
  });

  it("tracks a sequence of face turns including doubles and primes", () => {
    const tracker = new CubeTracker(N, VISIBLE, "");
    let state = CubeState.solved(N);
    const seq = ["U", "R'", "F2", "D", "L", "B'"];
    let t = 0;
    for (const mv of seq) {
      state = state.clone();
      state.apply(mv);
      // two confirming frames separated by more than the cooldown
      tracker.process(observe(state), t);
      t += 200;
      const step = tracker.process(observe(state), t);
      expect(step.moves.map((m) => m.move), mv).toEqual([mv]);
      t += 200;
    }
    expect(tracker.state.toString()).toBe(state.toString());
    expect(tracker.moves.map((m) => m.move)).toEqual(seq);
  });

  it("does not fire fast double turns before the cooldown", () => {
    const tracker = new CubeTracker(N, VISIBLE, "", { cooldownMs: 250 });
    const s1 = CubeState.solved(N);
    s1.apply("R");
    const s2 = s1.clone();
    s2.apply("U");
    // R confirmed at t=0,100
    tracker.process(observe(s1), 0);
    expect(tracker.process(observe(s1), 100).moves.map((m) => m.move)).toEqual(["R"]);
    // U appears immediately: hysteresis ok but cooldown blocks it until 350ms.
    const blocked = tracker.process(observe(s2), 200);
    expect(blocked.moves).toEqual([]);
    expect(blocked.candidate).toEqual(["U"]);
    const accepted = tracker.process(observe(s2), 400);
    expect(accepted.moves.map((m) => m.move)).toEqual(["U"]);
    expect(tracker.state.toString()).toBe(s2.toString());
  });

  it("ignores a couple of misread stickers instead of inventing a move", () => {
    const start = scramble("R2 U F");
    const tracker = new CubeTracker(N, VISIBLE, start);
    const noisy = observe(start);
    noisy.U![0] = { color: 2, confidence: 0.6 };
    noisy.F![8] = { color: 5, confidence: 0.6 };
    for (let i = 0; i < 10; i++) {
      const step = tracker.process(noisy, i * 100);
      expect(step.moves).toEqual([]);
      expect(step.phase).toBe("TRACKING");
    }
    expect(tracker.state.toString()).toBe(start.toString());
    expect(tracker.moves).toEqual([]);
  });

  it("resists a single stray frame of completely different stickers", () => {
    const start = scramble("R U");
    const tracker = new CubeTracker(N, VISIBLE, start, { lostAfter: 4 });
    const other = scramble("F' L2 D B2");
    const one = tracker.process(observe(other), 0);
    expect(one.moves).toEqual([]);
    expect(one.phase).toBe("TRACKING");
    expect(tracker.state.toString()).toBe(start.toString());
    // Back to normal: nothing happened.
    expect(tracker.process(observe(start), 100).matched).toBe(true);
    expect(tracker.state.toString()).toBe(start.toString());
  });
});

describe("CubeTracker · whole-cube rotations and recovery", () => {
  it("tracks a whole-cube x rotation as a move when the user turns the cube", () => {
    const tracker = new CubeTracker(N, VISIBLE, "R U'");
    tracker.reset("R U'");
    const before = tracker.state.clone();
    const rotated = before.clone();
    // x as a whole-cube rotation: every layer of the x axis.
    rotated.f = applyRotation(before, "x");
    const first = tracker.process(observe(rotated), 0);
    expect(first.moves).toEqual([]);
    const second = tracker.process(observe(rotated), 200);
    expect(second.moves.map((m) => m.move)).toEqual(["x"]);
    expect(tracker.state.toString()).toBe(rotated.toString());
    // Face turns continue to work after reorientation.
    const next = rotated.clone();
    next.apply("U");
    tracker.process(observe(next), 400);
    const done = tracker.process(observe(next), 600);
    expect(done.moves.map((m) => m.move)).toEqual(["U"]);
    expect(tracker.state.toString()).toBe(next.toString());
  });

  it("auto-aligns the initial state with the orientation shown to the camera", () => {
    const scrambled = scramble("R U2 F' L D");
    const tracker = new CubeTracker(N, VISIBLE, scrambled);
    const shown = scrambled.clone();
    shown.f = applyRotation(scrambled, "y");
    const oriented = tracker.autoOrient(observe(shown), 0);
    expect(oriented.ok).toBe(true);
    expect(oriented.rotation.length).toBeGreaterThan(0);
    expect(oriented.mismatch).toBe(0);
    const expected = scrambled.clone();
    expected.f = applyRotation(scrambled, "y");
    expect(tracker.state.toString()).toBe(expected.toString());
    // Already aligned: no rotation needed.
    const again = new CubeTracker(N, VISIBLE, scrambled).autoOrient(observe(scrambled), 0);
    expect(again.ok).toBe(true);
    expect(again.rotation).toEqual([]);
  });

  it("rejects auto-orientation when the shown cube is a different state", () => {
    const tracker = new CubeTracker(N, VISIBLE, scramble("R U"));
    const other = scramble("F2 L' D2 B");
    const res = tracker.autoOrient(observe(other), 0);
    expect(res.ok).toBe(false);
    expect(tracker.state.toString()).toBe(scramble("R U").toString());
  });

  it("enters PAUSED_RESYNC after unexplained frames and keeps the last valid state", () => {
    const start = scramble("R U R'");
    const tracker = new CubeTracker(N, VISIBLE, start, { lostAfter: 3, hysteresis: 1, cooldownMs: 0 });
    // A very different, non-adjacent state: not explainable by 1–3 turns.
    const weird = hardToExplain(start);
    const steps = run(tracker, weird, 5, 0, 200);
    expect(steps[0].phase).toBe("TRACKING");
    expect(steps[2].phase).toBe("PAUSED_RESYNC");
    expect(steps[4].phase).toBe("PAUSED_RESYNC");
    expect(steps.every((s) => s.moves.length === 0)).toBe(true);
    expect(tracker.state.toString()).toBe(start.toString());
    // While paused, frames never mutate anything.
    tracker.process(observe(start), 2000);
    expect(tracker.phase).toBe("PAUSED_RESYNC");
    // Resync with the real view succeeds and keeps the stored state.
    const res = tracker.resync(observe(start), 2200);
    expect(res.ok).toBe(true);
    expect(tracker.phase).toBe("TRACKING");
    expect(tracker.state.toString()).toBe(start.toString());
    // Subsequent turns are tracked again immediately (hysteresis 1, cooldown 0).
    const next = start.clone();
    next.apply("F");
    const moved = tracker.process(observe(next), 2400);
    expect(moved.moves.map((m) => m.move)).toEqual(["F"]);
    expect(tracker.state.toString()).toBe(next.toString());
    expect(tracker.process(observe(next), 2600).moves).toEqual([]);
  });

  it("keeps PAUSED_RESYNC when resync sees a cube that does not match the stored state", () => {
    const start = scramble("R U");
    const tracker = new CubeTracker(N, VISIBLE, start);
    tracker.pause("user");
    expect(tracker.phase).toBe("PAUSED_RESYNC");
    expect(tracker.reason).toBe("user");
    const wrong = scramble("D2 F' L B'");
    const res = tracker.resync(observe(wrong), 100);
    expect(res.ok).toBe(false);
    expect(tracker.phase).toBe("PAUSED_RESYNC");
    expect(tracker.state.toString()).toBe(start.toString());
    // Blind resume keeps the last valid state.
    tracker.resume();
    expect(tracker.phase).toBe("TRACKING");
    expect(tracker.state.toString()).toBe(start.toString());
  });

  it("pauses on request and corrects a single facelet with one call", () => {
    const start = scramble("F R U'");
    const tracker = new CubeTracker(N, VISIBLE, start);
    tracker.pause("user");
    expect(tracker.process(observe(start), 0).phase).toBe("PAUSED_RESYNC");
    tracker.correctCell("U", 0, 5, 100);
    expect(tracker.phase).toBe("TRACKING");
    expect(tracker.state.colorAt(FACE_INDEX.U, 0, 0)).toBe(5);
  });

  it("reports solved when the tracked turns solve the cube", () => {
    const tracker = new CubeTracker(N, VISIBLE, "R U'", { hysteresis: 1, cooldownMs: 0 });
    let state = tracker.state.clone();
    for (const mv of ["U", "R'"]) {
      state = state.clone();
      state.apply(mv);
      const step = tracker.process(observe(state), 100 * tracker.moves.length + 50);
      expect(step.moves.map((m) => m.move)).toEqual([mv]);
    }
    expect(state.isSolved()).toBe(true);
    const final = tracker.process(observe(state), 1000);
    expect(final.solved).toBe(true);
  });

  it("constructs trackers for 2×2 and wider cubes", () => {
    const t2 = new CubeTracker(2, VISIBLE, "R U");
    const s2 = applyAlgToSolved(2, tokenizeAlg("R U"));
    const r2 = s2.clone();
    r2.f = applyRotation(s2, "y");
    expect(t2.autoOrient(observe(r2), 0).ok).toBe(true);
    const t4 = new CubeTracker(4, VISIBLE, "R U");
    expect(t4.state.n).toBe(4);
    expect(FACES.length).toBe(6);
  });
});

/** Applies a whole-cube rotation using the same permutation helper as the tracker. */
function applyRotation(state: CubeState, move: string): Uint8Array {
  const perm = rotationPermutation(state.n, move)!;
  const out = state.f.slice();
  for (let dest = 0; dest < perm.length; dest++) out[dest] = state.f[perm[dest]];
  return out;
}

/** Finds a state that needs more than 3 turns from `start` (e.g. superflip-like scramble). */
function hardToExplain(start: CubeState): CubeState {
  // 12 moves deep: far outside the 3-turn search window.
  return scramble("U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2");
}

describe("PresenceGate · debounce and hysteresis", () => {
  const good = { known: 27, total: 27, confidence: 0.8, diversity: 3 };
  const medium = { known: 17, total: 27, confidence: 0.42, diversity: 2 };
  const bad = { known: 2, total: 27, confidence: 0.1, diversity: 1 };

  it("locks only after N consecutive good frames and reports changes", () => {
    const gate = new PresenceGate({ lockFrames: 3, loseFrames: 3 });
    expect(gate.state).toBe("NO_CUBE");
    expect(gate.update(good).state).toBe("NO_CUBE");
    expect(gate.update(good).state).toBe("NO_CUBE");
    const locked = gate.update(good);
    expect(locked.state).toBe("LOCKED");
    expect(locked.changed).toBe(true);
    expect(locked.shouldPaint).toBe(true);
    expect(locked.confidence).toBeGreaterThan(0.7);
    // Empty desk (no cube): never locked, no paint.
    const empty = new PresenceGate();
    const u = empty.update(bad);
    expect(u.state).toBe("NO_CUBE");
    expect(u.shouldPaint).toBe(false);
  });

  it("never paints in LOW_CONFIDENCE and ignores occasional bad frames while locked", () => {
    const gate = new PresenceGate({ lockFrames: 2, loseFrames: 3 });
    gate.update(medium);
    const low = gate.update(medium);
    expect(low.state).toBe("LOW_CONFIDENCE");
    expect(low.shouldPaint).toBe(false);

    const lock = new PresenceGate({ lockFrames: 2, loseFrames: 3 });
    lock.update(good);
    lock.update(good);
    expect(lock.state).toBe("LOCKED");
    // One or two bad frames (hand passing, dropped frame) must not unlock.
    expect(lock.update(bad).state).toBe("LOCKED");
    expect(lock.update(bad).state).toBe("LOCKED");
    expect(lock.update(good).state).toBe("LOCKED");
    // Three consecutive bad frames → leave LOCKED.
    lock.update(bad);
    lock.update(bad);
    const out = lock.update(bad);
    expect(out.state).toBe("NO_CUBE");
    expect(out.shouldPaint).toBe(false);
    expect(out.changed).toBe(true);
  });

  it("classifies glare/blur as low confidence and exposes labels", () => {
    const gate = new PresenceGate({ lockFrames: 2, lowFrames: 2 });
    gate.update(medium);
    expect(gate.update(medium).state).toBe("LOW_CONFIDENCE");
    expect(presenceLabel("LOCKED")).toEqual({ label: "Lock", tone: "on" });
    expect(presenceLabel("NO_CUBE").tone).toBe("off");
    expect(presenceLabel("LOW_CONFIDENCE").tone).toBe("warn");
    gate.reset();
    expect(gate.state).toBe("NO_CUBE");
  });
});
