import type { EventId } from "../../shared/types";

/**
 * Local fallback scrambles used only if cubing.js random-state generation fails
 * (for example when WASM workers are blocked). cubing.js is always preferred.
 */

const AXIS: Record<string, string> = { U: "y", D: "y", R: "x", L: "x", F: "z", B: "z" };

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randomTurns(faces: string[], count: number, allowDouble = true): string[] {
  const out: string[] = [];
  let lastFace = "";
  let axisRun = 0;
  let lastAxis = "";
  let guard = 0;
  while (out.length < count && guard++ < count * 30) {
    const face = pick(faces.filter((f) => f !== lastFace));
    const axis = AXIS[face[0]] || face[0];
    if (axis === lastAxis && axisRun >= 2) continue;
    axisRun = axis === lastAxis ? axisRun + 1 : 1;
    lastAxis = axis;
    lastFace = face;
    const suffix = pick(allowDouble ? ["", "'", "2"] : ["", "'"]);
    out.push(`${face}${suffix}`);
  }
  return out;
}

function bigCube(n: number): string {
  const faces = ["U", "D", "R", "L", "F", "B"];
  const wideFaces = ["U", "R", "F", "L", "D", "B"];
  const moves: string[] = [];
  const count = n === 4 ? 42 : n === 5 ? 60 : n === 6 ? 80 : 100;
  let lastFace = "";
  while (moves.length < count) {
    const useWide = Math.random() < (n === 4 ? 0.42 : 0.55);
    let base: string;
    if (useWide && n >= 4) {
      const f = pick(wideFaces);
      if (f === lastFace) continue;
      lastFace = f;
      const layers = n >= 6 && Math.random() < 0.4 ? 3 : 2;
      base = layers === 2 ? `${f}w` : `${layers}${f}w`;
    } else {
      const f = pick(faces);
      if (f === lastFace) continue;
      lastFace = f;
      base = f;
    }
    moves.push(`${base}${pick(["", "'", "2"])}`);
  }
  return moves.join(" ");
}

function square1(): string {
  const parts: string[] = [];
  for (let i = 0; i < 12; i++) {
    let a = 0;
    let b = 0;
    while (a === 0 && b === 0) {
      a = Math.floor(Math.random() * 11) - 5;
      b = Math.floor(Math.random() * 11) - 5;
    }
    parts.push(`(${a},${b}) /`);
  }
  return parts.join(" ");
}

function megaminx(): string {
  const lines: string[] = [];
  for (let line = 0; line < 7; line++) {
    const moves: string[] = [];
    for (let i = 0; i < 5; i++) {
      moves.push(`R${pick(["++", "--"])} D${pick(["++", "--"])}`);
    }
    moves.push(pick(["U", "U'"]));
    lines.push(moves.join(" "));
  }
  return lines.join("\n");
}

function clock(): string {
  const pins = ["UR", "DR", "DL", "UL", "U", "R", "D", "L", "ALL"];
  const turn = () => `${pick(pins)}${Math.floor(Math.random() * 6)}${pick(["+", "-"])}`;
  const half = () => Array.from({ length: 5 }, turn).join(" ");
  return `${half()} y2 ${half()}`;
}

function pyraminx(): string {
  const moves = randomTurns(["U", "L", "R", "B"], 11, false);
  const tips: string[] = [];
  for (const tip of ["u", "l", "r", "b"]) {
    if (Math.random() < 0.5) tips.push(Math.random() < 0.5 ? tip : `${tip}'`);
  }
  return [...moves, ...tips].join(" ");
}

export function fallbackScramble(event: EventId): string {
  switch (event) {
    case "222":
      return randomTurns(["U", "R", "F"], 11).join(" ");
    case "444":
      return bigCube(4);
    case "555":
      return bigCube(5);
    case "666":
      return bigCube(6);
    case "777":
      return bigCube(7);
    case "444bf":
      return bigCube(4);
    case "555bf":
      return bigCube(5);
    case "pyram":
      return pyraminx();
    case "skewb":
      return randomTurns(["R", "U", "L", "B"], 11, false).join(" ");
    case "sq1":
      return square1();
    case "minx":
      return megaminx();
    case "clock":
      return clock();
    default:
      return randomTurns(["U", "D", "R", "L", "F", "B"], 20).join(" ");
  }
}
