import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  Camera,
  CameraOff,
  Check,
  CircleAlert,
  FlipHorizontal2,
  Move,
  Pause,
  Play,
  RotateCcw,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  X,
} from "lucide-react";
import { FACE_HEX, FACE_RGB, applyAlgToSolved, type CubeState, type FaceLetter } from "../lib/cubeState";
import { analyzeMoves } from "../lib/analysis";
import { formatMs } from "../lib/format";
import { tokenizeAlg } from "../lib/notation";
import {
  DOUBTFUL_CONFIDENCE,
  autoCalibrateProfile,
  loadColorProfile,
  paletteSwatch,
  profileKindLabel,
  readoutCells,
  saveColorProfile,
  standardProfile,
  tuneProfileColor,
  type CellRead,
  type ColorProfile,
  type FrameReadout,
} from "../lib/color";
import { LiveCubeSession, scanSquareQuad, type LiveFrameResult, type LiveSurfaceState } from "../lib/liveVision";
import { presenceLabel, type PresenceState } from "../lib/presence";
import type { CubeScanPayload } from "../lib/cubeScan";
import {
  DEFAULT_LIVE_GUIDE,
  LIVE_GUIDE_SCALE_MAX,
  LIVE_GUIDE_SCALE_MIN,
  VisionTracker,
  bilinear,
  blendGuide,
  calibratePalette,
  calibrationMatches,
  calibrationQuality,
  clampLiveGuide,
  classifyFaceSamples,
  followGuide,
  guideForBox,
  guideOutline,
  guideToCalibration,
  locateCubeBox,
  quadPoint,
  sampleCalibrationRGB,
  smoothCubeBox,
  type CubeBox,
  type LiveGuide,
  type Quad,
  type RGB,
} from "../lib/vision";
import { AutoAligner } from "../lib/alignClient";
import type { CameraDeviceOption, CameraPeerState, CameraPeerStatus } from "../lib/bridge";
import type { RoomApi } from "../hooks/useRoom";
import { CubeSimulation } from "./CubeSimulation";
import type { CalibrationFace, Face, MoveToken } from "../../shared/types";

const TRACK_N = 3;
/**
 * Tracking samples ~12–15 fps from a downscaled copy. The heavy lifting (candidate search,
 * auto-alignment) is O(1) per cell or runs in a worker, so this stays cheap on phones.
 */
const SAMPLE_INTERVAL_MS = 72;
const SAMPLE_WIDTH = 320;
/** Computer preview: small JPEG at ~4 fps; encoding is async and never overlaps. */
const PREVIEW_INTERVAL_MS = 240;
const PREVIEW_WIDTH = 320;
const PREVIEW_QUALITY = 0.45;
/** Auto-alignment runs on a tiny copy of the frame (transferred to a worker). */
const AUTO_ALIGN_WIDTH = 224;
/** Capture at 480p instead of 720p: lighter decode, smaller draws, plenty for stickers. */
const CAPTURE_WIDTH = 640;
const CAPTURE_HEIGHT = 480;
const GUIDE_KEY = "turnlab.cameraGuide.v1";
const MIRROR_KEY = "turnlab.cameraMirror.v1";
const CAMERA_KEY = "turnlab.cameraDevice.v1";
const GUIDE_RESTART_DELAY_MS = 350;
/**
 * Auto-fit while calibrating: tries start quickly (so a cube already in frame locks at
 * once) and then slow down so a phone that is still being positioned keeps retrying
 * without burning its CPU (or battery) on the search.
 */
const AUTO_ALIGN_FAST_MS = 900;
const AUTO_ALIGN_SLOW_MS = 2400;
const AUTO_ALIGN_FAST_TRIES = 2;
/** Minimum colour-consistency score accepted from an automatic guide fit. */
const AUTO_ALIGN_MIN_SCORE = 0.85;
const MOVE_FLASH_MS = 1300;

interface ScanState {
  cells: Partial<Record<Face, number[]>>;
  matched: number;
  known: number;
  total: number;
}

/** Live solve summary shown on the phone and sent to the computer with each status. */
interface CameraStats {
  htm: number;
  pauses: number;
  longestPause: number;
  rotations: number;
  tps: number;
  doubles: number;
}

const EMPTY_CAMERA_STATS: CameraStats = { htm: 0, pauses: 0, longestPause: 0, rotations: 0, tps: 0, doubles: 0 };

/** Live pipeline telemetry shown on the phone and mirrored to `/solve`. */
interface LiveInfo {
  state: LiveSurfaceState;
  presence: PresenceState;
  confidence: number;
  readConfidence: number;
  doubtful: number;
  message: string;
  scanTarget: FaceLetter | null;
  scanDone: FaceLetter[];
  scanComplete: boolean;
  scanValid: boolean;
}

const EMPTY_LIVE_INFO: LiveInfo = {
  state: "no_cube",
  presence: "NO_CUBE",
  confidence: 0,
  readConfidence: 0,
  doubtful: 0,
  message: "",
  scanTarget: null,
  scanDone: [],
  scanComplete: false,
  scanValid: false,
};

/** Imperative controls exposed by the running tracking loop to the room commands. */
interface LoopApi {
  restart: () => void;
  pause: () => void;
  resume: () => void;
  resync: () => void;
  correct: (face: FaceLetter, index: number, color: number) => void;
  scan: (action: "start" | "cancel" | "apply") => void;
  scanTarget: (face: FaceLetter | null) => void;
  autoProfile: () => void;
  resetProfile: () => void;
  republish: () => void;
}

function loadMirror(): boolean {
  try {
    return localStorage.getItem(MIRROR_KEY) === "1";
  } catch {
    return false;
  }
}

function loadSavedCamera(): string {
  try {
    return localStorage.getItem(CAMERA_KEY) || "";
  } catch {
    return "";
  }
}

function surfaceToPeerState(state: LiveSurfaceState): CameraPeerState {
  switch (state) {
    case "tracking":
      return "tracking";
    case "paused_resync":
      return "paused_resync";
    case "no_cube":
      return "no_cube";
    case "low_confidence":
      return "low_confidence";
    default:
      return "calibrating";
  }
}

function defaultSurfaceMessage(state: LiveSurfaceState): string {
  switch (state) {
    case "no_cube":
      return "Sin cubo: coloca el cubo con las caras U, F y R dentro del cuadrado.";
    case "low_confidence":
      return "Baja confianza: mantén el cubo quieto, enfocado y sin reflejos.";
    case "paused_resync":
      return "Seguimiento en pausa: se conserva el último estado válido. Reorienta el cubo y pulsa Resync.";
    case "scanning":
      return "Escaneando caras: muestra una cara completa dentro del cuadrado.";
    default:
      return "Seguimiento activo.";
  }
}

/** True when this phone has a user-adjusted guide saved from a previous session. */
function hasSavedGuide(): boolean {
  try {
    return Boolean(localStorage.getItem(GUIDE_KEY));
  } catch {
    return false;
  }
}

function loadGuide(): LiveGuide {
  try {
    const raw = localStorage.getItem(GUIDE_KEY);
    if (!raw) return DEFAULT_LIVE_GUIDE;
    return clampLiveGuide(JSON.parse(raw) as Partial<LiveGuide>);
  } catch {
    return DEFAULT_LIVE_GUIDE;
  }
}

function saveGuide(guide: LiveGuide) {
  try {
    localStorage.setItem(GUIDE_KEY, JSON.stringify(guide));
  } catch {
    /* storage may be blocked */
  }
}

function facesForGuide(guide: LiveGuide, aspect: number) {
  return guideToCalibration(guide, aspect);
}

function cameraErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Permiso de cámara denegado. Permite la cámara en los ajustes del navegador y vuelve a intentarlo.";
      case "NotFoundError":
      case "OverconstrainedError":
        return "No se encontró ninguna cámara en este dispositivo.";
      case "NotReadableError":
        return "La cámara está siendo usada por otra aplicación. Ciérrala y reinténtalo.";
      default:
        break;
    }
  }
  return err instanceof Error ? err.message : "No se pudo acceder a la cámara.";
}

/** Draws the current video frame into `canvas` at most `width` px wide and returns its pixels. */
function captureSmall(video: HTMLVideoElement, canvas: HTMLCanvasElement, width: number): ImageData | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, width / video.videoWidth);
  const cw = Math.max(32, Math.round(video.videoWidth * scale));
  const ch = Math.max(32, Math.round(video.videoHeight * scale));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, cw, ch);
  return ctx.getImageData(0, 0, cw, ch);
}

/** Bakes the scanner sticker colours into the preview JPEG sent to the computer. */
function drawScannerPreview(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  faces: CalibrationFace[],
  cells: Partial<Record<Face, number[]>> | null,
  n: number,
) {
  if (!cells) return;
  for (const face of faces) {
    const faceCells = cells[face.face];
    if (!faceCells) continue;
    const quad = face.quad as Quad;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const color = faceCells[r * n + c];
        if (color === undefined || color < 0 || color > 5) continue;
        const corners: [number, number][] = [
          quadPoint(quad, c / n, r / n),
          quadPoint(quad, (c + 1) / n, r / n),
          quadPoint(quad, (c + 1) / n, (r + 1) / n),
          quadPoint(quad, c / n, (r + 1) / n),
        ];
        const rgb = FACE_RGB[color];
        ctx.beginPath();
        ctx.moveTo(corners[0][0] * w, corners[0][1] * h);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i][0] * w, corners[i][1] * h);
        ctx.closePath();
        ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.58)`;
        ctx.fill();
      }
    }
  }
}

/**
 * SVG scanner overlay:
 * - the detection square (outer outline of the three visible faces) that follows the cube;
 * - three face quads (U, F, R) with their sticker grid;
 * - every detected sticker painted with its classified colour (Cubiq-style scanner).
 */
function CameraGuide({
  aspect,
  guide,
  faded,
  cells,
  scanning,
}: {
  aspect: number;
  guide: LiveGuide;
  faded: boolean;
  cells: Partial<Record<Face, number[]>> | null;
  scanning: boolean;
}) {
  const faces = useMemo(() => facesForGuide(guide, aspect), [guide, aspect]);
  const outline = useMemo(() => guideOutline(guide, aspect), [guide, aspect]);
  const h = 100 / aspect;
  const outlinePoints = useMemo(
    () => outline.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * h).toFixed(2)}`).join(" "),
    [outline, h],
  );
  const grid = useMemo(() => {
    const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (const face of faces) {
      const quad = face.quad as Quad;
      for (let i = 1; i < TRACK_N; i++) {
        const u = i / TRACK_N;
        const a = bilinear(quad, u, 0);
        const b = bilinear(quad, u, 1);
        lines.push({ x1: a[0] * 100, y1: a[1] * h, x2: b[0] * 100, y2: b[1] * h });
        const c = bilinear(quad, 0, u);
        const d = bilinear(quad, 1, u);
        lines.push({ x1: c[0] * 100, y1: c[1] * h, x2: d[0] * 100, y2: d[1] * h });
      }
    }
    return lines;
  }, [faces, h]);

  const stickers = useMemo(() => {
    if (!cells) return [];
    const out: { key: string; points: string; color: number }[] = [];
    for (const face of faces) {
      const faceCells = cells[face.face];
      if (!faceCells) continue;
      const quad = face.quad as Quad;
      for (let r = 0; r < TRACK_N; r++) {
        for (let c = 0; c < TRACK_N; c++) {
          const color = faceCells[r * TRACK_N + c] ?? -1;
          const corners: [number, number][] = [
            quadPoint(quad, c / TRACK_N, r / TRACK_N),
            quadPoint(quad, (c + 1) / TRACK_N, r / TRACK_N),
            quadPoint(quad, (c + 1) / TRACK_N, (r + 1) / TRACK_N),
            quadPoint(quad, c / TRACK_N, (r + 1) / TRACK_N),
          ];
          out.push({
            key: `${face.face}-${r}-${c}`,
            color,
            points: corners.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * h).toFixed(2)}`).join(" "),
          });
        }
      }
    }
    return out;
  }, [faces, cells, h]);

  return (
    <svg
      className={`camera-calib ${faded ? "faded" : ""} ${scanning ? "scanning" : ""}`}
      viewBox={`0 0 100 ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {/* Detection square: single clean outline around the cube's visible faces. */}
      <polygon className="camera-outline" points={outlinePoints} />
      {faces.map((face) => {
        const quad = face.quad as Quad;
        const points = quad.map(([x, y]) => `${x * 100},${y * h}`).join(" ");
        return <polygon key={face.face} className="camera-face" points={points} />;
      })}
      <g className="camera-stickers">
        {stickers.map((s) => (
          <polygon
            key={s.key}
            className={`camera-sticker ${s.color >= 0 && s.color <= 5 ? `c${s.color}` : "unknown"}`}
            points={s.points}
            fill={s.color >= 0 && s.color <= 5 ? FACE_HEX[s.color] : undefined}
          />
        ))}
      </g>
      {grid.map((l, i) => (
        <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
      ))}
      {faces.map((face) => {
        const quad = face.quad as Quad;
        const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
        const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
        return (
          <text key={face.face} x={cx * 100} y={cy * h + 1.2} textAnchor="middle">
            {face.face}
          </text>
        );
      })}
    </svg>
  );
}

/**
 * Square scanner overlay used by the optional 6-face scan: one face grid centred in the
 * frame, painted with the locked readout (never with low-confidence noise).
 */
function ScanSquare({
  aspect,
  quad,
  cells,
  tone,
}: {
  aspect: number;
  quad: Quad;
  cells: number[] | null;
  tone: "scanning" | "ready" | "invalid";
}) {
  const h = 100 / aspect;
  const outline = quad.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * h).toFixed(2)}`).join(" ");
  const stickers = useMemo(() => {
    if (!cells) return [];
    const out: { key: string; points: string; color: number }[] = [];
    for (let r = 0; r < TRACK_N; r++) {
      for (let c = 0; c < TRACK_N; c++) {
        const color = cells[r * TRACK_N + c] ?? -1;
        const corners: [number, number][] = [
          quadPoint(quad, c / TRACK_N, r / TRACK_N),
          quadPoint(quad, (c + 1) / TRACK_N, r / TRACK_N),
          quadPoint(quad, (c + 1) / TRACK_N, (r + 1) / TRACK_N),
          quadPoint(quad, c / TRACK_N, (r + 1) / TRACK_N),
        ];
        out.push({
          key: `${r}-${c}`,
          color,
          points: corners.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * h).toFixed(2)}`).join(" "),
        });
      }
    }
    return out;
  }, [cells, quad, h]);
  const lines = useMemo(() => {
    const out: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (let i = 1; i < TRACK_N; i++) {
      const u = i / TRACK_N;
      const a = bilinear(quad, u, 0);
      const b = bilinear(quad, u, 1);
      const c = bilinear(quad, 0, u);
      const d = bilinear(quad, 1, u);
      out.push({ x1: a[0] * 100, y1: a[1] * h, x2: b[0] * 100, y2: b[1] * h });
      out.push({ x1: c[0] * 100, y1: c[1] * h, x2: d[0] * 100, y2: d[1] * h });
    }
    return out;
  }, [quad, h]);
  return (
    <svg className={`camera-scan-square ${tone}`} viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon className="camera-outline" points={outline} />
      <g className="camera-stickers">
        {stickers.map((s) => (
          <polygon
            key={s.key}
            className={`camera-sticker ${s.color >= 0 && s.color <= 5 ? `c${s.color}` : "unknown"}`}
            points={s.points}
            fill={s.color >= 0 && s.color <= 5 ? FACE_HEX[s.color] : undefined}
          />
        ))}
      </g>
      {lines.map((l, i) => (
        <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
      ))}
    </svg>
  );
}

