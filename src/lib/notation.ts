/** Parsing and normalisation of cube move notation (SiGN, WCA, common variants). */

export interface ParsedMove {
  kind: "face" | "wide" | "slice" | "rotation";
  /** Turned face for face/wide moves. */
  face?: "U" | "R" | "F" | "D" | "L" | "B";
  /** Axis: 0=x, 1=y, 2=z. */
  axis: 0 | 1 | 2;
  /** Grid coordinates (0..n-1) of the layers that turn. */
  coords: number[];
  /** Rotation in degrees around the positive axis, using the right-hand rule. */
  angle: 90 | -90 | 180;
  /** Move count contribution (rotations = 0, doubles = 2 for QTM / 1 for HTM). */
  htm: number;
  qtm: number;
  notation: string;
  raw: string;
}

const FACE_AXIS: Record<string, { axis: 0 | 1 | 2; dir: 1 | -1 }> = {
  R: { axis: 0, dir: 1 },
  L: { axis: 0, dir: -1 },
  U: { axis: 1, dir: 1 },
  D: { axis: 1, dir: -1 },
  F: { axis: 2, dir: 1 },
  B: { axis: 2, dir: -1 },
};

const SLICE_INFO: Record<string, { axis: 0 | 1 | 2; baseAngle: 90 | -90; name: string }> = {
  M: { axis: 0, baseAngle: 90, name: "M" },
  E: { axis: 1, baseAngle: 90, name: "E" },
  S: { axis: 2, baseAngle: -90, name: "S" },
};

const ROTATION_AXIS: Record<string, { axis: 0 | 1 | 2; baseAngle: 90 | -90 }> = {
  x: { axis: 0, baseAngle: -90 },
  y: { axis: 1, baseAngle: -90 },
  z: { axis: 2, baseAngle: -90 },
};

const MOVE_RE = /^(\d+)?([URFDLBMESxyzurfdlb])(w)?(2'?|'|’)?$/;

/**
 * Parses one move token for a cube of size n.
 * Returns null for non-cubic notation (megaminx, square-1, clock, comments…).
 */
export function parseMove(raw: string, n: number): ParsedMove | null {
  const token = raw.trim().replace(/’/g, "'").replace(/`/g, "'");
  if (!token) return null;
  const m = MOVE_RE.exec(token);
  if (!m) return null;
  const prefixLayers = m[1] ? Number(m[1]) : 0;
  const letter = m[2];
  const hasW = Boolean(m[3]);
  const suffix = m[4] || "";
  const isDouble = suffix.startsWith("2");
  const isPrime = suffix.includes("'");

  // Whole-cube rotations.
  if (letter === "x" || letter === "y" || letter === "z") {
    const info = ROTATION_AXIS[letter];
    const angle = isDouble ? 180 : isPrime ? ((-info.baseAngle) as 90 | -90) : info.baseAngle;
    return {
      kind: "rotation",
      axis: info.axis,
      coords: Array.from({ length: n }, (_, i) => i),
      angle,
      htm: 0,
      qtm: 0,
      notation: `${letter}${suffix}`,
      raw,
    };
  }

  // Slices M / E / S.
  const upper = letter.toUpperCase();
  if (upper === "M" || upper === "E" || upper === "S") {
    const info = SLICE_INFO[upper];
    const coords: number[] = [];
    for (let i = 1; i < n - 1; i++) coords.push(i);
    const base = n === 3 ? [1] : coords.length ? coords : [Math.floor(n / 2)];
    const angle = isDouble ? 180 : isPrime ? ((-info.baseAngle) as 90 | -90) : info.baseAngle;
    return {
      kind: "slice",
      axis: info.axis,
      coords: base,
      angle,
      htm: 1,
      qtm: isDouble ? 2 : 1,
      notation: `${info.name}${suffix}`,
      raw,
    };
  }

  const faceLetter = upper as "U" | "R" | "F" | "D" | "L" | "B";
  const info = FACE_AXIS[faceLetter];
  if (!info) return null;

  // Lowercase r/u/f/... is wide-2 notation for cubes bigger than 3x3.
  const isLower = letter !== upper;
  const wideLayers = Math.max(prefixLayers, hasW || isLower ? 2 : 1);
  const layers = Math.min(n, wideLayers);
  const coords: number[] = [];
  for (let layer = 0; layer < layers; layer++) {
    coords.push(info.dir === 1 ? n - 1 - layer : layer);
  }
  const baseAngle: 90 | -90 = info.dir === 1 ? -90 : 90;
  const angle = isDouble ? 180 : isPrime ? ((-baseAngle) as 90 | -90) : baseAngle;
  const kind: ParsedMove["kind"] = layers > 1 ? "wide" : "face";
  const suffixNorm = isDouble ? "2" : isPrime ? "'" : "";
  const notation =
    layers > 1
      ? layers === 2
        ? `${faceLetter}w${suffixNorm}`
        : `${layers}${faceLetter}w${suffixNorm}`
      : `${faceLetter}${suffixNorm}`;
  return {
    kind,
    face: faceLetter,
    axis: info.axis,
    coords,
    angle,
    htm: 1,
    qtm: isDouble ? 2 : 1,
    notation,
    raw,
  };
}

/** True if the token is a valid cube move (face, wide, slice or rotation). */
export function isValidCubeMove(token: string): boolean {
  return parseMove(token, 4) !== null;
}

export function isRotationToken(token: string): boolean {
  const t = token.trim().replace(/’/g, "'");
  return /^[xyz](2'?|'|2)?$/.test(t);
}

/**
 * Tokenises an algorithm / scramble string.
 * Keeps non-cubic tokens (megaminx R++, square-1 tuples, clock presses) intact.
 */
export function tokenizeAlg(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  for (const line of text.replace(/\r/g, "\n").split(/\n+/)) {
    for (const part of line.split(/\s+/)) {
      const clean = part.replace(/[()]/g, "").replace(/[’`]/g, "'");
      if (clean) tokens.push(clean);
    }
  }
  return tokens;
}

