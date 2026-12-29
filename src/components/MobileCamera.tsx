import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Camera, CameraOff, CircleAlert, Move, RefreshCw, RotateCcw, ScanLine, Wifi } from "lucide-react";
import { applyAlgToSolved, type CubeState } from "../lib/cubeState";
import { tokenizeAlg } from "../lib/notation";
import {
  DEFAULT_LIVE_GUIDE,
  LIVE_GUIDE_SCALE_MAX,
  LIVE_GUIDE_SCALE_MIN,
  VisionTracker,
  autoAlignGuide,
  bilinear,
  calibratePalette,
  calibrationMatches,
  calibrationQuality,
  clampLiveGuide,
  classifyFaceSamples,
  guideToCalibration,
  sampleCalibrationRGB,
  type LiveGuide,
  type Quad,
  type RGB,
} from "../lib/vision";
import type { CameraPeerState, CameraPeerStatus } from "../lib/bridge";
import type { RoomApi } from "../hooks/useRoom";
import type { MoveToken } from "../../shared/types";

const TRACK_N = 3;
/** Sample at ~12 fps from a downscaled copy: fast enough for real turns, light on phones. */
const SAMPLE_INTERVAL_MS = 80;
const SAMPLE_WIDTH = 480;
/** Computer preview: small JPEG at ~2 fps keeps the cloud relay responsive. */
const FRAME_INTERVAL_MS = 450;
const PREVIEW_WIDTH = 256;
const PREVIEW_QUALITY = 0.4;
const GUIDE_KEY = "turnlab.cameraGuide.v1";
const GUIDE_RESTART_DELAY_MS = 350;
/**
 * Auto-fit while calibrating: tries start quickly (so a cube already in frame locks at
 * once) and then slow down so a phone that is still being positioned keeps retrying
 * without burning its CPU on the search.
 */
const AUTO_ALIGN_FAST_MS = 560;
const AUTO_ALIGN_SLOW_MS = 1400;
const AUTO_ALIGN_FAST_TRIES = 4;
/** Minimum colour-consistency score accepted from an automatic guide fit. */
const AUTO_ALIGN_MIN_SCORE = 0.85;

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