/** Phone camera input. The computer supplies the active scramble through the room. */
export function MobileCamera({ room }: { room: RoomApi }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement>(null);
  const alignCanvasRef = useRef<HTMLCanvasElement>(null);
  const boxCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const trackerRef = useRef<VisionTracker | null>(null);
  const paletteRef = useRef<RGB[] | null>(null);
  const expectedRef = useRef<CubeState | null>(null);
  const lastSampleRef = useRef(0);
  const calibFramesRef = useRef(0);
  const autoTriesRef = useRef(0);
  const lastAutoFrameRef = useRef(0);
  const activeRef = useRef(false);
  const mountedRef = useRef(true);
  const phaseRef = useRef<CameraPeerState>("idle");
  const calibratedRef = useRef(false);
  const movesCountRef = useRef(0);
  const lastMoveRef = useRef<string | undefined>(undefined);
  const solvedRef = useRef(false);
  const syncRef = useRef(room.cameraStart);
  syncRef.current = room.cameraStart;
  /** Invalidates async alignment results from a previous run. */
  const runTokenRef = useRef(0);
  const alignerRef = useRef<AutoAligner | null>(null);
  const scanRef = useRef<ScanState | null>(null);
  const scanKeyRef = useRef("");
  const flashIdRef = useRef(0);
  const flashTimerRef = useRef(0);

  /* New colour/tracking pipeline (see src/lib/liveVision.ts). */
  const liveRef = useRef<LiveCubeSession | null>(null);
  const loopApiRef = useRef<LoopApi | null>(null);
  const profileRef = useRef<ColorProfile>(loadColorProfile());
  const mirrorRef = useRef<boolean>(loadMirror());
  const camerasRef = useRef<CameraDeviceOption[]>([]);
  const cameraIndexRef = useRef(0);
  const selectedCamRef = useRef<string>(loadSavedCamera());
  const lastReadoutRef = useRef<FrameReadout | null>(null);
  const lastCellsRef = useRef<Partial<Record<FaceLetter, CellRead[]>> | null>(null);
  const lastCubeRef = useRef<CubeScanPayload | undefined>(undefined);
  const lastLockRef = useRef<{ lock: PresenceState; confidence: number }>({ lock: "NO_CUBE", confidence: 0 });
  const lastDoubtfulRef = useRef(0);

  const [profile, setProfile] = useState<ColorProfile>(profileRef.current);
  const [mirror, setMirrorState] = useState<boolean>(mirrorRef.current);
  const [cameras, setCameras] = useState<CameraDeviceOption[]>([]);
  const [cameraIndex, setCameraIndex] = useState(0);
  const [liveInfo, setLiveInfo] = useState<LiveInfo>(EMPTY_LIVE_INFO);

  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [phase, setPhase] = useState<CameraPeerState>("idle");
  const [status, setStatus] = useState("Conectando con la sala…");
  const [error, setError] = useState("");
  const [moves, setMoves] = useState<MoveToken[]>([]);
  const [aspect, setAspect] = useState(16 / 9);
  const aspectRef = useRef(aspect);
  aspectRef.current = aspect;
  const [guide, setGuide] = useState<LiveGuide>(loadGuide);
  const [guideEpoch, setGuideEpoch] = useState(0);
  const guideRef = useRef(guide);
  guideRef.current = guide;
  const guideRestartRef = useRef(false);
  const guideTimerRef = useRef(0);
  const lastPreviewRef = useRef("");
  const alignedKeyRef = useRef<string | null>(null);
  const statusTextRef = useRef("Cámara lista. Pulsa «Activar cámara» para empezar.");
  const dragRef = useRef<{ id: number; x: number; y: number; base: LiveGuide } | null>(null);

  /** Cubiq-style live scanner readout shown over the video and baked into the preview. */
  const [scan, setScan] = useState<ScanState | null>(null);
  const [flash, setFlash] = useState<{ move: string; id: number } | null>(null);
  /** Live summary (turns, pauses, rotations, TPS) shown on the phone and sent to the computer. */
  const [camStats, setCamStats] = useState<CameraStats>(EMPTY_CAMERA_STATS);
  const camStatsRef = useRef<CameraStats>(EMPTY_CAMERA_STATS);
  /**
   * Smoothed box of the cube located in the frame (normalized 0..1). It is not drawn as a
   * rectangle: it is the internal tracker that keeps the detection square glued to the cube.
   */
  const cubeBoxRef = useRef<CubeBox | null>(null);
  /** Timestamp of the last manual drag/resize so automatic following does not fight it. */
  const guideManualRef = useRef(-Infinity);

  const pushBox = useCallback((next: CubeBox | null) => {
    cubeBoxRef.current = next;
  }, []);

  const clearBox = useCallback(() => {
    cubeBoxRef.current = null;
  }, []);

  const resetCamStats = useCallback(() => {
    camStatsRef.current = EMPTY_CAMERA_STATS;
    setCamStats(EMPTY_CAMERA_STATS);
  }, []);

  const pushScan = useCallback(
    (cells: Partial<Record<Face, number[]>>, matched: number, known: number, total: number) => {
      let key = `${matched}/${known}/${total}|`;
      for (const face of Object.keys(cells) as Face[]) {
        key += `${face}:${(cells[face] || []).map((c) => (c < 0 ? "x" : c)).join("")}|`;
      }
      if (key === scanKeyRef.current) return;
      scanKeyRef.current = key;
      const next: ScanState = { cells, matched, known, total };
      scanRef.current = next;
      setScan(next);
    },
    [],
  );

  const clearScan = useCallback(() => {
    scanKeyRef.current = "";
    scanRef.current = null;
    setScan(null);
  }, []);

  const flashMove = useCallback((move: string) => {
    flashIdRef.current += 1;
    setFlash({ move, id: flashIdRef.current });
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), MOVE_FLASH_MS);
  }, []);

  /* One auto-alignment worker per mounted camera (terminated on unmount). */
  useEffect(() => {
    const aligner = new AutoAligner();
    alignerRef.current = aligner;
    return () => {
      alignerRef.current = null;
      aligner.dispose();
    };
  }, []);

  useEffect(() => {
    return () => window.clearTimeout(flashTimerRef.current);
  }, []);

  const applyStatus = useCallback(
    (
      state: CameraPeerState,
      text: string,
      extra?: {
        calibrated?: boolean;
        moves?: number;
        lastMove?: string | null;
        solved?: boolean;
        message?: string;
        confidence?: number;
        lock?: PresenceState;
        doubtful?: number;
        cube?: CubeScanPayload;
      },
    ) => {
      if (extra?.calibrated !== undefined) calibratedRef.current = extra.calibrated;
      if (extra?.moves !== undefined) movesCountRef.current = extra.moves;
      if (extra && "lastMove" in extra) lastMoveRef.current = extra.lastMove || undefined;
      if (extra?.solved !== undefined) solvedRef.current = extra.solved;
      if (extra?.confidence !== undefined) {
        lastLockRef.current = { lock: extra.lock ?? lastLockRef.current.lock, confidence: extra.confidence };
      } else if (extra?.lock !== undefined) {
        lastLockRef.current = { ...lastLockRef.current, lock: extra.lock };
      }
      if (extra?.doubtful !== undefined) lastDoubtfulRef.current = extra.doubtful;
      if (extra?.cube !== undefined) lastCubeRef.current = extra.cube;
      phaseRef.current = state;
      statusTextRef.current = text;
      setPhase(state);
      setStatus(text);
      const stats = camStatsRef.current;
      const payload: CameraPeerStatus = {
        state,
        active: activeRef.current,
        calibrated: calibratedRef.current,
        moves: movesCountRef.current,
        htm: stats.htm,
        pauses: stats.pauses,
        rotations: stats.rotations,
        tps: stats.tps,
        lastMove: lastMoveRef.current,
        solved: solvedRef.current,
        message: extra?.message ?? text,
        event: syncRef.current?.event,
        name: room.deviceName,
        confidence: lastLockRef.current.confidence,
        lock: lastLockRef.current.lock,
        doubtful: lastDoubtfulRef.current,
        profile: profileRef.current.kind,
        mirror: mirrorRef.current,
        cameras: camerasRef.current.length ? camerasRef.current : undefined,
        cameraIndex: cameraIndexRef.current,
        cube: lastCubeRef.current,
      };
      room.publishCameraStatus(payload);
    },
    [room.publishCameraStatus, room.deviceName],
  );

  /*
   * Guide framing: the user drags / resizes the overlay so it sits on the cube. When the
   * camera is active on a solve that is still calibrating, the tracker restarts shortly
   * after the last adjustment so the new quads are sampled; mid-tracking it is locked.
   */
  const commitGuide = useCallback((next: LiveGuide) => {
    const clamped = clampLiveGuide(next, aspectRef.current);
    guideRef.current = clamped;
    guideManualRef.current = performance.now();
    setGuide(clamped);
    saveGuide(clamped);
    window.clearTimeout(guideTimerRef.current);
    guideTimerRef.current = window.setTimeout(() => {
      if (!activeRef.current || !syncRef.current) return;
      const current = phaseRef.current;
      if (current !== "calibrating" && current !== "idle") return;
      guideRestartRef.current = true;
      // Let the idle pre-alignment try again with the guide the user just chose.
      alignedKeyRef.current = null;
      setGuideEpoch((e) => e + 1);
    }, GUIDE_RESTART_DELAY_MS);
  }, []);

  const stop = useCallback(
    (nextText = "Cámara detenida. Pulsa «Activar cámara» para reanudar.") => {
      cancelAnimationFrame(rafRef.current);
      window.clearTimeout(guideTimerRef.current);
      window.clearTimeout(flashTimerRef.current);
      guideRestartRef.current = false;
      dragRef.current = null;
      runTokenRef.current++;
      alignerRef.current?.dispose();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      liveRef.current = null;
      loopApiRef.current = null;
      lastReadoutRef.current = null;
      lastCellsRef.current = null;
      lastCubeRef.current = undefined;
      lastLockRef.current = { lock: "NO_CUBE", confidence: 0 };
      lastDoubtfulRef.current = 0;
      activeRef.current = false;
      calibratedRef.current = false;
      solvedRef.current = false;
      alignedKeyRef.current = null;
      lastPreviewRef.current = "";
      scanKeyRef.current = "";
      scanRef.current = null;
      setScan(null);
      setLiveInfo(EMPTY_LIVE_INFO);
      setFlash(null);
      clearBox();
      resetCamStats();
      if (videoRef.current) videoRef.current.srcObject = null;
      if (mountedRef.current) setActive(false);
      if (room.role === "camera" && room.status === "open") applyStatus("idle", nextText, { calibrated: false, moves: movesCountRef.current });
    },
    [applyStatus, room.role, room.status, clearBox, resetCamStats],
  );

  /*
   * Announce camera presence whenever the room opens. A transient transport drop and
   * reconnect must NOT stop an active camera: the stream keeps running and only its
   * status is re-published so the computer knows the phone is still sensing.
   */
  useEffect(() => {
    if (room.role !== "camera" || room.status !== "open") return;
    if (activeRef.current) {
      applyStatus(phaseRef.current, statusTextRef.current, {});
    } else {
      applyStatus("idle", "Cámara lista. Pulsa «Activar cámara» para empezar.", { calibrated: false });
    }
  }, [room.role, room.status, applyStatus]);

  /* Stop the camera only when the component unmounts or the room role changes. */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.clearTimeout(guideTimerRef.current);
      window.clearTimeout(flashTimerRef.current);
      guideRestartRef.current = false;
      dragRef.current = null;
      runTokenRef.current++;
      alignerRef.current?.dispose();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      activeRef.current = false;
      calibratedRef.current = false;
      if (mountedRef.current && room.role === "camera") {
        room.publishCameraStatus({
          state: "off",
          active: false,
          calibrated: false,
          moves: movesCountRef.current,
          lastMove: lastMoveRef.current,
          name: room.deviceName,
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.role]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const start = async () => {
    setError("");
    if (startingRef.current) return;
    if (room.role !== "camera") {
      setError("Primero conecta este teléfono a la sala usando el modo Cámara.");
      return;
    }
    if (room.status !== "open") {
      setError("La sala todavía se está conectando. Espera unos segundos y vuelve a pulsar «Activar cámara».");
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = "La cámara requiere HTTPS (o localhost) y un navegador compatible.";
      setError(msg);
      applyStatus("unsupported", msg, { message: msg });
      return;
    }
    startingRef.current = true;
    setStarting(true);
    try {
      stop();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          // 480p keeps the video pipeline light on phones; stickers are still ~40 px wide
          // at the sampled 320 px copy, more than enough for reliable colour reads.
          width: { ideal: CAPTURE_WIDTH },
          height: { ideal: CAPTURE_HEIGHT },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      if (video.videoWidth && video.videoHeight) {
        const a = video.videoWidth / video.videoHeight;
        aspectRef.current = a;
        setAspect(a);
        // Re-fit the saved guide to the real video aspect (portrait / landscape). A pristine
        // default is only clamped in memory so the square can still snap onto the cube.
        const fitted = clampLiveGuide(guideRef.current, a);
        if (JSON.stringify(fitted) !== JSON.stringify(guideRef.current)) {
          const keepSaved = hasSavedGuide() || guideManualRef.current > 0;
          guideRef.current = fitted;
          setGuide(fitted);
          if (keepSaved) saveGuide(fitted);
        }
      }
      const track = stream.getVideoTracks()[0];
      track?.addEventListener("ended", () => {
        if (activeRef.current) {
          stop("La cámara se detuvo inesperadamente.");
          setError("La cámara del móvil se detuvo. Pulsa «Activar cámara» para reanudar.");
        }
      });
      activeRef.current = true;
      calibratedRef.current = false;
      solvedRef.current = false;
      alignedKeyRef.current = null;
      movesCountRef.current = 0;
      lastMoveRef.current = undefined;
      setMoves([]);
      clearScan();
      resetCamStats();
      setActive(true);
      const sync = syncRef.current;
      applyStatus(
        sync ? "calibrating" : "idle",
        sync
          ? "Solve en curso en el ordenador. Mantén el cubo quieto dentro del cuadrado de detección para calibrar."
          : "Cámara activa. Esperando a que pulses Start en el ordenador.",
        { calibrated: false, moves: 0, lastMove: null },
      );
    } catch (e) {
      const msg = cameraErrorMessage(e);
      stop();
      setError(msg);
      applyStatus("unsupported", msg, { message: msg });
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  };

  const restartTracking = () => {
    const sync = syncRef.current;
    if (!sync || !activeRef.current) return;
    const faces = facesForGuide(guideRef.current, aspectRef.current);
    trackerRef.current = new VisionTracker(TRACK_N, faces.map((f) => f.face), sync.scramble);
    paletteRef.current = null;
    expectedRef.current = applyAlgToSolved(TRACK_N, tokenizeAlg(sync.scramble));
    calibratedRef.current = false;
    solvedRef.current = false;
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    runTokenRef.current++;
    alignerRef.current?.dispose();
    clearScan();
    setMoves([]);
    resetCamStats();
    applyStatus("calibrating", "Seguimiento reiniciado. Mantén el cubo en la posición del scramble dentro del cuadrado de detección…", {
      calibrated: false,
      moves: 0,
      lastMove: null,
    });
  };

  const recalibrate = () => {
    const tracker = trackerRef.current;
    if (!tracker || !activeRef.current) return;
    paletteRef.current = null;
    expectedRef.current = tracker.state.clone();
    calibratedRef.current = false;
    solvedRef.current = false;
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    runTokenRef.current++;
    alignerRef.current?.dispose();
    clearScan();
    applyStatus("calibrating", "Recalibrando colores con el estado actual del cubo. Mantenlo quieto en el cuadrado de detección…", { calibrated: false });
  };

  /* Tracking loop bound to the active solve sent by the computer. */
  useEffect(() => {
    const sync = room.cameraStart;
    if (!active || !sync || !videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const alignCanvas = alignCanvasRef.current;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setError("No se pudo iniciar el análisis de imagen.");
      return;
    }
    const runToken = ++runTokenRef.current;
    const guideChanged = guideRestartRef.current;
    guideRestartRef.current = false;
    const frameAspect = () => (video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : aspectRef.current);
    let guideUsed = clampLiveGuide(guideRef.current, frameAspect());
    let faces = facesForGuide(guideUsed, frameAspect());
    const faceNames = faces.map((f) => f.face);
    const tracker = new VisionTracker(TRACK_N, faceNames, sync.scramble);
    trackerRef.current = tracker;
    paletteRef.current = null;
    expectedRef.current = applyAlgToSolved(TRACK_N, tokenizeAlg(sync.scramble));
    calibratedRef.current = false;
    solvedRef.current = false;
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    lastSampleRef.current = 0;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    syncRef.current = sync;
    scanKeyRef.current = "";
    scanRef.current = null;
    setScan(null);
    setMoves([]);
    resetCamStats();
    applyStatus(
      "calibrating",
      guideChanged
        ? "Cuadrado ajustado. Mantén el cubo quieto dentro del nuevo cuadrado (caras U, F y R) para calibrar los colores."
        : "Solve iniciado en el ordenador. Coloca el cubo quieto dentro del cuadrado de detección (caras U, F y R visibles)…",
      { calibrated: false, moves: 0, lastMove: null },
    );

    let disposed = false;
    let rafId = 0;
    let vfcId = 0;
    /** Smoothed bounding box of the cube as it moves around the frame. */
    let smoothedBox: CubeBox | null = null;
    let boxLostFrames = 0;
    /** Box/guide pair captured when calibration locks; the guide follows the box relative to it. */
    let anchor: { box: CubeBox; guide: LiveGuide } | null = null;
    /** Solve-relative move list used for the live summary (turns, pauses, rotations, TPS). */
    const solveStartMs = performance.now();
    const localMoves: MoveToken[] = [];

    const lockCalibration = (message: string, moves = movesCountRef.current) => {
      calibratedRef.current = true;
      applyStatus("tracking", message, { calibrated: true, moves, lastMove: lastMoveRef.current ?? null });
    };

    const schedule = () => {
      if (disposed) return;
      if (typeof video.requestVideoFrameCallback === "function") vfcId = video.requestVideoFrameCallback(onFrame);
      else rafId = requestAnimationFrame(onFrame);
    };

    const requestAutoAlign = () => {
      const aligner = alignerRef.current;
      if (!aligner || aligner.isBusy || !alignCanvas) return;
      const image = captureSmall(video, alignCanvas, AUTO_ALIGN_WIDTH);
      if (!image) return;
      const alignAspect = image.width / image.height;
      const startGuide = guideUsed;
      // Seed the pose search with the detected cube box of the frame being analysed.
      const hint = smoothedBox && boxLostFrames === 0 ? { ...smoothedBox } : null;
      void aligner.align(image, TRACK_N, sync.scramble, alignAspect, startGuide, hint).then((aligned) => {
        if (disposed || runToken !== runTokenRef.current || !activeRef.current || paletteRef.current) return;
        if (!aligned || aligned.score < AUTO_ALIGN_MIN_SCORE || !calibrationMatches(aligned.quality)) return;
        // `aligned.guide` is already clamped to the frame's aspect and its palette was
        // computed from those exact quads, so keep it untouched.
        const fitted = aligned.guide;
        guideUsed = fitted;
        guideRef.current = fitted;
        setGuide(fitted);
        saveGuide(fitted);
        faces = facesForGuide(fitted, frameAspect());
        paletteRef.current = aligned.palette;
        // Anchor the follow transform to the box of the frame the guide was fitted on.
        anchor = hint ? { box: hint, guide: fitted } : null;
        pushScan(aligned.classified, aligned.quality.matched, aligned.quality.known, aligned.quality.total);
        lockCalibration("Cubo detectado y colores calibrados. Gira el cubo con normalidad: cada giro se envía al ordenador.", 0);
      });
    };

    const onFrame = (now: number) => {
      if (disposed || !activeRef.current || !streamRef.current) return;
      schedule();
      if (!video.videoWidth || !video.videoHeight) return;
      if (now - lastSampleRef.current < SAMPLE_INTERVAL_MS) return;
      lastSampleRef.current = now;

      const scale = Math.min(1, SAMPLE_WIDTH / video.videoWidth);
      const cw = Math.max(64, Math.round(video.videoWidth * scale));
      const ch = Math.max(64, Math.round(video.videoHeight * scale));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.drawImage(video, 0, 0, cw, ch);
      const image = ctx.getImageData(0, 0, cw, ch);

      const tr = trackerRef.current;
      if (!tr) return;
      const aspect = cw / ch;

      // 1) Locate the cube in this frame: the hidden box drives the detection square that
      //    follows it around the image (no rectangle is drawn over the camera).
      const rawBox = locateCubeBox(image);
      if (rawBox) {
        smoothedBox = smoothCubeBox(smoothedBox, rawBox);
        boxLostFrames = 0;
        pushBox(smoothedBox);
      } else {
        boxLostFrames++;
        if (boxLostFrames >= 5) pushBox(null);
        if (boxLostFrames >= 14) smoothedBox = null;
      }

      // The user may have dragged/resized the guide while calibrating: sample the new quads
      // right away and give auto-fit a fresh start instead of overwriting their change.
      if (!paletteRef.current && guideRef.current !== guideUsed) {
        guideUsed = clampLiveGuide(guideRef.current, aspect);
        faces = facesForGuide(guideUsed, aspect);
        autoTriesRef.current = 0;
        lastAutoFrameRef.current = -Infinity;
      }

      // 2) Once colours are calibrated, carry the sampling guide with the cube so it can be
      //    moved or brought closer/farther without ever re-framing manually.
      if (paletteRef.current) {
        if (smoothedBox && boxLostFrames === 0) {
          if (!anchor) {
            anchor = { box: smoothedBox, guide: guideUsed };
          } else {
            const target = followGuide(anchor.guide, anchor.box, smoothedBox, aspect);
            const next = clampLiveGuide(blendGuide(guideUsed, target, 0.48), aspect);
            const moved =
              Math.abs(next.scale - guideUsed.scale) > 0.0012 ||
              Math.abs(next.dx - guideUsed.dx) > 0.0006 ||
              Math.abs(next.dy - guideUsed.dy) > 0.0006;
            if (moved) {
              guideUsed = next;
              faces = facesForGuide(guideUsed, aspect);
              guideRef.current = guideUsed;
              setGuide(guideUsed);
            }
          }
        } else if (!smoothedBox) {
          // The cube was out of sight long enough: when it comes back, follow from wherever
          // the guide is now instead of snapping back to the old anchor.
          anchor = null;
        }
      }
      const raw = sampleCalibrationRGB(image, faces, TRACK_N);

      if (!paletteRef.current) {
        calibFramesRef.current++;
        const expected = expectedRef.current;
        if (!expected) return;

        // 1) Calibrate directly with the guide currently on screen.
        const palette = calibratePalette(TRACK_N, faces, expected, raw);
        const classified = classifyFaceSamples(raw, palette);
        const quality = calibrationQuality(classified, expected, faceNames, TRACK_N);
        pushScan(classified, quality.matched, quality.known, quality.total);
        if (calibrationMatches(quality)) {
          paletteRef.current = palette;
          anchor = smoothedBox && boxLostFrames === 0 ? { box: smoothedBox, guide: guideUsed } : null;
          lockCalibration("Colores calibrados. Gira el cubo con normalidad: cada giro se envía al ordenador.", 0);
          return;
        }

        // 2) The cube is not under the guide (or is seen at a different angle): fit the
        //    guide to the cube automatically (in a worker) instead of staying stuck.
        const alignEvery = autoTriesRef.current < AUTO_ALIGN_FAST_TRIES ? AUTO_ALIGN_FAST_MS : AUTO_ALIGN_SLOW_MS;
        if (now - lastAutoFrameRef.current >= alignEvery) {
          lastAutoFrameRef.current = now;
          autoTriesRef.current++;
          requestAutoAlign();
        }

        if (calibFramesRef.current === 12) {
          applyStatus(
            "calibrating",
            "Localizando el cubo y sus colores… manténlo quieto con las caras U, F y R visibles.",
            { calibrated: false },
          );
        } else if (calibFramesRef.current === 45) {
          applyStatus(
            "calibrating",
            "Aún no se reconoce el cubo: muéstralo mezclado según el scramble con las caras U, F y R visibles o pulsa «Reiniciar seguimiento».",
            { calibrated: false },
          );
        }
        return;
      }

      const tracked = classifyFaceSamples(raw, paletteRef.current);
      const readout = calibrationQuality(tracked, tr.state, faceNames, TRACK_N);
      pushScan(tracked, readout.matched, readout.known, readout.total);
      const result = tr.process(tracked, now);
      if (result.moves.length > 0) {
        movesCountRef.current += result.moves.length;
        const last = result.moves[result.moves.length - 1].move;
        const solved = result.solved || tr.state.isSolved();
        lastMoveRef.current = last;
        setMoves((old) => [...old, ...result.moves]);
        flashMove(solved ? "✔" : last);
        // Live summary: turns, pauses (gaps between detected turns), rotations and TPS.
        const localT = Math.max(0, Math.round(now - solveStartMs));
        for (const m of result.moves) localMoves.push({ move: m.move, t: localT, confidence: m.confidence });
        const meta = analyzeMoves(localMoves, sync.event, Math.max(1, localT), sync.scramble);
        const nextStats: CameraStats = {
          htm: meta.htm,
          pauses: meta.pauseCount,
          longestPause: meta.longestPause,
          rotations: meta.rotations,
          tps: meta.tps,
          doubles: meta.doubles,
        };
        camStatsRef.current = nextStats;
        setCamStats(nextStats);
        // The laptop timestamps each move with its own clock; the phone time is not used.
        for (const m of result.moves) room.publishCameraMove(m.move, 0);
        applyStatus(
          "tracking",
          solved
            ? `¡Cubo resuelto! Último giro: ${result.moves.map((m) => m.move).join(" ")}`
            : `Giro detectado: ${result.moves.map((m) => m.move).join(" ")}`,
          {
            calibrated: true,
            moves: movesCountRef.current,
            lastMove: last,
            solved,
          },
        );
      } else if (result.lost && phaseRef.current !== "lost") {
        applyStatus("lost", "Seguimiento perdido: reorienta el cubo o pulsa «Reiniciar seguimiento».", { calibrated: true });
      } else if (!result.lost && phaseRef.current === "lost" && result.matched) {
        applyStatus("tracking", "Seguimiento recuperado. Los giros se envían al ordenador.", { calibrated: true });
      }
    };

    schedule();
    return () => {
      disposed = true;
      if (vfcId && typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(vfcId);
      cancelAnimationFrame(rafId);
      runTokenRef.current++;
      alignerRef.current?.dispose();
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      calibratedRef.current = false;
      scanKeyRef.current = "";
      scanRef.current = null;
      setScan(null);
      pushBox(null);
      setMoves([]);
      resetCamStats();
      if (!guideRestartRef.current && activeRef.current && mountedRef.current && room.role === "camera" && room.status === "open") {
        applyStatus("idle", "Solve detenido en el ordenador. Listo para el siguiente: pulsa Start allí.", { calibrated: false });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, room.cameraStart?.nonce, guideEpoch]);

  /*
   * Pre-alignment while the timer is idle: the computer sends the current scramble, so the
   * phone can fit the guide to the cube before Start is pressed. When the solve begins the
   * quads are already on the cube and colours lock on the very first frames.
   */
  const preparedScramble = room.prepared?.scramble || "";
  const preparedKey = preparedScramble ? `${room.prepared?.event || ""}|${preparedScramble}` : "";
  useEffect(() => {
    if (!active || room.cameraStart || !preparedKey || alignedKeyRef.current === preparedKey) return;
    const video = videoRef.current;
    const canvas = alignCanvasRef.current;
    if (!video || !canvas) return;
    let cancelled = false;
    let timer = 0;
    let tries = 0;
    let failures = 0;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, ms);
    };
    const run = () => {
      if (cancelled || !activeRef.current || syncRef.current) return;
      const aligner = alignerRef.current;
      if (!aligner) return;
      if (aligner.isBusy) {
        // Another fit is still running in the worker: wait without counting a try.
        if (failures < 40) {
          failures++;
          schedule(250);
        }
        return;
      }
      const image = captureSmall(video, canvas, AUTO_ALIGN_WIDTH);
      if (!image) {
        schedule(300);
        return;
      }
      const aspect = image.width / image.height;
      // Use the moving cube box (idle locator) to seed the fit at the cube's real position.
      const hint = cubeBoxRef.current ? { ...cubeBoxRef.current } : null;
      void aligner.align(image, TRACK_N, preparedScramble, aspect, guideRef.current, hint).then((aligned) => {
        if (cancelled || !activeRef.current || syncRef.current) return;
        if (aligned && aligned.score >= AUTO_ALIGN_MIN_SCORE && calibrationMatches(aligned.quality)) {
          const fitted = aligned.guide;
          guideRef.current = fitted;
          setGuide(fitted);
          saveGuide(fitted);
          alignedKeyRef.current = preparedKey;
          pushScan(aligned.classified, aligned.quality.matched, aligned.quality.known, aligned.quality.total);
          applyStatus("idle", "Cubo alineado. Pulsa Start en el ordenador: los giros se detectarán desde el primer momento.", { calibrated: false });
          return;
        }
        tries++;
        if (tries === 2) {
          applyStatus("idle", "Cámara activa. Coloca el cubo con las caras U, F y R dentro del cuadrado de detección y pulsa Start en el ordenador.", { calibrated: false });
        }
        // Give up after a few tries: the tracking loop will fit the guide again on Start.
        if (tries >= 5) return;
        schedule(tries < 3 ? 900 : 2200);
      });
    };
    schedule(200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, room.cameraStart?.nonce, preparedKey, guideEpoch, applyStatus, pushScan]);

  /*
   * Idle cube locator: while the camera is on but no solve is running, keep locating the
   * cube and carry the detection square with it, so the guide (and the coloured scanner
   * once pre-aligned) already sits on the cube. The pre-alignment above uses the located
   * box as a hint, so Start begins with the square already on the cube.
   */
  useEffect(() => {
    if (!active || room.cameraStart) return;
    const video = videoRef.current;
    const canvas = boxCanvasRef.current;
    if (!video || !canvas) return;
    let stopped = false;
    let timer = 0;
    let smoothed: CubeBox | null = null;
    let lost = 0;
    let anchor: { box: CubeBox; guide: LiveGuide } | null = null;
    let followedGuide: LiveGuide | null = guideRef.current;
    /**
     * With an untouched guide (no saved or dragged framing) the square snaps onto the
     * detected cube box; a user-adjusted guide keeps its shape and only follows the cube.
     */
    let snapping = !(guideManualRef.current > 0) && !hasSavedGuide();
    const tick = () => {
      if (stopped) return;
      if (syncRef.current || !activeRef.current) {
        timer = window.setTimeout(tick, 120);
        return;
      }
      const image = captureSmall(video, canvas, 160);
      if (image) {
        const raw = locateCubeBox(image);
        if (raw) {
          const tracked: CubeBox = smoothCubeBox(smoothed, raw) ?? raw;
          smoothed = tracked;
          lost = 0;
          pushBox(tracked);
          const aspectNow = image.width / image.height;
          const manual = performance.now() - guideManualRef.current < 2500;
          if (manual || (anchor && guideRef.current !== followedGuide)) {
            // The user dragged the square or the pre-alignment fitted a new one: re-anchor
            // and carry that exact shape with the cube from now on.
            snapping = false;
            anchor = { box: tracked, guide: guideRef.current };
            followedGuide = guideRef.current;
          } else {
            let target: LiveGuide;
            if (snapping) {
              // Untouched guide: centre and size the detection square on the cube itself.
              target = guideForBox(tracked, aspectNow);
            } else {
              if (!anchor) {
                anchor = { box: tracked, guide: guideRef.current };
                followedGuide = guideRef.current;
              }
              target = followGuide(anchor.guide, anchor.box, tracked, aspectNow);
            }
            const next = clampLiveGuide(blendGuide(guideRef.current, target, snapping ? 0.4 : 0.35), aspectNow);
            const moved =
              Math.abs(next.scale - guideRef.current.scale) > 0.0012 ||
              Math.abs(next.dx - guideRef.current.dx) > 0.0006 ||
              Math.abs(next.dy - guideRef.current.dy) > 0.0006;
            if (moved) {
              guideRef.current = next;
              followedGuide = next;
              setGuide(next);
            }
          }
        } else {
          lost++;
          if (lost >= 5) pushBox(null);
          if (lost >= 14) {
            smoothed = null;
            anchor = null;
            followedGuide = null;
          }
        }
      }
      timer = window.setTimeout(tick, 110);
    };
    timer = window.setTimeout(tick, 120);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, room.cameraStart?.nonce, pushBox]);

  /*
   * Lightweight live preview for the computer, fully independent from the solve tracking.
   * Frames are encoded asynchronously (toBlob) with at most one encode/upload in flight, so
   * a slow relay or encoder can never build up a queue of stale frames.
   */
  useEffect(() => {
    if (!active || !room.cameraWatch) return;
    const video = videoRef.current;
    const frameCanvas = frameCanvasRef.current;
    if (!video || !frameCanvas) return;
    const fctx = frameCanvas.getContext("2d");
    if (!fctx) return;
    let stopped = false;
    let timer = 0;
    let watchdog = 0;
    let inFlight = false;
    /** Monotonic id of the frame being encoded; late callbacks from an older frame are ignored. */
    let generation = 0;
    lastPreviewRef.current = "";

    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(sendFrame, ms);
    };

    const finish = (gen: number, url: string | null) => {
      if (gen !== generation || !inFlight) return;
      inFlight = false;
      window.clearTimeout(watchdog);
      if (stopped) return;
      if (url && url !== lastPreviewRef.current) {
        lastPreviewRef.current = url;
        room.publishCameraFrame(url, Date.now());
      }
      schedule(PREVIEW_INTERVAL_MS);
    };

    const sendFrame = () => {
      if (stopped || !activeRef.current) return;
      if (inFlight) return;
      if (!video.videoWidth || !video.videoHeight) {
        schedule(PREVIEW_INTERVAL_MS);
        return;
      }
      const fw = PREVIEW_WIDTH;
      const fh = Math.max(64, Math.round((fw * video.videoHeight) / video.videoWidth));
      if (frameCanvas.width !== fw || frameCanvas.height !== fh) {
        frameCanvas.width = fw;
        frameCanvas.height = fh;
      }
      fctx.drawImage(video, 0, 0, fw, fh);
      // Bake the scanner sticker colours into the preview so the computer sees the same scan.
      const currentScan = scanRef.current;
      if (currentScan) {
        drawScannerPreview(
          fctx,
          fw,
          fh,
          guideToCalibration(guideRef.current, video.videoWidth / video.videoHeight),
          currentScan.cells,
          TRACK_N,
        );
      }
      const gen = ++generation;
      inFlight = true;
      // Watchdog: if the encoder callback never fires, never stay stuck waiting for it.
      watchdog = window.setTimeout(() => {
        if (gen !== generation || !inFlight) return;
        inFlight = false;
        schedule(PREVIEW_INTERVAL_MS);
      }, 1500);
      try {
        frameCanvas.toBlob(
          (blob) => {
            if (gen !== generation) return;
            if (!blob) {
              finish(gen, null);
              return;
            }
            const reader = new FileReader();
            reader.onload = () => finish(gen, typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => finish(gen, null);
            reader.readAsDataURL(blob);
          },
          "image/jpeg",
          PREVIEW_QUALITY,
        );
      } catch {
        finish(gen, null);
      }
    };

    sendFrame();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(watchdog);
    };
  }, [active, room.cameraWatch, room.publishCameraFrame]);

  const isSync = Boolean(room.cameraStart);
  /* The guide can be moved while idle or calibrating; once colours are locked and moves
     are being detected, changing the quads would invalidate the tracked state. */
  const canAdjustGuide = active && (!isSync || phase === "calibrating");
  const phaseLabel =
    phase === "tracking" ? "En vivo" : phase === "calibrating" ? "Calibrando" : phase === "lost" ? "Perdido" : phase === "unsupported" ? "No disponible" : active ? "Cámara activa" : "Lista";
  const scanOk = Boolean(scan && scan.total > 0 && scan.matched >= scan.total - 1);
  const scanningBeam = active && (phase === "calibrating" || (phase === "idle" && scan !== null && !scanOk));

  const onPreviewPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!canAdjustGuide) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, base: guideRef.current };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
  };

  const onPreviewPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId || !canAdjustGuide) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Guide offsets are in video-height units, so both axes use the preview height.
    commitGuide({
      ...drag.base,
      dx: drag.base.dx + (e.clientX - drag.x) / rect.height,
      dy: drag.base.dy + (e.clientY - drag.y) / rect.height,
    });
  };

  const onPreviewPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return (
    <section className="card mobile-camera-card">
      <header className="conn-head">
        <span className="conn-icon ble">
          <ScanLine size={20} />
        </span>
        <div>
          <h2>Cámara del móvil · scanner en directo</h2>
          <p>El ordenador controla el timer; este móvil enfoca el cubo, detecta los giros y los transmite.</p>
        </div>
        <span className={`conn-badge ${active ? (phase === "lost" || phase === "unsupported" ? "connecting" : "connected") : "idle"}`}>{phaseLabel}</span>
      </header>
      <div className="mobile-camera-body">
        <div
          className={`camera-preview ${canAdjustGuide ? "adjustable" : ""}`}
          style={{ aspectRatio: String(aspect) }}
          onPointerDown={onPreviewPointerDown}
          onPointerMove={onPreviewPointerMove}
          onPointerUp={onPreviewPointerEnd}
          onPointerCancel={onPreviewPointerEnd}
        >
          <video ref={videoRef} muted playsInline />
          {active && (
            <CameraGuide
              aspect={aspect}
              guide={guide}
              faded={phase === "tracking" || phase === "lost"}
              cells={scan?.cells ?? null}
              scanning={phase === "calibrating"}
            />
          )}
          {scanningBeam && <span className="camera-scan-beam" aria-hidden="true" />}
          {active && flash && (
            <span key={flash.id} className="camera-move-flash" aria-hidden="true">
              {flash.move}
            </span>
          )}
          {!active && (
            <div className="camera-placeholder">
              <Camera size={28} />
              <b>Vista previa de cámara</b>
              <small>Se solicitará permiso al activarla.</small>
            </div>
          )}
          {active && (
            <span className="camera-live-chip">
              <i /> {room.cameraWatch ? "El ordenador está viendo esta cámara" : isSync ? "Solve sincronizado" : "Esperando al ordenador"}
            </span>
          )}
          {active && scan && (
            <span className={`camera-scan-chip ${scanOk ? "ok" : ""}`}>
              <ScanLine size={11} /> {scan.matched}/{scan.total} pegatinas
            </span>
          )}
        </div>
        {active && (
          <div className={`camera-frame-tools ${canAdjustGuide ? "" : "locked"}`}>
            <label className="camera-frame-size">
              <span>
                <Move size={13} /> Cuadrado de detección
              </span>
              <input
                type="range"
                min={LIVE_GUIDE_SCALE_MIN}
                max={LIVE_GUIDE_SCALE_MAX}
                step={0.01}
                value={guide.scale}
                disabled={!canAdjustGuide}
                aria-label="Tamaño del cuadrado de detección"
                onChange={(e) => commitGuide({ ...guideRef.current, scale: Number(e.target.value) })}
              />
            </label>
            <button
              className="btn ghost camera-frame-reset"
              onClick={() => commitGuide(DEFAULT_LIVE_GUIDE)}
              disabled={!canAdjustGuide}
              title="Volver al cuadrado de detección centrado por defecto"
            >
              <RotateCcw size={14} /> Centrar
            </button>
            <small>
              {canAdjustGuide
                ? "Arrastra sobre la imagen para encajar el cuadrado en las caras U (arriba), F (izquierda) y R (derecha) del cubo; después seguirá al cubo automáticamente."
                : "El cuadrado sigue al cubo mientras se detectan giros. Pulsa «Reiniciar seguimiento» para poder ajustarlo a mano."}
            </small>
          </div>
        )}
        <div className="camera-actions">
          {active ? (
            <>
              <button className="btn danger-ghost" onClick={() => stop()}>
                <CameraOff size={15} /> Detener cámara
              </button>
              {isSync && phase !== "calibrating" && (
                <button className="btn ghost" onClick={recalibrate} title="Volver a calibrar los colores del cubo con la imagen actual">
                  <RefreshCw size={15} /> Recalibrar colores
                </button>
              )}
              {isSync && (
                <button className="btn ghost" onClick={restartTracking} title="Reiniciar el seguimiento desde el estado del scramble">
                  <RotateCcw size={15} /> Reiniciar seguimiento
                </button>
              )}
            </>
          ) : (
            <button
              className="btn primary"
              onClick={start}
              disabled={room.status !== "open" || starting}
              title={room.status !== "open" ? "Esperando la conexión con la sala…" : "Encender la cámara del móvil y empezar a analizar"}
            >
              <Camera size={15} />{" "}
              {starting
                ? "Activando cámara…"
                : room.status === "connecting"
                  ? "Conectando con la sala…"
                  : room.status !== "open"
                    ? "Sin conexión con la sala"
                    : "Activar cámara"}
            </button>
          )}
          <span className="camera-status">{status}</span>
        </div>
        {error && (
          <p className="camera-error">
            <CircleAlert size={14} />
            {error}
          </p>
        )}
        {room.role !== "camera" && (
          <p className="camera-error">
            <Wifi size={14} />
            Conecta primero este teléfono a la sala en modo Cámara.
          </p>
        )}
        <div className="camera-moves">
          <b>Movimientos detectados</b>
          <code>{moves.length ? moves.map((m) => m.move).join(" ") : "—"}</code>
          <div className="metric-grid" aria-label="Resumen de giros, pausas y rotaciones">
            <div className="metric">
              <span className="metric-label">Giros</span>
              <span className="metric-value">{camStats.htm}</span>
            </div>
            <div className="metric">
              <span className="metric-label">Pausas</span>
              <span className="metric-value">{camStats.pauses}</span>
            </div>
            <div className="metric">
              <span className="metric-label">Pausa máx.</span>
              <span className={`metric-value ${camStats.longestPause >= 1500 ? "warn" : ""}`}>
                {camStats.longestPause > 0 ? formatMs(camStats.longestPause) : "—"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">Rotaciones</span>
              <span className="metric-value">{camStats.rotations}</span>
            </div>
            <div className="metric">
              <span className="metric-label">TPS</span>
              <span className="metric-value">{camStats.tps.toFixed(2)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">Dobles</span>
              <span className="metric-value">{camStats.doubles}</span>
            </div>
          </div>
          <small>
            {moves.length} giros · scanner 3×3 {scan ? `· ${scan.matched}/${scan.total} pegatinas leídas` : "· esperando lectura"} ·{" "}
            {room.cameraStart ? `scramble sincronizado (${room.cameraStart.event.toUpperCase()})` : "sin solve activo"}
          </small>
        </div>
        <CubeSimulation
          n={3}
          scramble={room.cameraStart?.scramble ?? ""}
          appliedMoves={moves.map((m) => m.move)}
          totalMoves={moves.length}
          title="Simulación 3D en directo"
          caption={room.cameraStart ? room.cameraStart.event.toUpperCase() : undefined}
          compact
        />
        <p className="camera-note">
          No hace falta escribir el scramble en el teléfono: viaja automáticamente al pulsar Start en el ordenador. El cuadrado de detección sigue al cubo y puede arrastrarse
          (o cambiarse de tamaño) hasta que las tres caras dibujadas encajen con las caras superior (U), frontal (F) y derecha (R) del cubo; el ajuste se guarda en este móvil. El
          scanner colorea cada pegatina según el color detectado y muestra un aviso con cada giro; si el seguimiento se pierde, reorienta el cubo o pulsa «Reiniciar seguimiento».
          La detección visual es experimental y puede necesitar correcciones.
        </p>
        <canvas ref={canvasRef} hidden />
        <canvas ref={frameCanvasRef} hidden />
        <canvas ref={alignCanvasRef} hidden />
        <canvas ref={boxCanvasRef} hidden />
      </div>
    </section>
  );
}