/** Tokeniser that understands Square-1 tuples and `/`. */
export function tokenizeScramble(text: string, eventId?: string): string[] {
  if (!text) return [];
  if (eventId === "sq1") {
    const out: string[] = [];
    const re = /\(\s*-?\d+\s*,\s*-?\d+\s*\)|\//g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) out.push(m[0].replace(/\s+/g, ""));
    return out;
  }
  return tokenizeAlg(text);
}

export function moveCount(moves: { move: string }[], mode: "htm" | "qtm" = "htm"): number {
  let count = 0;
  for (const m of moves) {
    const token = m.move.trim().replace(/’/g, "'");
    if (isRotationToken(token)) continue;
    if (mode === "htm") count += 1;
    else if (/2/.test(token) && !/^\(/.test(token)) count += 2;
    else if (/^[xyz]/i.test(token) && token.length <= 2 && /^[xyz]/i.test(token)) count += 0;
    else count += 1;
  }
  return count;
}

/** Splits a scramble into display lines: megaminx keeps official 10-move lines. */
export function scrambleLines(scramble: string, eventId: string): string[] {
  if (eventId === "minx") {
    return scramble
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }
  const tokens = tokenizeScramble(scramble, eventId);
  const perLine = eventId === "sq1" ? 6 : eventId === "minx" ? 10 : 12;
  const lines: string[] = [];
  for (let i = 0; i < tokens.length; i += perLine) {
    lines.push(tokens.slice(i, i + perLine).join(" "));
  }
  return lines.length ? lines : [scramble];
}

/** Expands a compact algorithm such as "R U R' U'" or with repetitions "(R U')3". */
export function expandAlg(text: string): string[] {
  const out: string[] = [];
  const re = /\(([^()]*)\)\s*(\d+)?|([^\s()]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1] !== undefined) {
      const inner = expandAlg(m[1]);
      const times = m[2] ? Number(m[2]) : 1;
      for (let i = 0; i < times; i++) out.push(...inner);
    } else if (m[3]) {
      out.push(m[3]);
    }
  }
  return out;
}

/** Pretty-prints a move for chips (splits base and suffix). */
export function splitMoveLabel(move: string): { base: string; suffix: string } {
  const m = /^(.+?)(2'?|'|’)?$/.exec(move.trim());
  if (!m) return { base: move, suffix: "" };
  return { base: m[1], suffix: (m[2] || "").replace("’", "'") };
}
