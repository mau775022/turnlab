export type EventId =
  | "222"
  | "333"
  | "444"
  | "555"
  | "666"
  | "777"
  | "333oh"
  | "333bf"
  | "333fm"
  | "333mbf"
  | "444bf"
  | "555bf"
  | "clock"
  | "minx"
  | "pyram"
  | "skewb"
  | "sq1";

export type Penalty = "OK" | "+2" | "DNF";

export interface MoveToken {
  /** Move in SiGN / WCA notation, e.g. R, U', Rw2, 3R, x. */
  move: string;
  /** Milliseconds since the solve timer started. */
  t: number;
  /** Optional per-move confidence for vision-detected moves (0..1). */
  confidence?: number;
}

export interface PhaseSplit {
  name: string;
  atMs: number;
  moves: number;
}

export interface Solve {
  id: string;
  sessionId: string;
  event: EventId;
  scramble: string;
  moves: MoveToken[];
  /** Raw timer time in ms, before penalties. */
  timeMs: number;
  inspectionMs?: number;
  source: "smartcube" | "serial" | "bridge" | "manual" | "video" | "vision";
  penalty: Penalty;
  createdAt: number;
  notes?: string;
  videoId?: string;
  videoStart?: number;
  videoEnd?: number;
  phases?: PhaseSplit[];
  meta?: SolveMeta;
}

export interface Session {
  id: string;
  name: string;
  event: EventId;
  createdAt: number;
  updatedAt: number;
}

export type Face = "U" | "R" | "F" | "D" | "L" | "B";

export interface CalibrationFace {
  face: Face;
  /** Four normalized corners, clockwise: top-left, top-right, bottom-right, bottom-left. */
  quad: [number, number][];
}

export interface Calibration {
  faces: CalibrationFace[];
  createdAt: number;
}

export interface VideoRecord {
  id: string;
  name: string;
  mime: string;
  size: number;
  event: EventId;
  duration: number;
  createdAt: number;
  url: string;
  notes?: string;
  calibration?: Calibration;
  scramble?: string;
  startMark?: number;
  endMark?: number;
  analysisMoves?: MoveToken[];
  solveId?: string;
}

export interface DB {
  sessions: Session[];
  solves: Solve[];
  videos: VideoRecord[];
}

export interface SolveMeta {
  htm: number;
  etm: number;
  rotations: number;
  slices: number;
  doubles: number;
  tps: number;
  pauseCount: number;
  pauseTotal: number;
  longestPause: number;
  pauses: { atMs: number; duration: number; afterMove: number; beforeMove: string; nextMove: string }[];
  faceCounts: Record<string, number>;
  phases: PhaseSplit[];
}