/** SVG overlay matching the three sampled face quads (U, F, R). */
function CameraGuide({ aspect, guide, faded }: { aspect: number; guide: LiveGuide; faded: boolean }) {
  const faces = useMemo(() => facesForGuide(guide, aspect), [guide, aspect]);
  const h = 100 / aspect;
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
  return (
    <svg className={`camera-calib ${faded ? "faded" : ""}`} viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {faces.map((face) => {
        const quad = face.quad as Quad;
        const points = quad.map(([x, y]) => `${x * 100},${y * h}`).join(" ");
        const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
        const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
        return (
          <g key={face.face}>
            <polygon points={points} />
            <text x={cx * 100} y={cy * h + 1.2} textAnchor="middle">
              {face.face}
            </text>
          </g>
        );
      })}
      {grid.map((l, i) => (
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
  const syncRef = useRef(room.cameraStart);
  syncRef.current = room.cameraStart;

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

  const applyStatus = useCallback(
    (state: CameraPeerState, text: string, extra?: { calibrated?: boolean; moves?: number; lastMove?: string | null; message?: string }) => {
      if (extra?.calibrated !== undefined) calibratedRef.current = extra.calibrated;
      if (extra?.moves !== undefined) movesCountRef.current = extra.moves;
      if (extra && "lastMove" in extra) lastMoveRef.current = extra.lastMove || undefined;
      phaseRef.current = state;
      statusTextRef.current = text;
      setPhase(state);
      setStatus(text);
      const payload: CameraPeerStatus = {
        state,
        active: activeRef.current,
        calibrated: calibratedRef.current,
        moves: movesCountRef.current,
        lastMove: lastMoveRef.current,
        message: extra?.message,
        event: syncRef.current?.event,
        name: room.deviceName,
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
      guideRestartRef.current = false;
      dragRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      activeRef.current = false;
      calibratedRef.current = false;
      alignedKeyRef.current = null;
      lastPreviewRef.current = "";
      if (videoRef.current) videoRef.current.srcObject = null;
      if (mountedRef.current) setActive(false);
      if (room.role === "camera" && room.status === "open") applyStatus("idle", nextText, { calibrated: false, moves: movesCountRef.current });
    },
    [applyStatus, room.role, room.status],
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
      guideRestartRef.current = false;
      dragRef.current = null;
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
          width: { ideal: 1280 },
          height: { ideal: 720 },
          aspectRatio: { ideal: 16 / 9 },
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
        // Re-fit the saved guide to the real video aspect (portrait / landscape).
        const fitted = clampLiveGuide(guideRef.current, a);
        if (JSON.stringify(fitted) !== JSON.stringify(guideRef.current)) {
          guideRef.current = fitted;
          setGuide(fitted);
          saveGuide(fitted);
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
      alignedKeyRef.current = null;
      movesCountRef.current = 0;
      lastMoveRef.current = undefined;
      setMoves([]);
      setActive(true);
      const sync = syncRef.current;
      applyStatus(
        sync ? "calibrating" : "idle",
        sync
          ? "Solve en curso en el ordenador. Mantén el cubo quieto dentro del recuadro para calibrar."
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
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    setMoves([]);
    applyStatus("calibrating", "Seguimiento reiniciado. Mantén el cubo en la posición del scramble dentro del recuadro…", {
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
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    applyStatus("calibrating", "Recalibrando colores con el estado actual del cubo. Mantenlo quieto en el recuadro…", { calibrated: false });
  };

  /* Tracking loop bound to the active solve sent by the computer. */
  useEffect(() => {
    const sync = room.cameraStart;
    if (!active || !sync || !videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setError("No se pudo iniciar el análisis de imagen.");
      return;
    }
    const guideChanged = guideRestartRef.current;
    guideRestartRef.current = false;
    const frameAspect = () => (video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : aspectRef.current);
    let guideUsed = guideRef.current;
    let faces = facesForGuide(guideUsed, frameAspect());
    const faceNames = faces.map((f) => f.face);
    const tracker = new VisionTracker(TRACK_N, faceNames, sync.scramble);
    trackerRef.current = tracker;
    paletteRef.current = null;
    expectedRef.current = applyAlgToSolved(TRACK_N, tokenizeAlg(sync.scramble));
    calibratedRef.current = false;
    calibFramesRef.current = 0;
    autoTriesRef.current = 0;
    lastAutoFrameRef.current = -Infinity;
    lastSampleRef.current = 0;
    movesCountRef.current = 0;
    lastMoveRef.current = undefined;
    syncRef.current = sync;
    setMoves([]);
    applyStatus(
      "calibrating",
      guideChanged
        ? "Recuadro ajustado. Mantén el cubo quieto dentro del nuevo recuadro (caras U, F y R) para calibrar los colores."
        : "Solve iniciado en el ordenador. Coloca el cubo quieto dentro del recuadro (caras U, F y R visibles)…",
      { calibrated: false, moves: 0, lastMove: null },
    );

    const lockCalibration = (message: string, moves = movesCountRef.current) => {
      calibratedRef.current = true;
      applyStatus("tracking", message, { calibrated: true, moves, lastMove: lastMoveRef.current ?? null });
    };

    const tick = (now: number) => {
      if (!activeRef.current || !streamRef.current) return;
      rafRef.current = requestAnimationFrame(tick);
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

      // The user may have dragged/resized the guide while calibrating: sample the new quads
      // right away and give auto-fit a fresh start instead of overwriting their change.
      if (!paletteRef.current && guideRef.current !== guideUsed) {
        guideUsed = guideRef.current;
        faces = facesForGuide(guideUsed, aspect);
        autoTriesRef.current = 0;
        lastAutoFrameRef.current = -Infinity;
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
        if (calibrationMatches(quality)) {
          paletteRef.current = palette;
          lockCalibration("Colores calibrados. Gira el cubo con normalidad: cada giro se envía al ordenador.", 0);
          return;
        }

        // 2) The cube is not under the guide (or is seen at a different angle): fit the
        //    guide to the cube automatically instead of staying stuck in calibration.
        const alignEvery = autoTriesRef.current < AUTO_ALIGN_FAST_TRIES ? AUTO_ALIGN_FAST_MS : AUTO_ALIGN_SLOW_MS;
        if (now - lastAutoFrameRef.current >= alignEvery) {
          lastAutoFrameRef.current = now;
          autoTriesRef.current++;
          const aligned = autoAlignGuide(image, expected, TRACK_N, aspect, guideUsed);
          if (aligned && aligned.score >= AUTO_ALIGN_MIN_SCORE && calibrationMatches(aligned.quality)) {
            // `aligned.guide` is already clamped to this frame's aspect and its palette was
            // computed from those exact quads, so keep it untouched.
            const fitted = aligned.guide;
            guideUsed = fitted;
            guideRef.current = fitted;
            setGuide(fitted);
            saveGuide(fitted);
            faces = facesForGuide(fitted, aspect);
            paletteRef.current = aligned.palette;
            lockCalibration("Recuadro ajustado y colores calibrados. Gira el cubo con normalidad: cada giro se envía al ordenador.", 0);
            return;
          }
        }

        if (calibFramesRef.current === 12) {
          applyStatus(
            "calibrating",
            "Alineando el recuadro con el cubo… manténlo quieto con las caras U, F y R visibles.",
            { calibrated: false },
          );
        } else if (calibFramesRef.current === 45) {
          applyStatus(
            "calibrating",
            "Aún no se reconoce el cubo: colócalo mezclado según el scramble dentro del recuadro o pulsa «Reiniciar seguimiento».",
            { calibrated: false },
          );
        }
        return;
      }

      const result = tr.process(classifyFaceSamples(raw, paletteRef.current), now);
      if (result.moves.length > 0) {
        movesCountRef.current += result.moves.length;
        const last = result.moves[result.moves.length - 1].move;
        lastMoveRef.current = last;
        setMoves((old) => [...old, ...result.moves]);
        // The laptop timestamps each move with its own clock; the phone time is not used.
        for (const m of result.moves) room.publishCameraMove(m.move, 0);
        applyStatus("tracking", `Giro detectado: ${result.moves.map((m) => m.move).join(" ")}`, {
          calibrated: true,
          moves: movesCountRef.current,
          lastMove: last,
        });
      } else if (result.lost && phaseRef.current !== "lost") {
        applyStatus("lost", "Seguimiento perdido: reorienta el cubo o pulsa «Reiniciar seguimiento».", { calibrated: true });
      } else if (!result.lost && phaseRef.current === "lost" && result.matched) {
        applyStatus("tracking", "Seguimiento recuperado. Los giros se envían al ordenador.", { calibrated: true });
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
      trackerRef.current = null;
      paletteRef.current = null;
      expectedRef.current = null;
      calibratedRef.current = false;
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
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!video || !canvas || !ctx) return;
    const expected = applyAlgToSolved(TRACK_N, tokenizeAlg(preparedScramble));
    let cancelled = false;
    let timer = 0;
    let tries = 0;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, ms);
    };
    const run = () => {
      if (cancelled || !activeRef.current || syncRef.current) return;
      if (!video.videoWidth || !video.videoHeight) {
        schedule(300);
        return;
      }
      const scale = Math.min(1, SAMPLE_WIDTH / video.videoWidth);
      const cw = Math.max(64, Math.round(video.videoWidth * scale));
      const ch = Math.max(64, Math.round(video.videoHeight * scale));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.drawImage(video, 0, 0, cw, ch);
      const image = ctx.getImageData(0, 0, cw, ch);
      const aspect = cw / ch;
      const aligned = autoAlignGuide(image, expected, TRACK_N, aspect, guideRef.current);
      if (aligned && aligned.score >= AUTO_ALIGN_MIN_SCORE && calibrationMatches(aligned.quality)) {
        const fitted = aligned.guide;
        guideRef.current = fitted;
        setGuide(fitted);
        saveGuide(fitted);
        alignedKeyRef.current = preparedKey;
        if (!cancelled && !syncRef.current) {
          applyStatus("idle", "Cubo alineado. Pulsa Start en el ordenador: los giros se detectarán desde el primer momento.", { calibrated: false });
        }
        return;
      }
      tries++;
      if (tries === 2 && !cancelled && !syncRef.current) {
        applyStatus("idle", "Cámara activa. Coloca el cubo con las caras U, F y R en el recuadro y pulsa Start en el ordenador.", { calibrated: false });
      }
      // Give up after a few tries: the tracking loop will fit the guide again on Start.
      if (tries >= 8) return;
      schedule(tries < 3 ? 700 : 1900);
    };
    schedule(150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, room.cameraStart?.nonce, preparedKey, guideEpoch, applyStatus]);

  /* Lightweight live preview for the computer, independent from the solve tracking. */
  useEffect(() => {
    if (!active || !room.cameraWatch) return;
    const sendFrame = () => {
      const video = videoRef.current;
      const frameCanvas = frameCanvasRef.current;
      if (!video || !frameCanvas || !video.videoWidth) return;
      const fctx = frameCanvas.getContext("2d");
      if (!fctx) return;
      const fw = PREVIEW_WIDTH;
      const fh = Math.max(96, Math.round((fw * video.videoHeight) / video.videoWidth));
      if (frameCanvas.width !== fw || frameCanvas.height !== fh) {
        frameCanvas.width = fw;
        frameCanvas.height = fh;
      }
      fctx.drawImage(video, 0, 0, fw, fh);
      try {
        const url = frameCanvas.toDataURL("image/jpeg", PREVIEW_QUALITY);
        // A still scene encodes to the exact same JPEG every tick: skip the upload so the
        // relay only carries frames that actually changed on screen.
        if (url === lastPreviewRef.current) return;
        lastPreviewRef.current = url;
        room.publishCameraFrame(url);
      } catch {
        /* ignore encoder hiccups */
      }
    };
    lastPreviewRef.current = "";
    sendFrame();
    const timer = window.setInterval(sendFrame, FRAME_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active, room.cameraWatch, room.publishCameraFrame]);

  const isSync = Boolean(room.cameraStart);
  /* The guide can be moved while idle or calibrating; once colours are locked and moves
     are being detected, changing the quads would invalidate the tracked state. */
  const canAdjustGuide = active && (!isSync || phase === "calibrating");
  const phaseLabel =
    phase === "tracking" ? "En vivo" : phase === "calibrating" ? "Calibrando" : phase === "lost" ? "Perdido" : phase === "unsupported" ? "No disponible" : active ? "Cámara activa" : "Lista";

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
          <h2>Cámara del móvil · seguimiento en directo</h2>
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
          {active && <CameraGuide aspect={aspect} guide={guide} faded={phase === "tracking" || phase === "lost"} />}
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
        </div>
        {active && (
          <div className={`camera-frame-tools ${canAdjustGuide ? "" : "locked"}`}>
            <label className="camera-frame-size">
              <span>
                <Move size={13} /> Recuadro del cubo
              </span>
              <input
                type="range"
                min={LIVE_GUIDE_SCALE_MIN}
                max={LIVE_GUIDE_SCALE_MAX}
                step={0.01}
                value={guide.scale}
                disabled={!canAdjustGuide}
                aria-label="Tamaño del recuadro"
                onChange={(e) => commitGuide({ ...guideRef.current, scale: Number(e.target.value) })}
              />
            </label>
            <button
              className="btn ghost camera-frame-reset"
              onClick={() => commitGuide(DEFAULT_LIVE_GUIDE)}
              disabled={!canAdjustGuide}
              title="Volver al recuadro centrado por defecto"
            >
              <RotateCcw size={14} /> Centrar
            </button>
            <small>
              {canAdjustGuide
                ? "Arrastra sobre la imagen para encajar el recuadro en las caras U (arriba), F (izquierda) y R (derecha) del cubo; los giros se leerán dentro de él."
                : "El recuadro queda fijo mientras se detectan giros. Pulsa «Reiniciar seguimiento» para poder ajustarlo."}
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
          <small>
            {moves.length} giros · seguimiento experimental 3×3 · {room.cameraStart ? `scramble sincronizado (${room.cameraStart.event.toUpperCase()})` : "sin solve activo"}
          </small>
        </div>
        <p className="camera-note">
          No hace falta escribir el scramble en el teléfono: viaja automáticamente al pulsar Start en el ordenador. Antes de empezar, arrastra el recuadro (o cambia su tamaño)
          hasta que las tres caras dibujadas encajen con las caras superior (U), frontal (F) y derecha (R) del cubo; el ajuste se guarda en este móvil. Mantén el cubo dentro
          del recuadro, con buena luz y sin tapar pegatinas con los dedos. Si el seguimiento se pierde, reorienta el cubo o pulsa «Reiniciar seguimiento». La detección visual
          es experimental y puede necesitar correcciones.
        </p>
        <canvas ref={canvasRef} hidden />
        <canvas ref={frameCanvasRef} hidden />
      </div>
    </section>
  );
}
